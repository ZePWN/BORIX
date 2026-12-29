import WebSocket from 'ws';
import type { QueueTrack, SoloistStatus } from '../src/shared/types.ts';
import { audioController } from './audioController.ts';

interface SoloistDecoratedImage {
  url?: string;
  uri?: string;
}

interface SoloistEntityItem {
  id?: string;
  uri?: string;
  entity_type?: string;
  name?: string;
  title?: string;
  artists?: Array<{ name?: string }> | string[];
  album?:
    | {
        name?: string;
        images?: Array<{ url?: string }>;
      }
    | string;
  cover_url?: string;
  duration_ms?: number;
  duration?: number;
  decorations?: {
    identity?: {
      name?: string;
      title?: string;
      subtitle?: string;
      artists?: Array<{ name?: string }> | string[];
      parent?: { name?: string };
      album?: { name?: string } | string;
      duration_ms?: number;
    };
    playback?: {
      duration_ms?: number;
      duration?: number;
    };
    visual_identity?: {
      image_url?: string;
      cover_url?: string;
      images?: SoloistDecoratedImage[];
      square_cover_image?: SoloistDecoratedImage;
    };
  };
}

interface SoloistQueueEntry {
  id?: string;
  source?: string;
  uri?: string;
  item?: SoloistEntityItem;
  track?: SoloistEntityItem;
}

interface SoloistPositionPayload {
  position_ms?: number;
  timestamp_ms?: number;
  speed?: number;
}

interface SoloistIncomingMessage {
  type?: string;
  event?: string;
  authenticated?: boolean;
  is_authenticated?: boolean;
  logged_in?: boolean;
  state?: string;
  status?: string;
  is_active?: boolean;
  volume?: number;
  shuffle?: boolean;
  shuffle_state?: boolean;
  position?: SoloistPositionPayload | number;
  position_ms?: number;
  duration_ms?: number;
  timestamp_ms?: number;
  options?: {
    shuffle?: boolean;
    repeat?: string;
  };
  message?: string;
  error?: string | { message?: string };
  context?: {
    uri?: string;
    name?: string;
    decorations?: {
      identity?: {
        name?: string;
      };
    };
  };
  item?: SoloistEntityItem;
  track?: SoloistEntityItem;
  upcoming?: SoloistQueueEntry[];
  previous?: SoloistQueueEntry[];
  queue?: SoloistQueueEntry[];
}

interface PendingErrorWaiter {
  resolve: (errorMessage: string | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

function getSafeSoloistWsUrl(): string {
  const raw = process.env['SOLOIST_WS_URL']?.trim() || 'ws://127.0.0.1:8080';
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '::1' ||
      host === 'borix-soloist';
    if ((parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && isLocalHost) {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Fallback to safe loopback default
  }
  return 'ws://127.0.0.1:8080';
}

function extractArtists(
  artists: Array<{ name?: string }> | string[] | undefined
): string | undefined {
  if (!Array.isArray(artists) || artists.length === 0) return undefined;
  const names = artists
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name || ''))
    .filter(Boolean);
  return names.length > 0 ? names.join(', ') : undefined;
}

function normalizeImageUrl(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('spotify:image:')) {
    const id = trimmed.slice('spotify:image:'.length).trim();
    if (/^[a-fA-F0-9]+$/.test(id)) {
      return `https://i.scdn.co/image/${id}`;
    }
  }
  return undefined;
}

