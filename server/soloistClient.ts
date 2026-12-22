import WebSocket from 'ws';
import type { SoloistStatus } from '../src/shared/types.ts';
import { audioController } from './audioController.ts';

interface SoloistIncomingMessage {
  type?: string;
  event?: string;
  authenticated?: boolean;
  is_authenticated?: boolean;
  status?: string;
  is_active?: boolean;
  volume?: number;
  shuffle?: boolean;
  shuffle_state?: boolean;
  message?: string;
  context?: {
    uri?: string;
  };
  item?: {
    name?: string;
    title?: string;
    artists?: Array<{ name?: string }> | string[];
    album?: {
      name?: string;
      images?: Array<{ url?: string }>;
    } | string;
    cover_url?: string;
  };
  track?: {
    name?: string;
    artists?: Array<{ name?: string }> | string[];
    album?: string;
    cover_url?: string;
  };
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

function extractArtists(artists: Array<{ name?: string }> | string[] | undefined): string | undefined {
  if (!Array.isArray(artists) || artists.length === 0) return undefined;
  const names = artists
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name || ''))
    .filter(Boolean);
  return names.length > 0 ? names.join(', ') : undefined;
}

class SoloistClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private status: SoloistStatus;
  private stopped = false;

  constructor() {
    const wsUrl = getSafeSoloistWsUrl();
    const enabled = process.env['BORIX_DISABLE_SOLOIST'] !== 'true';
    this.status = {
      enabled,
      connected: false,
      authenticated: false,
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

  private broadcastStatus(): void {
    audioController.broadcast('soloist', this.getStatus());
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
        this.broadcastStatus();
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
        if (wasConnected) {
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
      this.status.authenticated = Boolean(msg.authenticated ?? msg.is_authenticated);
      this.broadcastStatus();
      return;
    }

    if (eventType === 'error') {
      this.status.error = msg.message || 'Spotify Soloist returned an error.';
      this.broadcastStatus();
      return;
    }

    if (msg.context?.uri) {
      this.status.activeContextUri = msg.context.uri;
    }

    if (
      eventType === 'playback_state' ||
      eventType === 'playback_changed' ||
      eventType === 'track_changed' ||
      eventType === 'context_changed'
    ) {
      const item = msg.item || msg.track;
      const title = item?.name || (msg.item?.title ?? undefined);
      const artist = extractArtists(item?.artists);
      const album =
        typeof item?.album === 'string'
          ? item.album
          : item?.album?.name;
      const coverUrl =
        item?.cover_url ||
        (typeof item?.album === 'object' ? item?.album?.images?.[0]?.url : undefined);

      const playbackStatus = (msg.status || '').toLowerCase();
      const shuffleVal =
        typeof msg.shuffle === 'boolean'
          ? msg.shuffle
          : typeof msg.shuffle_state === 'boolean'
            ? msg.shuffle_state
            : undefined;
      if (playbackStatus === 'playing' || (eventType === 'track_changed' && msg.is_active !== false)) {
        this.status.authenticated = true;
        audioController.handleSpotifyEvent({
          event: 'playing',
          title,
          artist,
          album,
          coverUrl,
          shuffle: shuffleVal,
          contextUri: msg.context?.uri,
        });
      } else if (playbackStatus === 'paused') {
        audioController.handleSpotifyEvent({
          event: 'paused',
          title,
          artist,
          album,
          coverUrl,
          shuffle: shuffleVal,
          contextUri: msg.context?.uri,
        });
      } else if (playbackStatus === 'stopped' || msg.is_active === false) {
        audioController.handleSpotifyEvent({ event: 'stopped' });
      }

      if (typeof msg.volume === 'number' && Number.isFinite(msg.volume)) {
        audioController.handleSpotifyEvent({
          event: 'volume_changed',
          volume: msg.volume,
        });
      }

      this.broadcastStatus();
    }
  }

  private sendCommand(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify({ type: 'command', ...payload }));
    return true;
  }

  public playPlaylistContext(contextUri: string): boolean {
    return this.sendCommand({
      command: 'play',
      context: { uri: contextUri },
    });
  }

  public resume(): boolean {
    return this.sendCommand({ command: 'play' });
  }

  public pause(): boolean {
    return this.sendCommand({ command: 'pause' });
  }

  public next(): boolean {
    return this.sendCommand({ command: 'next' });
  }

  public previous(): boolean {
    return this.sendCommand({ command: 'previous' });
  }

  public setVolume(volumePercent: number): boolean {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    return this.sendCommand({ command: 'set_volume', volume: clamped });
  }

  public setShuffle(enabled: boolean): boolean {
    return this.sendCommand({ command: 'shuffle', enabled, state: enabled });
  }

  public shutdown(): void {
    this.stopped = true;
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