function extractEntityMetadata(item?: SoloistEntityItem): {
  uri?: string;
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  durationMs?: number;
} {
  if (!item) return {};

  const identity = item.decorations?.identity;
  const playback = item.decorations?.playback;
  const visual = item.decorations?.visual_identity;

  const title =
    item.name?.trim() ||
    item.title?.trim() ||
    identity?.name?.trim() ||
    identity?.title?.trim() ||
    undefined;

  const artist =
    extractArtists(item.artists) ||
    extractArtists(identity?.artists) ||
    identity?.subtitle?.trim() ||
    undefined;

  const album =
    typeof item.album === 'string'
      ? item.album.trim() || undefined
      : item.album?.name?.trim() ||
        (typeof identity?.album === 'string'
          ? identity.album.trim() || undefined
          : identity?.album?.name?.trim()) ||
        identity?.parent?.name?.trim() ||
        undefined;

  const coverCandidate =
    item.cover_url ||
    (typeof item.album === 'object' ? item.album?.images?.[0]?.url : undefined) ||
    visual?.image_url ||
    visual?.cover_url ||
    visual?.square_cover_image?.url ||
    visual?.square_cover_image?.uri ||
    visual?.images?.[0]?.url ||
    visual?.images?.[0]?.uri;

  const durationCandidate =
    item.duration_ms ??
    playback?.duration_ms ??
    identity?.duration_ms ??
    item.duration ??
    playback?.duration;
  const durationMs =
    typeof durationCandidate === 'number' &&
    Number.isFinite(durationCandidate) &&
    durationCandidate > 0
      ? Math.round(durationCandidate)
      : undefined;

  return {
    uri: item.uri?.trim() || undefined,
    title,
    artist,
    album,
    coverUrl: normalizeImageUrl(coverCandidate),
    durationMs,
  };
}

function extractTiming(
  msg: SoloistIncomingMessage,
  itemDurationMs?: number,
  isPlaying?: boolean
): { positionMs?: number; durationMs?: number; syncedAt?: number } {
  const durationCandidate = itemDurationMs ?? msg.duration_ms;
  const durationMs =
    typeof durationCandidate === 'number' &&
    Number.isFinite(durationCandidate) &&
    durationCandidate > 0
      ? Math.round(durationCandidate)
      : undefined;

  const posObj =
    msg.position && typeof msg.position === 'object' ? msg.position : undefined;
  const rawPos =
    typeof posObj?.position_ms === 'number'
      ? posObj.position_ms
      : typeof msg.position === 'number'
        ? msg.position
        : typeof msg.position_ms === 'number'
          ? msg.position_ms
          : undefined;

  if (typeof rawPos !== 'number' || !Number.isFinite(rawPos) || rawPos < 0) {
    return { durationMs };
  }

  const now = Date.now();
  const rawTs =
    typeof posObj?.timestamp_ms === 'number'
      ? posObj.timestamp_ms
      : typeof msg.timestamp_ms === 'number'
        ? msg.timestamp_ms
        : undefined;
  const speed = typeof posObj?.speed === 'number' ? posObj.speed : isPlaying ? 1 : 0;

  let adjustedPos = rawPos;
  if (
    speed > 0 &&
    typeof rawTs === 'number' &&
    Number.isFinite(rawTs) &&
    rawTs > 1_000_000_000_000
  ) {
    const delta = now - rawTs;
    if (delta > 0 && delta < 30_000) {
      adjustedPos = rawPos + delta * speed;
    }
  }

  return {
    positionMs: Math.max(0, Math.round(adjustedPos)),
    durationMs,
    syncedAt: now,
  };
}

function mapQueueEntries(
  entries: SoloistQueueEntry[] | undefined,
  options?: { onlyContextSource?: boolean; excludeUri?: string; excludeTitle?: string }
): QueueTrack[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const results: QueueTrack[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;

    if (options?.onlyContextSource) {
      const src = (entry.source || '').toLowerCase().trim();
      // Exclude manually queued leftovers and Spotify autoplay suggestions
      if (src && src !== 'context') continue;
    }

    const meta = extractEntityMetadata(entry.item || entry.track);
    if (!meta.title) continue;

    const uri = meta.uri || entry.uri;
    if (options?.excludeUri && uri && uri === options.excludeUri) continue;
    if (
      options?.excludeTitle &&
      meta.title.toLowerCase() === options.excludeTitle.toLowerCase()
    ) {
      continue;
    }

    const dedupeKey = uri || `${(meta.artist || '').toLowerCase()}::${meta.title.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({
      id: entry.id || `${uri || 'sol'}-${i}`,
      title: meta.title,
      artist: meta.artist || 'Spotify',
      album: meta.album,
      coverUrl: meta.coverUrl,
      uri,
    });

    if (results.length >= 18) break;
  }

  return results;
}

class SoloistClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private status: SoloistStatus;
  private stopped = false;
  private lastSentVolume: { value: number; at: number } | null = null;
  private lastCurrentTrackUri: string | undefined;
  private pendingErrorWaiters: PendingErrorWaiter[] = [];
  private authStateReceived = false;

  constructor() {
    const wsUrl = getSafeSoloistWsUrl();
    const enabled = process.env['BORIX_DISABLE_SOLOIST'] !== 'true';
    this.status = {
      enabled,
      connected: false,
      authenticated: false,
      isActive: false,
      wsUrl,
      error: null,
    };

    if (enabled) {
      this.connect();
    }
  }

  public getStatus(): SoloistStatus {
    return { ...this.status };
  }

  public isAuthStateKnown(): boolean {
    return this.authStateReceived;
  }

  public isReadyForControl(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.status.connected) {
      return false;
    }
    // If Soloist explicitly reported logged_in: false, it needs Zeroconf pairing first.
    // If auth_state hasn't arrived yet, allow attempting the command with error-ack detection.
    return this.status.authenticated || !this.authStateReceived;
  }

  private broadcastStatus(): void {
    audioController.broadcast('soloist', this.getStatus());
  }

  private resolveErrorWaiters(errorMessage: string | null): void {
    const waiters = this.pendingErrorWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(errorMessage);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 10_000);
  }

  private connect(): void {
    if (this.stopped || !this.status.enabled) return;

    try {
      const socket = new WebSocket(this.status.wsUrl, {
        handshakeTimeout: 3000,
      });
      this.ws = socket;

      socket.on('open', () => {
        this.status.connected = true;
        this.status.error = null;
        this.authStateReceived = false;
        console.log(`[BORIX Soloist] Connected to ${this.status.wsUrl}`);
        this.broadcastStatus();
        // Query auth_state first (the only command allowed before login)
        this.requestAuthState();
      });

      socket.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString('utf8')) as SoloistIncomingMessage;
          this.handleMessage(parsed);
        } catch {
          // Ignore malformed JSON frames
        }
      });

      socket.on('error', () => {
        // Soloist is not running locally (normal in preview/non-Pi environments)
        this.status.connected = false;
      });

      socket.on('close', () => {
        const wasConnected = this.status.connected;
        this.ws = null;
        this.status.connected = false;
        this.status.authenticated = false;
        this.status.isActive = false;
        this.authStateReceived = false;
        this.resolveErrorWaiters('Spotify Soloist WebSocket disconnected.');
        if (wasConnected) {
          console.log('[BORIX Soloist] WebSocket disconnected; scheduling reconnect.');
          this.broadcastStatus();
        }
        this.scheduleReconnect();
      });
    } catch {
      this.status.connected = false;
      this.scheduleReconnect();
    }
  }

  private handleMessage(msg: SoloistIncomingMessage): void {
    const eventType = (msg.type || msg.event || '').toLowerCase();
    if (!eventType) return;

    this.status.lastEvent = eventType;

    if (eventType === 'auth_state') {
      this.authStateReceived = true;
      const rawStateStr = (msg.state || msg.status || '').toLowerCase().trim();
      const explicitBool = msg.logged_in ?? msg.authenticated ?? msg.is_authenticated;
      const isAuthed =
        typeof explicitBool === 'boolean'
          ? explicitBool
          : rawStateStr === 'authenticated' || rawStateStr === 'logged_in';
      this.status.authenticated = isAuthed;
      if (typeof msg.is_active === 'boolean') {
        this.status.isActive = msg.is_active;
      } else if (!isAuthed) {
        this.status.isActive = false;
      }
      console.log(
        `[BORIX Soloist] auth_state: logged_in=${isAuthed}, is_active=${Boolean(this.status.isActive)}`
      );
      if (isAuthed) {
        this.status.error = null;
        this.requestState();
      }
      this.broadcastStatus();
      return;
    }

    if (eventType === 'error') {
      const errMsg =
        msg.message ||
        (typeof msg.error === 'string' ? msg.error : msg.error?.message) ||
        'Spotify Soloist returned an error.';
      console.warn(`[BORIX Soloist] error event: ${errMsg}`);
      if (errMsg.toLowerCase().includes('requires authentication') || errMsg.toLowerCase().includes('not logged in')) {
        this.authStateReceived = true;
        this.status.authenticated = false;
        this.status.isActive = false;
      }
      this.status.error = errMsg;
      this.resolveErrorWaiters(errMsg);
      this.broadcastStatus();
      return;
    }

    if (msg.context?.uri) {
      this.status.activeContextUri = msg.context.uri;
    }

    if (typeof msg.is_active === 'boolean') {
      this.status.isActive = msg.is_active;
    }

    if (eventType === 'queue_changed' || eventType === 'queue') {
      const currentState = audioController.getState();
      if (currentState.source === 'spotify') {
        const hasPlaylistContext = Boolean(
          (this.status.activeContextUri || currentState.spotify.contextUri)?.startsWith(
            'spotify:playlist:'
          )
        );
        const upcoming = mapQueueEntries(msg.upcoming || msg.queue, {
          onlyContextSource: hasPlaylistContext,
          excludeUri: this.lastCurrentTrackUri,
          excludeTitle: currentState.track?.title,
        });
        const previous = mapQueueEntries(msg.previous, {
          onlyContextSource: false,
          excludeUri: this.lastCurrentTrackUri,
        });
        audioController.setSpotifyQueue(upcoming, {
          note:
            upcoming.length > 0
              ? 'Playlist Up Next (Soloist)'
              : 'End of current playlist queue',
          previousTracks: previous.length > 0 ? previous : undefined,
        });
      }
      return;
    }

    if (eventType === 'position_sync') {
      const meta = extractEntityMetadata(msg.item || msg.track);
      const timing = extractTiming(
        msg,
        meta.durationMs,
        audioController.getState().status === 'playing'
      );
      if (timing.positionMs !== undefined) {
        audioController.handleSpotifyEvent({
          event: 'position_sync',
          positionMs: timing.positionMs,
          durationMs: timing.durationMs,
          syncedAt: timing.syncedAt,
        });
      }
      return;
    }

    if (
      eventType === 'playback_state' ||
      eventType === 'playback_changed' ||
      eventType === 'track_changed' ||
      eventType === 'context_changed' ||
      eventType === 'device_changed'
    ) {
      this.status.error = null;
      const meta = extractEntityMetadata(msg.item || msg.track);
      if (meta.uri) {
        this.lastCurrentTrackUri = meta.uri;
      }

      const playbackStatus = (msg.status || '').toLowerCase();
      const shuffleVal =
        typeof msg.options?.shuffle === 'boolean'
          ? msg.options.shuffle
          : typeof msg.shuffle === 'boolean'
            ? msg.shuffle
            : typeof msg.shuffle_state === 'boolean'
              ? msg.shuffle_state
              : undefined;

      const contextName =
        msg.context?.name?.trim() ||
        msg.context?.decorations?.identity?.name?.trim() ||
        undefined;

      if (
        playbackStatus === 'playing' ||
        (eventType === 'track_changed' && msg.is_active !== false)
      ) {
        this.status.authenticated = true;
        this.status.isActive = msg.is_active !== false;
        const timing = extractTiming(msg, meta.durationMs, true);
        audioController.handleSpotifyEvent({
          event: 'playing',
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          coverUrl: meta.coverUrl,
          shuffle: shuffleVal,
          contextUri: msg.context?.uri,
          contextName,
          positionMs: timing.positionMs,
          durationMs: timing.durationMs,
          syncedAt: timing.syncedAt,
        });
        // Keep Soloist queue fresh when tracks or contexts change
        if (eventType === 'track_changed' || eventType === 'context_changed') {
          this.requestQueue();
        }
      } else if (playbackStatus === 'paused') {
        this.status.authenticated = true;
        const timing = extractTiming(msg, meta.durationMs, false);
        audioController.handleSpotifyEvent({
          event: 'paused',
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          coverUrl: meta.coverUrl,
          shuffle: shuffleVal,
          contextUri: msg.context?.uri,
          contextName,
          positionMs: timing.positionMs,
          durationMs: timing.durationMs,
          syncedAt: timing.syncedAt,
        });
      } else if (playbackStatus === 'stopped' || playbackStatus === 'idle' || msg.is_active === false) {
        this.status.isActive = false;
        if (audioController.getState().source === 'spotify') {
          audioController.handleSpotifyEvent({ event: 'stopped' });
        }
      }

      if (typeof msg.volume === 'number' && Number.isFinite(msg.volume)) {
        const normalized =
          msg.volume > 100 ? Math.round((msg.volume / 65535) * 100) : Math.round(msg.volume);
        const recentlySent =
          this.lastSentVolume &&
          Date.now() - this.lastSentVolume.at < 900 &&
          Math.abs(this.lastSentVolume.value - normalized) <= 2;
        if (!recentlySent) {
          audioController.handleSpotifyEvent({
            event: 'volume_changed',
            volume: normalized,
          });
        }
      }

      this.broadcastStatus();
    }
  }

  private sendCommand(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify({ type: 'command', ...payload }));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sends a Soloist WebSocket command and waits briefly to detect if Soloist
   * immediately responds with an `error` frame (e.g., unsupported command or unauthenticated).
   */
  public async sendCommandWithAck(
    payload: Record<string, unknown>,
    ackWindowMs = 350
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.isReadyForControl()) {
      return { ok: false, error: 'Spotify Soloist is not connected and authenticated.' };
    }
    const sent = this.sendCommand(payload);
    if (!sent) {
      return { ok: false, error: 'Failed to send command to Spotify Soloist.' };
    }

    const errMsg = await new Promise<string | null>((resolve) => {
      const waiter: PendingErrorWaiter = {
        resolve,
        timer: setTimeout(() => {
          const idx = this.pendingErrorWaiters.indexOf(waiter);
          if (idx !== -1) this.pendingErrorWaiters.splice(idx, 1);
          resolve(null);
        }, ackWindowMs),
      };
      this.pendingErrorWaiters.push(waiter);
    });

    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  }

  public transfer(): boolean {
    return this.sendCommand({ command: 'transfer' });
  }

  public transferWithAck(): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'transfer' }, 350);
  }

  public playPlaylistContext(contextUri: string): boolean {
    return this.sendCommand({
      command: 'play',
      uri: contextUri,
    });
  }

  public playPlaylistContextWithAck(contextUri: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck(
      {
        command: 'play',
        uri: contextUri,
      },
      450
    );
  }

  public resume(): boolean {
    return this.sendCommand({ command: 'play' });
  }

  public resumeWithAck(): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'play' }, 350);
  }

  public pause(): boolean {
    return this.sendCommand({ command: 'pause' });
  }

  public pauseWithAck(): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'pause' }, 350);
  }

  public next(): boolean {
    return this.sendCommand({ command: 'skip_next' });
  }

  public nextWithAck(): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'skip_next' }, 350);
  }

  public previous(): boolean {
    return this.sendCommand({ command: 'skip_prev' });
  }

  public previousWithAck(): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'skip_prev' }, 350);
  }

  public setVolume(volumePercent: number): boolean {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    this.lastSentVolume = { value: clamped, at: Date.now() };
    return this.sendCommand({ command: 'set_volume', volume: clamped });
  }

  public setShuffle(enabled: boolean): boolean {
    return this.sendCommand({ command: 'set_shuffle', enabled });
  }

  public setShuffleWithAck(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.sendCommandWithAck({ command: 'set_shuffle', enabled }, 350);
  }

  public requestAuthState(): boolean {
    return this.sendCommand({ command: 'get_auth_state' });
  }

  public requestState(): boolean {
    return this.sendCommand({ command: 'get_state' });
  }

  public requestQueue(): boolean {
    return this.sendCommand({ command: 'get_queue' });
  }

  public shutdown(): void {
    this.stopped = true;
    this.resolveErrorWaiters('Shutting down');
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

export const soloistClient = new SoloistClient();
