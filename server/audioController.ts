import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type {
  AlsaDevice,
  AudioDriverMode,
  AudioSettings,
  PlaybackState,
  QueueTrack,
  Station,
  StreamQuality,
  TrackMetadata,
  TrackProgress,
} from '../src/shared/types.ts';
import { isValidAlsaDevice } from './security.ts';
import { store } from './store.ts';

type StateListener = (eventName: string, payload: unknown) => void;

interface RadioParadiseNowPlaying {
  artist?: string;
  title?: string;
  album?: string;
  year?: string | number;
  cover?: string;
  cover_med?: string;
  time?: number | string;
}

interface RadioParadiseBlockSong {
  event?: string;
  song_id?: string;
  artist?: string;
  title?: string;
  album?: string;
  year?: string | number;
  cover?: string;
  cover_med?: string;
  duration?: number | string;
  elapsed?: number | string;
}

interface RadioParadiseBlockResponse {
  image_base?: string;
  sched_time_millis?: number | string;
  song?: Record<string, RadioParadiseBlockSong>;
}

function normalizeTrackText(value?: string | null): string {
  if (!value) return '';
  return value.replace(/[\u00a0\s]+/g, ' ').trim().toLowerCase();
}

function trackKeysMatch(
  aArtist?: string | null,
  aTitle?: string | null,
  bArtist?: string | null,
  bTitle?: string | null
): boolean {
  const na = normalizeTrackText(aArtist);
  const nt = normalizeTrackText(aTitle);
  const ba = normalizeTrackText(bArtist);
  const bt = normalizeTrackText(bTitle);
  return Boolean(na && nt && na === ba && nt === bt);
}

function parseIcyTitle(
  raw: string,
  fallbackArtist: string
): { artist: string; title: string } | null {
  const cleaned = raw.replace(/[\u00a0\s]+/g, ' ').trim();
  if (!cleaned) return null;
  const separators = [' - ', ' – '];
  for (const sep of separators) {
    const idx = cleaned.indexOf(sep);
    if (idx > 0 && idx < cleaned.length - sep.length) {
      const artist = cleaned.slice(0, idx).trim();
      const title = cleaned.slice(idx + sep.length).trim();
      if (artist && title) {
        return { artist, title };
      }
    }
  }
  return { artist: fallbackArtist, title: cleaned };
}

function extractIcyStreamTitle(metaBlock: string): string | null {
  const cleaned = metaBlock.replace(/\0+$/g, '').trim();
  if (!cleaned) return null;
  const smartMatch = cleaned.match(/StreamTitle='([^]*?)';(?:[A-Za-z][A-Za-z0-9]*=|$)/i);
  if (smartMatch && smartMatch[1] !== undefined) {
    const val = smartMatch[1].trim();
    return val || null;
  }
  const simpleMatch = cleaned.match(/StreamTitle='([^']*)'/i);
  if (simpleMatch && simpleMatch[1] !== undefined) {
    const val = simpleMatch[1].trim();
    return val || null;
  }
  return null;
}

interface IcyProbeResult {
  supported: boolean;
  title: string | null;
  error?: boolean;
}

async function probeIcyStreamTitle(
  streamUrl: string,
  timeoutMs = 5_000
): Promise<IcyProbeResult> {
  if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
    return { supported: false, title: null };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const res = await fetch(streamUrl, {
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        'Icy-MetaData': '1',
        'User-Agent': 'BORIX/1.0',
        'Cache-Control': 'no-cache',
      },
    });
    if (!res.ok || !res.body) {
      return { supported: true, title: null, error: true };
    }
    const metaintRaw = res.headers.get('icy-metaint');
    const metaint = metaintRaw ? Number.parseInt(metaintRaw, 10) : 0;
    if (!Number.isFinite(metaint) || metaint <= 0 || metaint > 1_048_576) {
      try {
        await res.body.cancel();
      } catch {
        // Ignore cancel errors
      }
      return { supported: false, title: null };
    }

    reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let neededBytes = metaint + 1;

    while (totalBytes < neededBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      totalBytes += value.byteLength;
      if (totalBytes >= metaint + 1 && neededBytes === metaint + 1) {
        const merged = Buffer.concat(chunks);
        const metaLen = merged[metaint] * 16;
        neededBytes = metaint + 1 + metaLen;
      }
    }

    if (totalBytes < metaint + 1) {
      return { supported: true, title: null, error: true };
    }

    const buffer = Buffer.concat(chunks);
    const metaLen = buffer[metaint] * 16;
    if (metaLen === 0) {
      return { supported: true, title: null };
    }
    if (buffer.length < metaint + 1 + metaLen) {
      return { supported: true, title: null, error: true };
    }
    const metaStr = buffer.subarray(metaint + 1, metaint + 1 + metaLen).toString('utf8');
    return {
      supported: true,
      title: extractIcyStreamTitle(metaStr),
    };
  } catch {
    return { supported: true, title: null, error: true };
  } finally {
    clearTimeout(timer);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel errors
      }
    }
  }
}

const STREAM_SYNC_INTERVAL_MS = 30_000;
const STREAM_MISMATCH_RETRY_MS = 3_500;
const API_AHEAD_MAX_HOLD_MS = 90_000;
const ICY_RECENT_GUARD_MS = 12_000;
const MAX_MPV_CACHE_DELAY_MS = 5_000;

const PREVIEW_SPOTIFY_TRACKS: Array<{
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl?: string;
}> = [
  {
    id: 'preview-sp-1',
    title: 'Time (You and I)',
    artist: 'Khruangbin',
    album: 'Mordechai',
    durationMs: 342_000,
  },
  {
    id: 'preview-sp-2',
    title: 'So We Won\'t Forget',
    artist: 'Khruangbin',
    album: 'Mordechai',
    durationMs: 248_000,
  },
  {
    id: 'preview-sp-3',
    title: 'Feels Like We Only Go Backwards',
    artist: 'Tame Impala',
    album: 'Lonerism',
    durationMs: 192_000,
  },
  {
    id: 'preview-sp-4',
    title: 'Redbone',
    artist: 'Childish Gambino',
    album: 'Awaken, My Love!',
    durationMs: 326_000,
  },
  {
    id: 'preview-sp-5',
    title: 'White Ferrari',
    artist: 'Frank Ocean',
    album: 'Blonde',
    durationMs: 248_000,
  },
];

interface ParsedAlsaCard {
  cardNumber: number;
  cardId: string;
  cardName: string;
  deviceNumber: number;
  deviceName: string;
}

function hasHostSoundServer(): boolean {
  const runtimeDir = process.env['XDG_RUNTIME_DIR']?.trim();
  if (runtimeDir) {
    if (
      fs.existsSync(`${runtimeDir}/pipewire-0`) ||
      fs.existsSync(`${runtimeDir}/pulse/native`)
    ) {
      return true;
    }
  }
  const pulseServer = process.env['PULSE_SERVER']?.trim();
  if (pulseServer && pulseServer.startsWith('unix:')) {
    const sockPath = pulseServer.slice('unix:'.length);
    if (sockPath && fs.existsSync(sockPath)) {
      return true;
    }
  }
  return false;
}

function detectAudioDriver(): AudioDriverMode {
  if (process.env.BORIX_FORCE_BROWSER_AUDIO === 'true') {
    return 'browser';
  }
  const mpvCheck = spawnSync('which', ['mpv'], { encoding: 'utf8' });
  if (mpvCheck.status !== 0) {
    return 'browser';
  }
  if (hasHostSoundServer()) {
    return 'alsa';
  }
  if (!fs.existsSync('/dev/snd')) {
    return 'browser';
  }
  const aplayCheck = spawnSync('aplay', ['-l'], { encoding: 'utf8' });
  if (aplayCheck.status !== 0 || !aplayCheck.stdout.includes('card ')) {
    return 'browser';
  }
  return 'alsa';
}

function parseAplayOutput(stdout: string): ParsedAlsaCard[] {
  const results: ParsedAlsaCard[] = [];
  const lineRegex = /^card\s+(\d+):\s+([^\s\[]+)\s+\[([^\]]+)\],\s+device\s+(\d+):\s+([^\[]+)/i;
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(lineRegex);
    if (match) {
      results.push({
        cardNumber: Number(match[1]),
        cardId: match[2].trim(),
        cardName: match[3].trim(),
        deviceNumber: Number(match[4]),
        deviceName: match[5].trim(),
      });
    }
  }
  return results;
}

export class AudioController {
  private mpvProcess: ChildProcess | null = null;
  private mpvIpcSocket: net.Socket | null = null;
  private mpvIpcRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private mpvCacheDurationSec = 0;
  private hasInitialStreamTitle = false;
  private pendingIcyApplyTimer: ReturnType<typeof setTimeout> | null = null;
  private streamSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private streamProbeInFlight = false;
  private streamIcySupported: boolean | null = null;
  private lastIcyKey: string | null = null;
  private lastIcyUpdate: { artist: string; title: string; at: number; source: 'mpv' | 'probe' } | null = null;
  private apiPendingTrack: { key: string; artist: string; title: string; firstSeenAt: number } | null = null;
  private radioSessionSeq = 0;
  private metadataTimer: ReturnType<typeof setTimeout> | null = null;
  private metadataFetchSeq = 0;
  private rpActiveTrackKey: string | null = null;
  private rpActiveDurationMs: number | null = null;
  private channelArtTimer: ReturnType<typeof setInterval> | null = null;
  private startupVolumeTimer: ReturnType<typeof setTimeout> | null = null;
  private startupVolumeApplied = false;
  private listeners = new Set<StateListener>();
  private state: PlaybackState;
  private channelArt: Record<number, string> = {};
  private previewSpotifyIndex = 0;

  constructor() {
    const settings = store.getSettings();
    const driverMode = detectAudioDriver();
    const initialAlsa = this.resolveAlsaDevice(settings);

    this.state = {
      source: 'idle',
      status: 'stopped',
      stationId: null,
      streamUrl: null,
      quality: settings.preferredQuality,
      volume: Math.max(0, Math.min(settings.maxVolume, Math.round(settings.defaultVolume))),
      muted: false,
      driverMode,
      activeAlsaDevice: initialAlsa,
      track: null,
      trackProgress: null,
      spotify: {
        connected: false,
        deviceName: settings.spotifyDeviceName,
        event: 'idle',
        shuffle: false,
      },
      queue: [],
      history: [],
      queueSourceNote: null,
      channelArt: {},
      lastError: null,
      updatedAt: new Date().toISOString(),
    };

    // Apply configured default startup volume to PipeWire/PulseAudio/ALSA right at boot
    // so the sink isn't left muted or at a stale OS level until the user touches the slider.
    if (driverMode === 'alsa') {
      this.applyStartupHardwareVolume();
    }

    // Periodically hydrate live Radio Paradise cover art for Favorites thumbnails
    void this.refreshRadioParadiseChannelArt();
    this.channelArtTimer = setInterval(() => {
      void this.refreshRadioParadiseChannelArt();
    }, 120_000);
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public broadcast(eventName: string, payload: unknown): void {
    for (const listener of this.listeners) {
      try {
        listener(eventName, payload);
      } catch {
        // Ignore broken SSE client listeners
      }
    }
  }

  public getState(): PlaybackState {
    return {
      ...this.state,
      track: this.state.track ? { ...this.state.track } : null,
      trackProgress: this.state.trackProgress ? { ...this.state.trackProgress } : null,
      spotify: { ...this.state.spotify },
      queue: this.state.queue.map((item) => ({ ...item })),
      history: this.state.history.map((item) => ({ ...item })),
      channelArt: { ...this.channelArt },
    };
  }

  private freezeCurrentProgress(): void {
    const cur = this.state.trackProgress;
    if (!cur || cur.durationMs <= 0) return;
    const now = Date.now();
    const elapsedSinceSync =
      this.state.status === 'playing' ? Math.max(0, now - cur.syncedAt) : 0;
    this.state.trackProgress = {
      positionMs: Math.max(0, Math.min(cur.durationMs, Math.round(cur.positionMs + elapsedSinceSync))),
      durationMs: cur.durationMs,
      syncedAt: now,
    };
  }

  private pushHistoryTrack(track: TrackMetadata | null | undefined): void {
    if (!track || !track.title || !track.artist) return;
    if (track.title === 'Live Broadcast' || track.title === 'Live Internet Radio') return;
    const key = `${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
    const existingHead = this.state.history[0];
    if (
      existingHead &&
      `${existingHead.artist.toLowerCase()}::${existingHead.title.toLowerCase()}` === key
    ) {
      return;
    }
    const entry: QueueTrack = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: track.title,
      artist: track.artist,
      album: track.album,
      coverUrl: track.coverUrl,
      playedAt: new Date().toISOString(),
    };
    this.state.history = [
      entry,
      ...this.state.history.filter(
        (item) => `${item.artist.toLowerCase()}::${item.title.toLowerCase()}` !== key
      ),
    ].slice(0, 15);
  }

  private async refreshRadioParadiseChannelArt(): Promise<void> {
    const stations = store.getStations();
    const channels = Array.from(
      new Set(
        stations
          .map((s) => s.rpChannel)
          .filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c <= 5)
      )
    );
    if (channels.length === 0) return;

    let changed = false;
    await Promise.all(
      channels.map(async (chan) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const resp = await fetch(
            `https://api.radioparadise.com/api/now_playing?chan=${chan}&_=${Date.now()}`,
            {
              signal: controller.signal,
              cache: 'no-store',
              headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
            }
          );
          if (!resp.ok) return;
          const data = (await resp.json()) as RadioParadiseNowPlaying;
          const rawCover = data.cover_med || data.cover;
          if (typeof rawCover === 'string' && rawCover.startsWith('https://')) {
            if (this.channelArt[chan] !== rawCover) {
              this.channelArt[chan] = rawCover;
              changed = true;
            }
          }
        } catch {
          // Ignore transient network errors
        } finally {
          clearTimeout(timeout);
        }
      })
    );

    if (changed) {
      this.state.channelArt = { ...this.channelArt };
      this.emitState();
    }
  }

  public listAlsaDevices(): AlsaDevice[] {
    const detectedCards: ParsedAlsaCard[] = [];
    if (fs.existsSync('/dev/snd')) {
      const res = spawnSync('aplay', ['-l'], { encoding: 'utf8' });
      if (res.status === 0 && res.stdout) {
        detectedCards.push(...parseAplayOutput(res.stdout));
      }
    }

    const headphoneCard = detectedCards.find(
      (c) =>
        c.cardId.toLowerCase().includes('headphone') ||
        c.cardName.toLowerCase().includes('headphone') ||
        c.cardName.toLowerCase().includes('bcm2835')
    );

    const usbCard = detectedCards.find(
      (c) =>
        c.cardId.toLowerCase().includes('usb') ||
        c.cardName.toLowerCase().includes('usb') ||
        c.cardName.toLowerCase().includes('dac') ||
        (c.cardNumber > 0 && !c.cardId.toLowerCase().includes('hdmi'))
    );

    const devices: AlsaDevice[] = [
      {
        id: headphoneCard
          ? `plughw:CARD=${headphoneCard.cardId},DEV=${headphoneCard.deviceNumber}`
          : 'plughw:CARD=Headphones,DEV=0',
        label: 'Raspberry Pi 3.5mm Headphone Jack',
        type: 'headphone_jack',
        cardNumber: headphoneCard?.cardNumber,
        detected: Boolean(headphoneCard),
        description: headphoneCard
          ? `Detected: ${headphoneCard.cardName} (Card ${headphoneCard.cardNumber})`
          : 'Built-in analog 3.5mm jack on Raspberry Pi 3B+ / 4',
      },
      {
        id: usbCard
          ? `plughw:CARD=${usbCard.cardId},DEV=${usbCard.deviceNumber}`
          : 'plughw:CARD=DAC,DEV=0',
        label: 'USB Audio DAC',
        type: 'usb_dac',
        cardNumber: usbCard?.cardNumber,
        detected: Boolean(usbCard),
        description: usbCard
          ? `Detected: ${usbCard.cardName} (Card ${usbCard.cardNumber})`
          : 'External USB DAC / amplifier (auto-matched when plugged in)',
      },
    ];

    for (const card of detectedCards) {
      const id = `plughw:CARD=${card.cardId},DEV=${card.deviceNumber}`;
      if (!devices.some((d) => d.id === id)) {
        devices.push({
          id,
          label: `${card.cardName} (${card.deviceName})`,
          type: 'custom',
          cardNumber: card.cardNumber,
          detected: true,
          description: `ALSA Card ${card.cardNumber}, Device ${card.deviceNumber}`,
        });
      }
    }

    return devices;
  }

  public resolveAlsaDevice(settings: AudioSettings): string {
    if (settings.outputMode === 'custom' && isValidAlsaDevice(settings.customAlsaDevice)) {
      return settings.customAlsaDevice.trim();
    }
    const devices = this.listAlsaDevices();
    const matched = devices.find((d) => d.type === settings.outputMode);
    if (matched && isValidAlsaDevice(matched.id)) {
      return matched.id;
    }
    return 'default';
  }

  private emitState(): void {
    this.state = {
      ...this.state,
      updatedAt: new Date().toISOString(),
    };
    this.broadcast('state', this.getState());
  }

  private stopMpvIpcObserver(): void {
    if (this.mpvIpcRetryTimer) {
      clearTimeout(this.mpvIpcRetryTimer);
      this.mpvIpcRetryTimer = null;
    }
    if (this.pendingIcyApplyTimer) {
      clearTimeout(this.pendingIcyApplyTimer);
      this.pendingIcyApplyTimer = null;
    }
    if (this.mpvIpcSocket) {
      try {
        this.mpvIpcSocket.removeAllListeners();
        this.mpvIpcSocket.destroy();
      } catch {
        // Already closed
      }
      this.mpvIpcSocket = null;
    }
    this.mpvCacheDurationSec = 0;
  }

  private clearStreamSyncState(): void {
    this.radioSessionSeq += 1;
    if (this.streamSyncTimer) {
      clearTimeout(this.streamSyncTimer);
      this.streamSyncTimer = null;
    }
    if (this.pendingIcyApplyTimer) {
      clearTimeout(this.pendingIcyApplyTimer);
      this.pendingIcyApplyTimer = null;
    }
    this.hasInitialStreamTitle = false;
    this.streamIcySupported = null;
    this.streamProbeInFlight = false;
    this.lastIcyKey = null;
    this.lastIcyUpdate = null;
    this.apiPendingTrack = null;
  }

  private stopMpvProcess(): void {
    this.stopMpvIpcObserver();
    if (this.mpvProcess) {
      try {
        this.mpvProcess.removeAllListeners();
        this.mpvProcess.kill('SIGTERM');
      } catch {
        // Already exited
      }
      this.mpvProcess = null;
    }
  }

  private stopMetadataPoller(): void {
    this.metadataFetchSeq += 1;
    if (this.metadataTimer) {
      clearTimeout(this.metadataTimer);
      this.metadataTimer = null;
    }
    this.clearStreamSyncState();
    this.rpActiveTrackKey = null;
    this.rpActiveDurationMs = null;
  }

  private scheduleNextStreamSync(delayMs: number, sessionSeq: number): void {
    if (sessionSeq !== this.radioSessionSeq) return;
    if (this.state.source !== 'radio' || this.state.status !== 'playing' || !this.state.streamUrl) {
      return;
    }
    if (this.streamSyncTimer) {
      clearTimeout(this.streamSyncTimer);
    }
    const clampedDelay = Math.max(2_000, Math.min(STREAM_SYNC_INTERVAL_MS, Math.round(delayMs)));
    this.streamSyncTimer = setTimeout(() => {
      this.streamSyncTimer = null;
      void this.runStreamSyncProbe(sessionSeq);
    }, clampedDelay);
  }

  private async runStreamSyncProbe(sessionSeq: number): Promise<void> {
    if (sessionSeq !== this.radioSessionSeq) return;
    if (this.state.source !== 'radio' || this.state.status !== 'playing') return;
    const streamUrl = this.state.streamUrl;
    const stationId = this.state.stationId;
    if (!streamUrl || !stationId) return;

    if (this.streamProbeInFlight) {
      this.scheduleNextStreamSync(STREAM_MISMATCH_RETRY_MS, sessionSeq);
      return;
    }

    // When mpv's IPC observer is actively connected and we are NOT verifying a mismatch,
    // keep probing light (still re-check on the regular 30s cadence in case IPC went silent).
    const station = store.getStationById(stationId);
    if (!station) return;

    this.streamProbeInFlight = true;
    let nextDelayMs = STREAM_SYNC_INTERVAL_MS;
    try {
      const result = await probeIcyStreamTitle(streamUrl);
      if (sessionSeq !== this.radioSessionSeq) return;
      if (this.state.source !== 'radio' || this.state.status !== 'playing') return;

      if (!result.supported) {
        this.streamIcySupported = false;
        // Re-check much less often if stream does not advertise icy-metaint
        nextDelayMs = STREAM_SYNC_INTERVAL_MS;
        return;
      }

      this.streamIcySupported = true;
      if (result.error || !result.title) {
        if (this.apiPendingTrack) {
          nextDelayMs = STREAM_MISMATCH_RETRY_MS;
        }
        return;
      }

      // If mpv IPC is actively connected and already has a cache-delayed transition pending
      // (so the new song flips right when it leaves the buffer), let mpv's timer apply it.
      if (this.mpvIpcSocket && this.pendingIcyApplyTimer) {
        return;
      }

      const mpvRecentlySynced = Boolean(
        this.mpvIpcSocket &&
          this.lastIcyUpdate?.source === 'mpv' &&
          Date.now() - this.lastIcyUpdate.at < 300_000
      );
      const apiStuckLong = Boolean(
        this.apiPendingTrack && Date.now() - this.apiPendingTrack.firstSeenAt > 15_000
      );
      if (mpvRecentlySynced && !apiStuckLong) {
        // Give mpv's demuxer/output buffer priority over the upstream probe so
        // track changes don't jump ahead of the audio leaving the speakers.
        return;
      }

      this.applyStreamIcyTitle(result.title, 'probe');

      // If the API was waiting ahead of the stream and the stream still hasn't switched,
      // re-probe soon so we flip promptly once the track (or post-announcement music) starts.
      if (this.apiPendingTrack) {
        const parsed = parseIcyTitle(result.title, station.name);
        const probeKey = parsed
          ? `${normalizeTrackText(parsed.artist)}::${normalizeTrackText(parsed.title)}`
          : '';
        if (probeKey && probeKey !== this.apiPendingTrack.key) {
          nextDelayMs = STREAM_MISMATCH_RETRY_MS;
        } else {
          this.apiPendingTrack = null;
        }
      }
    } finally {
      this.streamProbeInFlight = false;
      this.scheduleNextStreamSync(nextDelayMs, sessionSeq);
    }
  }

  private scheduleNextMetadataPoll(
    station: Station,
    quality: StreamQuality,
    delayMs: number,
    seq: number
  ): void {
    if (seq !== this.metadataFetchSeq) return;
    if (this.state.source !== 'radio' || this.state.stationId !== station.id) return;
    if (this.state.status !== 'playing') return;

    if (this.metadataTimer) {
      clearTimeout(this.metadataTimer);
    }
    const clampedDelay = Math.max(2_500, Math.min(25_000, Math.round(delayMs)));
    this.metadataTimer = setTimeout(() => {
      this.metadataTimer = null;
      if (this.state.source === 'radio' && this.state.stationId === station.id && this.state.status === 'playing') {
        void this.fetchRadioParadiseMetadata(station, quality);
      }
    }, clampedDelay);
  }

  private applyStreamIcyTitle(rawTitle: string, source: 'mpv' | 'probe'): void {
    if (this.state.source !== 'radio' || this.state.status !== 'playing' || !this.state.stationId) {
      return;
    }
    const station = store.getStationById(this.state.stationId);
    if (!station) return;

    const parsed = parseIcyTitle(rawTitle, station.name);
    if (!parsed) return;

    const nextKey = `${normalizeTrackText(parsed.artist)}::${normalizeTrackText(parsed.title)}`;
    const isRepeat = this.lastIcyKey === nextKey;
    this.lastIcyKey = nextKey;
    this.lastIcyUpdate = { artist: parsed.artist, title: parsed.title, at: Date.now(), source };
    this.streamIcySupported = true;
    this.hasInitialStreamTitle = true;

    if (this.apiPendingTrack && this.apiPendingTrack.key === nextKey) {
      this.apiPendingTrack = null;
    }

    const prevTrack = this.state.track;
    const isSameTrack = trackKeysMatch(
      prevTrack?.artist,
      prevTrack?.title,
      parsed.artist,
      parsed.title
    );
    const isRp = station.rpChannel !== null && station.rpChannel !== undefined;

    if (!isSameTrack) {
      if (prevTrack && normalizeTrackText(prevTrack.artist) !== normalizeTrackText(station.name)) {
        this.pushHistoryTrack(prevTrack);
      }
      this.state.track = {
        artist: parsed.artist,
        title: parsed.title,
        album: isRp ? undefined : prevTrack?.album,
        coverUrl: isRp ? station.thumbnailUrl : station.thumbnailUrl || prevTrack?.coverUrl,
        bitrateLabel:
          this.state.quality === 'flac' && station.flacStreamUrl
            ? 'FLAC Lossless'
            : '320 kbps AAC',
        updatedAt: new Date().toISOString(),
      };
      if (isRp) {
        this.state.trackProgress = null;
        this.rpActiveTrackKey = null;
        this.rpActiveDurationMs = null;
      }
      this.emitState();
    }

    // Trigger an API refresh on Radio Paradise when the stream confirms a new song
    // so artwork, album, duration, and queue sync without jumping ahead of the audio.
    if (isRp && (!isRepeat || !isSameTrack)) {
      void this.fetchRadioParadiseMetadata(station, this.state.quality);
    }
  }

  private handleMpvIcyTitle(rawTitle: string): void {
    if (this.state.source !== 'radio' || this.state.status !== 'playing' || !this.state.stationId) {
      return;
    }
    const station = store.getStationById(this.state.stationId);
    if (!station) return;

    const parsed = parseIcyTitle(rawTitle, station.name);
    if (!parsed) return;

    // On initial tune-in, update immediately. For subsequent track changes while already playing,
    // delay by mpv's demuxer cache duration so metadata flips as the audio actually hits the speakers.
    if (this.pendingIcyApplyTimer) {
      clearTimeout(this.pendingIcyApplyTimer);
      this.pendingIcyApplyTimer = null;
    }

    const delayMs = this.hasInitialStreamTitle
      ? Math.max(0, Math.min(MAX_MPV_CACHE_DELAY_MS, Math.round(this.mpvCacheDurationSec * 1000)))
      : 0;

    if (delayMs <= 150) {
      this.applyStreamIcyTitle(rawTitle, 'mpv');
      return;
    }

    const sessionSeq = this.radioSessionSeq;
    this.pendingIcyApplyTimer = setTimeout(() => {
      this.pendingIcyApplyTimer = null;
      if (sessionSeq === this.radioSessionSeq) {
        this.applyStreamIcyTitle(rawTitle, 'mpv');
      }
    }, delayMs);
  }

  private startMpvIpcObserver(child: ChildProcess, attempts = 0): void {
    if (this.mpvProcess !== child) return;
    const sockPath = '/tmp/borix-mpv.sock';
    if (!fs.existsSync(sockPath)) {
      if (attempts < 20) {
        this.mpvIpcRetryTimer = setTimeout(() => {
          this.mpvIpcRetryTimer = null;
          this.startMpvIpcObserver(child, attempts + 1);
        }, 250);
      }
      return;
    }

    let lineBuffer = '';
    const client = net.createConnection(sockPath, () => {
      if (this.mpvProcess !== child) {
        client.destroy();
        return;
      }
      try {
        client.write(`${JSON.stringify({ command: ['observe_property', 1, 'metadata'] })}\n`);
        client.write(`${JSON.stringify({ command: ['observe_property', 2, 'demuxer-cache-duration'] })}\n`);
      } catch {
        client.destroy();
      }
    });

    this.mpvIpcSocket = client;

    client.on('data', (chunk) => {
      if (this.mpvIpcSocket !== client || this.mpvProcess !== child) return;
      lineBuffer += chunk.toString('utf8');
      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = lineBuffer.slice(0, newlineIdx).trim();
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        newlineIdx = lineBuffer.indexOf('\n');
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as {
            event?: string;
            name?: string;
            data?: unknown;
          };
          if (msg.event === 'property-change' && msg.name === 'demuxer-cache-duration') {
            const val = typeof msg.data === 'number' && Number.isFinite(msg.data) ? msg.data : 0;
            this.mpvCacheDurationSec = Math.max(0, Math.min(10, val));
          } else if (
            msg.event === 'property-change' &&
            msg.name === 'metadata' &&
            msg.data &&
            typeof msg.data === 'object'
          ) {
            const meta = msg.data as Record<string, unknown>;
            const icy =
              (typeof meta['icy-title'] === 'string' && meta['icy-title']) ||
              (typeof meta['StreamTitle'] === 'string' && meta['StreamTitle']) ||
              (typeof meta['title'] === 'string' && meta['title']) ||
              '';
            if (icy) {
              this.handleMpvIcyTitle(icy);
            }
          }
        } catch {
          // Ignore malformed IPC JSON lines
        }
      }
    });

    client.on('error', () => {
      if (this.mpvIpcSocket === client) {
        this.mpvIpcSocket = null;
      }
      client.destroy();
    });

    client.on('close', () => {
      if (this.mpvIpcSocket === client) {
        this.mpvIpcSocket = null;
      }
      if (this.mpvProcess === child && attempts < 20) {
        this.mpvIpcRetryTimer = setTimeout(() => {
          this.mpvIpcRetryTimer = null;
          this.startMpvIpcObserver(child, attempts + 1);
        }, 1_000);
      }
    });
  }

  private clearStartupVolumeTimer(): void {
    if (this.startupVolumeTimer) {
      clearTimeout(this.startupVolumeTimer);
      this.startupVolumeTimer = null;
    }
  }

  private applyStartupHardwareVolume(attempt = 0): void {
    this.clearStartupVolumeTimer();
    const retryDelaysMs = [1_500, 3_000, 6_000, 10_000];
    const applied = this.applyHardwareVolume(this.state.volume, this.state.muted);
    if (applied) {
      this.startupVolumeApplied = true;
      return;
    }
    if (attempt < retryDelaysMs.length) {
      this.startupVolumeTimer = setTimeout(() => {
        this.startupVolumeTimer = null;
        if (!this.startupVolumeApplied) {
          this.applyStartupHardwareVolume(attempt + 1);
        }
      }, retryDelaysMs[attempt]);
    }
  }

  private sendMpvVolume(volume: number, muted = false): void {
    const sockPath = '/tmp/borix-mpv.sock';
    if (!this.mpvProcess || !fs.existsSync(sockPath)) return;
    try {
      const client = net.createConnection(sockPath, () => {
        client.write(`${JSON.stringify({ command: ['set_property', 'mute', muted] })}\n`);
        client.write(`${JSON.stringify({ command: ['set_property', 'volume', volume] })}\n`);
        client.end();
      });
      client.on('error', () => {
        client.destroy();
      });
    } catch {
      // Ignore transient IPC socket errors
    }
  }

  private applyHardwareVolume(volume: number, muted: boolean): boolean {
    if (this.state.driverMode !== 'alsa') return false;
    const safeVol = muted ? 0 : Math.max(0, Math.min(100, Math.round(volume)));
    const levelArg = `${safeVol}%`;
    let hwApplied = false;

    if (hasHostSoundServer()) {
      const volRes = spawnSync('pactl', ['set-sink-volume', '@DEFAULT_SINK@', levelArg], {
        stdio: 'ignore',
      });
      const muteRes = spawnSync('pactl', ['set-sink-mute', '@DEFAULT_SINK@', muted ? '1' : '0'], {
        stdio: 'ignore',
      });
      if (volRes.status === 0 && muteRes.status === 0) {
        hwApplied = true;
      }
    }

    if (!hwApplied) {
      const mixers = ['Headphone', 'PCM', 'Master', 'Digital', 'Speaker'];
      for (const control of mixers) {
        const resWithMute = spawnSync(
          'amixer',
          ['sset', control, levelArg, muted ? 'mute' : 'unmute'],
          { stdio: 'ignore' }
        );
        if (resWithMute.status === 0) {
          hwApplied = true;
          break;
        }
        // Some ALSA mixer controls only expose a volume level without a mute switch
        const resLevelOnly = spawnSync('amixer', ['sset', control, levelArg], {
          stdio: 'ignore',
        });
        if (resLevelOnly.status === 0) {
          hwApplied = true;
          break;
        }
      }
    }

    // Keep mpv at unity gain (100) when the hardware/PipeWire sink controls volume so
    // we don't double-attenuate (e.g. 50% * 50% = 25%). Fall back to mpv software volume
    // only when no system mixer responded.
    this.sendMpvVolume(muted ? 0 : hwApplied ? 100 : safeVol, muted);
    return hwApplied;
  }

  private startMpvStream(streamUrl: string): void {
    this.stopMpvProcess();
    if (this.state.driverMode !== 'alsa') return;

    const settings = store.getSettings();
    const usePipeWire = hasHostSoundServer();
    const alsaDevice = usePipeWire ? 'pipewire/default' : this.resolveAlsaDevice(settings);
    this.state.activeAlsaDevice = alsaDevice;

    const safeVolume = this.state.muted ? 0 : Math.max(0, Math.min(100, Math.round(this.state.volume)));
    // Always sync & unmute the host sink before spawning mpv so playback starts at the
    // configured volume instead of a silent/muted boot state.
    const hwApplied = this.applyHardwareVolume(this.state.volume, this.state.muted);
    if (hwApplied) {
      this.startupVolumeApplied = true;
      this.clearStartupVolumeTimer();
    }
    const mpvVolume = this.state.muted ? 0 : hwApplied ? 100 : safeVolume;

    const args = [
      '--no-video',
      '--no-terminal',
      '--really-quiet',
      '--input-ipc-server=/tmp/borix-mpv.sock',
      `--mute=${this.state.muted ? 'yes' : 'no'}`,
      `--volume=${mpvVolume}`,
      '--cache=yes',
      '--demuxer-max-bytes=256KiB',
      '--demuxer-readahead-secs=4',
    ];

    if (usePipeWire) {
      args.push('--ao=pipewire,pulse,alsa');
    } else if (isValidAlsaDevice(alsaDevice) && alsaDevice !== 'default') {
      args.push(`--audio-device=alsa/${alsaDevice}`);
    } else {
      args.push('--ao=alsa');
    }

    args.push(streamUrl);

    const child = spawn('mpv', args, {
      stdio: 'ignore',
    });

    this.mpvProcess = child;
    this.startMpvIpcObserver(child);

    child.on('error', (err) => {
      if (this.mpvProcess === child) {
        this.stopMpvIpcObserver();
        this.mpvProcess = null;
        this.state.status = 'stopped';
        this.state.lastError = `Audio playback error: ${err.message}`;
        this.emitState();
      }
    });

    child.on('exit', (code) => {
      if (this.mpvProcess === child) {
        this.stopMpvIpcObserver();
        this.mpvProcess = null;
        if (this.state.source === 'radio' && this.state.status === 'playing' && code !== 0) {
          this.state.status = 'stopped';
          this.state.lastError = 'Radio stream disconnected. Select a station to reconnect.';
          this.emitState();
        }
      }
    });
  }

  private async fetchRadioParadiseMetadata(station: Station, quality: StreamQuality): Promise<void> {
    if (station.rpChannel === null || station.rpChannel === undefined) {
      return;
    }
    const chan = Math.floor(Number(station.rpChannel));
    if (!Number.isInteger(chan) || chan < 0 || chan > 5) {
      return;
    }

    const seq = ++this.metadataFetchSeq;
    const cacheBust = Date.now();
    const npController = new AbortController();
    const npTimeout = setTimeout(() => npController.abort(), 5_500);
    let nextPollMs = 15_000;

    try {
      const npRes = await fetch(
        `https://api.radioparadise.com/api/now_playing?chan=${chan}&_=${cacheBust}`,
        {
          signal: npController.signal,
          cache: 'no-store',
          headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        }
      );

      if (seq !== this.metadataFetchSeq) return;
      if (!npRes.ok) {
        nextPollMs = 5_000;
        return;
      }

      const data = (await npRes.json()) as RadioParadiseNowPlaying;
      if (
        seq !== this.metadataFetchSeq ||
        this.state.source !== 'radio' ||
        this.state.stationId !== station.id
      ) {
        return;
      }

      const nextArtist = (data.artist || station.name).trim();
      const nextTitle = (data.title || 'Live Broadcast').trim();
      const nextTrackKey = `${normalizeTrackText(nextArtist)}::${normalizeTrackText(nextTitle)}`;

      // Keep the actual audio stream authoritative over Radio Paradise's scheduled web API clock.
      // During host announcements, voiceovers, or buffer lead times, api/now_playing often switches
      // to the next track before the stream itself does.
      const streamIcy = this.lastIcyUpdate;
      const nowMs = Date.now();
      const apiDisagreesWithStream = Boolean(
        streamIcy &&
          !trackKeysMatch(streamIcy.artist, streamIcy.title, nextArtist, nextTitle)
      );

      if (apiDisagreesWithStream && streamIcy) {
        // Case 1: Stream just switched very recently -> wait for the API to catch up.
        if (nowMs - streamIcy.at < ICY_RECENT_GUARD_MS) {
          nextPollMs = 2_500;
          return;
        }

        // Case 2: Stream has been on the current song longer than 12s while API jumped ahead.
        // Hold the current track until the stream itself confirms the switch (or safety cap expires).
        if (!this.apiPendingTrack || this.apiPendingTrack.key !== nextTrackKey) {
          this.apiPendingTrack = {
            key: nextTrackKey,
            artist: nextArtist,
            title: nextTitle,
            firstSeenAt: nowMs,
          };
        }

        const holdElapsedMs = nowMs - this.apiPendingTrack.firstSeenAt;
        if (this.streamIcySupported !== false && holdElapsedMs < API_AHEAD_MAX_HOLD_MS) {
          // Promptly re-check the live stream when mpv IPC isn't actively feeding us
          if (!this.mpvIpcSocket && !this.streamProbeInFlight) {
            this.scheduleNextStreamSync(1_000, this.radioSessionSeq);
          }
          nextPollMs = 4_000;
          return;
        }

        // Safety fallback: ICY metadata appears stuck for >90s, allow API to take over.
        this.apiPendingTrack = null;
        this.lastIcyKey = null;
        this.lastIcyUpdate = null;
      } else {
        this.apiPendingTrack = null;
      }

      const rawCover = data.cover || data.cover_med;
      const safeCover =
        typeof rawCover === 'string' && rawCover.startsWith('https://')
          ? rawCover
          : undefined;

      if (safeCover) {
        this.channelArt[chan] = safeCover;
        this.state.channelArt = { ...this.channelArt };
      }

      // Record previous track into rolling history when song changes
      const prevTrack = this.state.track;
      const trackChanged = Boolean(
        prevTrack &&
          prevTrack.title &&
          prevTrack.artist &&
          !trackKeysMatch(prevTrack.artist, prevTrack.title, nextArtist, nextTitle)
      );
      if (trackChanged && prevTrack && normalizeTrackText(prevTrack.artist) !== normalizeTrackText(station.name)) {
        this.pushHistoryTrack(prevTrack);
      }

      this.state.track = {
        artist: nextArtist,
        title: nextTitle,
        album: data.album ? String(data.album).trim() : undefined,
        year: data.year ? String(data.year).trim() : undefined,
        coverUrl: safeCover,
        bitrateLabel: quality === 'flac' && station.flacStreamUrl ? 'FLAC Lossless' : '320 kbps AAC',
        updatedAt: new Date().toISOString(),
      };

      const remainingSecRaw =
        data.time !== undefined && data.time !== null ? Number(data.time) : NaN;
      const remainingMs =
        Number.isFinite(remainingSecRaw) && remainingSecRaw >= 0
          ? Math.round(remainingSecRaw * 1000)
          : null;

      // Schedule next API poll conservatively: when close to track end, cross-check the stream
      // rather than racing ahead of host announcements or buffer lag.
      if (remainingMs !== null) {
        if (remainingMs <= 4_000) {
          nextPollMs = 4_000;
          if (!this.mpvIpcSocket && this.streamIcySupported !== false && !this.streamProbeInFlight) {
            this.scheduleNextStreamSync(2_000, this.radioSessionSeq);
          }
        } else {
          nextPollMs = Math.min(20_000, remainingMs + 2_500);
        }
      }

      // Immediately refresh progress if we already know this track's duration
      const knownDur =
        this.rpActiveTrackKey === nextTrackKey ? this.rpActiveDurationMs : null;
      if (knownDur && knownDur > 0 && remainingMs !== null) {
        this.state.trackProgress = {
          positionMs: Math.max(0, Math.min(knownDur, knownDur - remainingMs)),
          durationMs: knownDur,
          syncedAt: Date.now(),
        };
      } else if (trackChanged) {
        this.state.trackProgress = null;
        this.rpActiveTrackKey = null;
        this.rpActiveDurationMs = null;
      }

      // Emit fast now_playing update immediately without waiting for get_block
      this.emitState();

      // Enrich duration, upcoming queue, and earlier history from get_block without blocking track updates
      const blockController = new AbortController();
      const blockTimeout = setTimeout(() => blockController.abort(), 5_500);
      try {
        const blockRes = await fetch(
          `https://api.radioparadise.com/api/get_block?chan=${chan}&info=true&_=${Date.now()}`,
          {
            signal: blockController.signal,
            cache: 'no-store',
            headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
          }
        );

        if (
          !blockRes.ok ||
          seq !== this.metadataFetchSeq ||
          this.state.source !== 'radio' ||
          this.state.stationId !== station.id
        ) {
          return;
        }

        const blockData = (await blockRes.json()) as RadioParadiseBlockResponse;
        if (
          seq !== this.metadataFetchSeq ||
          this.state.source !== 'radio' ||
          this.state.stationId !== station.id
        ) {
          return;
        }

        const imgBaseRaw = blockData.image_base || '//img.radioparadise.com/';
        const imgBase = imgBaseRaw.startsWith('//')
          ? `https:${imgBaseRaw}`
          : imgBaseRaw.startsWith('https://')
            ? imgBaseRaw
            : 'https://img.radioparadise.com/';

        const songs = Object.keys(blockData.song || {})
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => blockData.song![k])
          .filter((s): s is RadioParadiseBlockSong => Boolean(s && s.title && s.artist));

        const normalizeCover = (c?: string): string | undefined => {
          if (!c) return undefined;
          if (c.startsWith('https://')) return c;
          if (c.startsWith('//')) return `https:${c}`;
          const cleaned = c.replace(/^\/+/, '');
          return `${imgBase.replace(/\/+$/, '')}/${cleaned}`;
        };

        const toQueueTrack = (s: RadioParadiseBlockSong, idx: number): QueueTrack => ({
          id: `rp-${chan}-${s.event || s.song_id || idx}`,
          title: (s.title || '').replace(/[\u00a0\s]+/g, ' ').trim(),
          artist: (s.artist || '').replace(/[\u00a0\s]+/g, ' ').trim(),
          album: s.album ? String(s.album).replace(/[\u00a0\s]+/g, ' ').trim() : undefined,
          coverUrl: normalizeCover(s.cover_med || s.cover),
        });

        const matchIdx = songs.findIndex((s) =>
          trackKeysMatch(s.artist, s.title, nextArtist, nextTitle)
        );

        let blockUpdated = false;

        if (matchIdx !== -1) {
          const matchedSong = songs[matchIdx];
          const rawDur =
            matchedSong.duration !== undefined && matchedSong.duration !== null
              ? Number(matchedSong.duration)
              : NaN;
          if (Number.isFinite(rawDur) && rawDur > 0) {
            // Radio Paradise block durations are in milliseconds (e.g. 245000); guard against seconds
            const durationMs = Math.round(rawDur >= 10_000 ? rawDur : rawDur * 1000);
            if (durationMs > 0) {
              this.rpActiveTrackKey = nextTrackKey;
              this.rpActiveDurationMs = durationMs;
              const elapsedSinceNp = Math.max(0, Date.now() - cacheBust);
              const adjustedRemainingMs =
                remainingMs !== null ? Math.max(0, remainingMs - elapsedSinceNp) : null;
              const positionMs =
                adjustedRemainingMs !== null
                  ? Math.max(0, Math.min(durationMs, durationMs - adjustedRemainingMs))
                  : 0;
              this.state.trackProgress = {
                positionMs,
                durationMs,
                syncedAt: Date.now(),
              };
              blockUpdated = true;
            }
          }

          const upcoming = songs.slice(matchIdx + 1).map(toQueueTrack);
          this.state.queue = upcoming;
          this.state.queueSourceNote =
            upcoming.length > 0
              ? 'Radio Paradise live block'
              : 'Next Radio Paradise block loading shortly';
          blockUpdated = true;

          // Pre-populate earlier songs from the block into Previous if not already present
          const blockEarlier = songs.slice(0, matchIdx).reverse().map(toQueueTrack);
          for (const earlier of blockEarlier.reverse()) {
            const key = `${normalizeTrackText(earlier.artist)}::${normalizeTrackText(earlier.title)}`;
            const exists = this.state.history.some(
              (h) => `${normalizeTrackText(h.artist)}::${normalizeTrackText(h.title)}` === key
            );
            if (!exists) {
              this.state.history = [earlier, ...this.state.history].slice(0, 15);
            }
          }
        } else if (songs.length > 0) {
          // Around block boundaries, get_block already points to the upcoming block; list all its songs as Up Next
          const schedMs =
            blockData.sched_time_millis !== undefined
              ? Number(blockData.sched_time_millis)
              : NaN;
          const isUpcomingBlock = Number.isFinite(schedMs) && schedMs > Date.now() - 2_000;
          const upcoming = (isUpcomingBlock
            ? songs
            : songs.filter((s) => !trackKeysMatch(s.artist, s.title, nextArtist, nextTitle))
          )
            .slice(0, 6)
            .map(toQueueTrack);
          this.state.queue = upcoming;
          this.state.queueSourceNote = isUpcomingBlock
            ? 'Next Radio Paradise live block'
            : 'Radio Paradise live block';
          blockUpdated = true;
        }

        if (blockUpdated) {
          this.emitState();
        }
      } catch {
        // Keep existing queue/progress silently if block JSON fails
      } finally {
        clearTimeout(blockTimeout);
      }
    } catch {
      nextPollMs = 5_000;
    } finally {
      clearTimeout(npTimeout);
      this.scheduleNextMetadataPoll(station, quality, nextPollMs, seq);
    }
  }

  private startMetadataPolling(station: Station, quality: StreamQuality): void {
    this.stopMetadataPoller();

    const cachedArt =
      station.rpChannel !== null && station.rpChannel !== undefined
        ? this.channelArt[station.rpChannel]
        : undefined;

    const fallbackTrack: TrackMetadata = {
      artist: station.name,
      title: station.genre || 'Live Internet Radio',
      album: station.description,
      coverUrl: station.thumbnailUrl || cachedArt,
      bitrateLabel: quality === 'flac' && station.flacStreamUrl ? 'FLAC Lossless' : '320 kbps Stream',
      updatedAt: new Date().toISOString(),
    };
    this.state.track = fallbackTrack;
    this.state.trackProgress = null;
    this.state.queue = [];
    this.state.history = [];

    const sessionSeq = this.radioSessionSeq;

    if (station.rpChannel !== null && station.rpChannel !== undefined) {
      this.state.queueSourceNote = 'Loading Radio Paradise upcoming set...';
      void this.fetchRadioParadiseMetadata(station, quality);
      // Probe the live stream shortly after start (so browser mode anchors to the stream too)
      // and periodically every 30s to catch any drift or host-break delays.
      this.scheduleNextStreamSync(this.state.driverMode === 'alsa' ? STREAM_SYNC_INTERVAL_MS : 2_000, sessionSeq);
    } else {
      this.state.queueSourceNote =
        'Live radio streams do not publish upcoming songs. Previously played tracks appear as metadata updates.';
      this.scheduleNextStreamSync(this.state.driverMode === 'alsa' ? STREAM_SYNC_INTERVAL_MS : 2_000, sessionSeq);
    }
  }

  public playStation(stationId: string, requestedQuality?: StreamQuality): PlaybackState {
    const station = store.getStationById(stationId);
    if (!station) {
      throw new Error('Station not found.');
    }

    const settings = store.getSettings();
    const quality: StreamQuality =
      requestedQuality ?? this.state.quality ?? settings.preferredQuality;
    const effectiveQuality: StreamQuality =
      quality === 'flac' && station.flacStreamUrl ? 'flac' : 'aac';
    const streamUrl =
      effectiveQuality === 'flac' && station.flacStreamUrl
        ? station.flacStreamUrl
        : station.streamUrl;

    this.state.source = 'radio';
    this.state.status = 'playing';
    this.state.stationId = station.id;
    this.state.streamUrl = streamUrl;
    this.state.quality = effectiveQuality;
    this.state.lastError = null;
    this.state.trackProgress = null;
    this.state.activeAlsaDevice = this.resolveAlsaDevice(settings);
    this.state.spotify = {
      ...this.state.spotify,
      connected: false,
      event: 'idle',
      deviceName: settings.spotifyDeviceName,
    };

    this.startMpvStream(streamUrl);
    this.startMetadataPolling(station, effectiveQuality);
    this.emitState();
    return this.getState();
  }

  public controlPlayback(action: 'pause' | 'resume' | 'stop' | 'next' | 'prev'): PlaybackState {
    const stations = store.getStations();

    if (action === 'next' || action === 'prev') {
      if (this.state.source === 'spotify') {
        // In browser preview mode, cycle through preview Spotify tracks to demonstrate Queue & Previous
        if (this.state.driverMode === 'browser') {
          const delta = action === 'next' ? 1 : -1;
          this.previewSpotifyIndex =
            (this.previewSpotifyIndex + delta + PREVIEW_SPOTIFY_TRACKS.length) %
            PREVIEW_SPOTIFY_TRACKS.length;
          const nextTrack = PREVIEW_SPOTIFY_TRACKS[this.previewSpotifyIndex];
          const upcoming = Array.from({ length: PREVIEW_SPOTIFY_TRACKS.length - 1 }, (_, i) => {
            const item =
              PREVIEW_SPOTIFY_TRACKS[
                (this.previewSpotifyIndex + i + 1) % PREVIEW_SPOTIFY_TRACKS.length
              ];
            return {
              id: item.id,
              title: item.title,
              artist: item.artist,
              album: item.album,
            };
          });
          this.handleSpotifyEvent({
            event: 'playing',
            title: nextTrack.title,
            artist: nextTrack.artist,
            album: nextTrack.album,
            positionMs: 0,
            durationMs: nextTrack.durationMs,
            syncedAt: Date.now(),
            queue: upcoming,
            queueSourceNote: 'Preview Spotify queue',
          });
        }
        return this.getState();
      }
      if (stations.length === 0) return this.getState();
      const currentIdx = stations.findIndex((s) => s.id === this.state.stationId);
      const delta = action === 'next' ? 1 : -1;
      const nextIdx =
        currentIdx === -1
          ? 0
          : (currentIdx + delta + stations.length) % stations.length;
      return this.playStation(stations[nextIdx].id, this.state.quality);
    }

    if (action === 'stop') {
      this.stopMpvProcess();
      this.stopMetadataPoller();
      this.state.source = 'idle';
      this.state.status = 'stopped';
      this.state.streamUrl = null;
      this.state.track = null;
      this.state.trackProgress = null;
      this.state.queue = [];
      this.state.history = [];
      this.state.queueSourceNote = null;
      this.state.lastError = null;
      this.state.spotify = {
        ...this.state.spotify,
        connected: false,
        event: 'stopped',
      };
      this.emitState();
      return this.getState();
    }

    if (action === 'pause') {
      if (this.state.source === 'radio') {
        this.freezeCurrentProgress();
        this.stopMpvProcess();
        this.state.status = 'paused';
        this.emitState();
      } else if (this.state.source === 'spotify') {
        this.freezeCurrentProgress();
        this.state.status = 'paused';
        this.state.spotify = { ...this.state.spotify, event: 'paused' };
        this.emitState();
      }
      return this.getState();
    }

    if (action === 'resume') {
      if (this.state.source === 'radio' && this.state.stationId) {
        return this.playStation(this.state.stationId, this.state.quality);
      }
      if (this.state.source === 'idle' && stations.length > 0) {
        return this.playStation(stations[0].id, this.state.quality);
      }
      if (this.state.source === 'spotify') {
        if (this.state.trackProgress) {
          this.state.trackProgress = {
            ...this.state.trackProgress,
            syncedAt: Date.now(),
          };
        }
        this.state.status = 'playing';
        this.state.spotify = { ...this.state.spotify, event: 'playing' };
        this.emitState();
      }
    }

    return this.getState();
  }

  public setQuality(quality: StreamQuality): PlaybackState {
    this.state.quality = quality;
    if (this.state.source === 'radio' && this.state.stationId && this.state.status === 'playing') {
      return this.playStation(this.state.stationId, quality);
    }
    this.emitState();
    return this.getState();
  }

  public setVolume(nextVolume?: number, nextMuted?: boolean): PlaybackState {
    const settings = store.getSettings();
    if (typeof nextVolume === 'number' && Number.isFinite(nextVolume)) {
      const clamped = Math.max(0, Math.min(settings.maxVolume, Math.round(nextVolume)));
      this.state.volume = clamped;
      if (clamped > 0 && nextMuted === undefined) {
        this.state.muted = false;
      }
    }
    if (typeof nextMuted === 'boolean') {
      this.state.muted = nextMuted;
    }

    this.startupVolumeApplied = true;
    this.clearStartupVolumeTimer();
    this.applyHardwareVolume(this.state.volume, this.state.muted);

    // If mpv is playing on Pi and ALSA mixer didn't exist, restarting volume isn't needed when amixer works
    this.emitState();
    return this.getState();
  }

  public setSpotifyShuffle(enabled: boolean): PlaybackState {
    this.state.spotify = {
      ...this.state.spotify,
      shuffle: enabled,
    };
    this.emitState();
    return this.getState();
  }

  public shufflePreviewQueue(): PlaybackState {
    if (this.state.source === 'spotify' && this.state.driverMode === 'browser') {
      const nextQueue = this.state.queue.slice();
      for (let i = nextQueue.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [nextQueue[i], nextQueue[j]] = [nextQueue[j], nextQueue[i]];
      }
      // Guarantee a visible order change when 2+ tracks exist in preview
      if (
        nextQueue.length >= 2 &&
        nextQueue.every((item, idx) => item.id === this.state.queue[idx]?.id)
      ) {
        [nextQueue[0], nextQueue[1]] = [nextQueue[1], nextQueue[0]];
      }
      this.state.queue = nextQueue;
      this.state.spotify = {
        ...this.state.spotify,
        shuffle: true,
        lastEventAt: new Date().toISOString(),
      };
      this.state.queueSourceNote = 'Preview Spotify queue (reshuffled)';
      this.emitState();
    }
    return this.getState();
  }

  public setSpotifyQueue(
    queue: QueueTrack[],
    options?: {
      shuffle?: boolean;
      note?: string | null;
      currentTrack?: QueueTrack;
      previousTracks?: QueueTrack[];
      contextUri?: string;
      isPlaying?: boolean;
      progress?: TrackProgress | null;
    }
  ): PlaybackState {
    if (this.state.source === 'spotify') {
      this.state.queue = queue.slice(0, 18);
      if (options?.note !== undefined) {
        this.state.queueSourceNote = options.note;
      }
      if (typeof options?.shuffle === 'boolean') {
        this.state.spotify = {
          ...this.state.spotify,
          shuffle: options.shuffle,
        };
      }
      if (options?.contextUri) {
        this.state.spotify = {
          ...this.state.spotify,
          contextUri: options.contextUri,
        };
      }
      if (typeof options?.isPlaying === 'boolean') {
        if (!options.isPlaying && !options.progress) {
          this.freezeCurrentProgress();
        }
        this.state.status = options.isPlaying ? 'playing' : 'paused';
        this.state.spotify = {
          ...this.state.spotify,
          event: options.isPlaying ? 'playing' : 'paused',
        };
      }
      if (Array.isArray(options?.previousTracks) && options.previousTracks.length > 0) {
        const merged: QueueTrack[] = [];
        const seen = new Set<string>();
        for (const item of [...options.previousTracks, ...this.state.history]) {
          const key = `${item.artist.toLowerCase()}::${item.title.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
          if (merged.length >= 15) break;
        }
        this.state.history = merged;
      }
      let trackChanged = false;
      if (options?.currentTrack) {
        const cur = options.currentTrack;
        const prev = this.state.track;
        trackChanged = Boolean(
          prev &&
            prev.title &&
            prev.artist &&
            (prev.title.toLowerCase() !== cur.title.toLowerCase() ||
              prev.artist.toLowerCase() !== cur.artist.toLowerCase())
        );
        if (
          trackChanged &&
          prev &&
          !prev.artist.startsWith('Spotify Soloist') &&
          !prev.artist.startsWith('Spotify ·')
        ) {
          this.pushHistoryTrack(prev);
        }
        this.state.track = {
          artist: cur.artist,
          title: cur.title,
          album: cur.album,
          coverUrl: cur.coverUrl || this.state.track?.coverUrl,
          bitrateLabel: 'Spotify Connect · 320 kbps',
          updatedAt: new Date().toISOString(),
        };
        this.state.spotify = {
          ...this.state.spotify,
          artist: cur.artist,
          title: cur.title,
          album: cur.album,
          coverUrl: cur.coverUrl || this.state.spotify.coverUrl,
        };
      }
      if (
        options?.progress &&
        Number.isFinite(options.progress.durationMs) &&
        options.progress.durationMs > 0
      ) {
        const dur = Math.round(options.progress.durationMs);
        const pos = Math.max(0, Math.min(dur, Math.round(options.progress.positionMs)));
        this.state.trackProgress = {
          positionMs: pos,
          durationMs: dur,
          syncedAt: options.progress.syncedAt || Date.now(),
        };
      } else if (trackChanged) {
        this.state.trackProgress = null;
      }
      this.emitState();
    }
    return this.getState();
  }

  public handleSpotifyEvent(payload: {
    event: string;
    artist?: string;
    title?: string;
    album?: string;
    coverUrl?: string;
    volume?: number;
    shuffle?: boolean;
    contextUri?: string;
    contextName?: string;
    positionMs?: number;
    durationMs?: number;
    syncedAt?: number;
    queue?: QueueTrack[];
    queueSourceNote?: string | null;
    resetQueue?: boolean;
  }): PlaybackState {
    const settings = store.getSettings();
    const ev = (payload.event || '').toLowerCase().trim();

    if (ev === 'volume_changed' && typeof payload.volume === 'number' && Number.isFinite(payload.volume)) {
      // librespot/Soloist reports 0..65535 or 0..100
      const normalized =
        payload.volume > 100
          ? Math.round((payload.volume / 65535) * 100)
          : Math.round(payload.volume);
      this.state.volume = Math.max(0, Math.min(settings.maxVolume, normalized));
      this.state.muted = this.state.volume === 0;
      this.applyHardwareVolume(this.state.volume, this.state.muted);
      this.emitState();
      return this.getState();
    }

    if (ev === 'position_sync') {
      if (this.state.source === 'spotify') {
        const dur =
          typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0
            ? Math.round(payload.durationMs)
            : this.state.trackProgress?.durationMs;
        if (
          dur &&
          dur > 0 &&
          typeof payload.positionMs === 'number' &&
          Number.isFinite(payload.positionMs)
        ) {
          this.state.trackProgress = {
            positionMs: Math.max(0, Math.min(dur, Math.round(payload.positionMs))),
            durationMs: dur,
            syncedAt: payload.syncedAt || Date.now(),
          };
          this.emitState();
        }
      }
      return this.getState();
    }

    const takeoverEvents = new Set(['session_connected', 'playing', 'started', 'changed', 'track_changed']);
    if (takeoverEvents.has(ev)) {
      const switchedFromRadio = this.state.source === 'radio';
      const switchedFromNonSpotify = this.state.source !== 'spotify';
      const contextChanged = Boolean(
        payload.contextUri &&
          this.state.spotify.contextUri &&
          payload.contextUri !== this.state.spotify.contextUri
      );
      const shouldResetQueue = Boolean(switchedFromRadio || payload.resetQueue || contextChanged);

      // Automatically stop/pause radio so ALSA/PipeWire hardware is released cleanly for Spotify Connect
      if (settings.autoTakeoverSpotify || switchedFromRadio) {
        this.stopMpvProcess();
        this.stopMetadataPoller();
      }
      if (switchedFromNonSpotify) {
        // Ensure the hardware sink is unmuted and at BORIX's configured level when Spotify starts
        const hwApplied = this.applyHardwareVolume(this.state.volume, this.state.muted);
        if (hwApplied) {
          this.startupVolumeApplied = true;
          this.clearStartupVolumeTimer();
        }
      }
      if (shouldResetQueue) {
        this.state.queue = [];
        if (switchedFromRadio || payload.resetQueue) {
          this.state.history = [];
        }
      }

      const prevSpotify = this.state.spotify;
      const artist = payload.resetQueue
        ? payload.artist?.trim() || 'Spotify Connect'
        : payload.artist?.trim() || prevSpotify.artist || 'Spotify Connect';
      const title = payload.resetQueue
        ? payload.title?.trim() || `Streaming to ${settings.spotifyDeviceName}`
        : payload.title?.trim() || prevSpotify.title || `Streaming to ${settings.spotifyDeviceName}`;
      const album = payload.resetQueue
        ? payload.album?.trim()
        : payload.album?.trim() || prevSpotify.album;
      const coverUrl = payload.resetQueue
        ? payload.coverUrl && payload.coverUrl.startsWith('https://')
          ? payload.coverUrl
          : undefined
        : payload.coverUrl && payload.coverUrl.startsWith('https://')
          ? payload.coverUrl
          : prevSpotify.coverUrl;

      // Record previous Spotify song in history when the track changes within the same session
      const prevTrack = this.state.track;
      const trackChanged = Boolean(
        prevTrack &&
          prevTrack.title &&
          prevTrack.artist &&
          (prevTrack.title.toLowerCase() !== title.toLowerCase() ||
            prevTrack.artist.toLowerCase() !== artist.toLowerCase())
      );
      if (
        !shouldResetQueue &&
        trackChanged &&
        prevTrack &&
        !prevTrack.artist.startsWith('Spotify Soloist') &&
        !prevTrack.artist.startsWith('Spotify ·')
      ) {
        this.pushHistoryTrack(prevTrack);
      }

      this.state.source = 'spotify';
      this.state.status = ev === 'session_connected' ? 'buffering' : 'playing';
      this.state.streamUrl = null;
      this.state.lastError = null;
      this.state.spotify = {
        connected: true,
        deviceName: settings.spotifyDeviceName,
        event: ev,
        artist,
        title,
        album,
        coverUrl,
        shuffle:
          typeof payload.shuffle === 'boolean' ? payload.shuffle : Boolean(prevSpotify.shuffle),
        contextUri: payload.contextUri ?? prevSpotify.contextUri,
        contextName: payload.contextName ?? prevSpotify.contextName,
        lastEventAt: new Date().toISOString(),
      };
      this.state.track = {
        artist,
        title,
        album,
        coverUrl,
        bitrateLabel: 'Spotify Connect · 320 kbps',
        updatedAt: new Date().toISOString(),
      };

      const incomingDur =
        typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0
          ? Math.round(payload.durationMs)
          : !shouldResetQueue && !trackChanged
            ? this.state.trackProgress?.durationMs
            : undefined;
      if (incomingDur && incomingDur > 0) {
        const incomingPos =
          typeof payload.positionMs === 'number' && Number.isFinite(payload.positionMs)
            ? Math.round(payload.positionMs)
            : !shouldResetQueue && !trackChanged && this.state.trackProgress
              ? this.state.trackProgress.positionMs
              : 0;
        this.state.trackProgress = {
          positionMs: Math.max(0, Math.min(incomingDur, incomingPos)),
          durationMs: incomingDur,
          syncedAt: payload.syncedAt || Date.now(),
        };
      } else if (shouldResetQueue || trackChanged) {
        this.state.trackProgress = null;
      }

      if (Array.isArray(payload.queue)) {
        this.state.queue = payload.queue;
      }
      if (payload.queueSourceNote !== undefined) {
        this.state.queueSourceNote = payload.queueSourceNote;
      } else if (!this.state.queueSourceNote) {
        this.state.queueSourceNote = 'Current playlist Up Next';
      }
      this.emitState();
      return this.getState();
    }

    if (ev === 'paused') {
      if (this.state.source === 'spotify') {
        const dur =
          typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0
            ? Math.round(payload.durationMs)
            : this.state.trackProgress?.durationMs;
        if (
          dur &&
          dur > 0 &&
          typeof payload.positionMs === 'number' &&
          Number.isFinite(payload.positionMs)
        ) {
          this.state.trackProgress = {
            positionMs: Math.max(0, Math.min(dur, Math.round(payload.positionMs))),
            durationMs: dur,
            syncedAt: payload.syncedAt || Date.now(),
          };
        } else {
          this.freezeCurrentProgress();
        }
        this.state.status = 'paused';
        this.state.spotify = {
          ...this.state.spotify,
          connected: true,
          event: 'paused',
          shuffle:
            typeof payload.shuffle === 'boolean'
              ? payload.shuffle
              : Boolean(this.state.spotify.shuffle),
          lastEventAt: new Date().toISOString(),
        };
        this.emitState();
      }
      return this.getState();
    }

    if (ev === 'stopped' || ev === 'session_disconnected' || ev === 'sink_inactive') {
      if (this.state.source === 'spotify') {
        this.state.source = 'idle';
        this.state.status = 'stopped';
        this.state.track = null;
        this.state.trackProgress = null;
        this.state.queue = [];
        this.state.history = [];
        this.state.queueSourceNote = null;
        this.state.spotify = {
          connected: false,
          deviceName: settings.spotifyDeviceName,
          event: ev,
          shuffle: false,
          lastEventAt: new Date().toISOString(),
        };
        this.emitState();
      }
      return this.getState();
    }

    return this.getState();
  }

  public syncSettings(settings: AudioSettings): void {
    const nextAlsa = this.resolveAlsaDevice(settings);
    const alsaChanged = nextAlsa !== this.state.activeAlsaDevice;
    this.state.activeAlsaDevice = nextAlsa;
    this.state.spotify = {
      ...this.state.spotify,
      deviceName: settings.spotifyDeviceName,
    };
    if (this.state.volume > settings.maxVolume) {
      this.state.volume = settings.maxVolume;
      this.applyHardwareVolume(this.state.volume, this.state.muted);
    }

    if (alsaChanged && this.state.source === 'radio' && this.state.stationId && this.state.status === 'playing') {
      this.playStation(this.state.stationId, this.state.quality);
      return;
    }

    this.emitState();
  }

  public shutdown(): void {
    this.clearStartupVolumeTimer();
    this.stopMpvProcess();
    this.stopMetadataPoller();
    if (this.channelArtTimer) {
      clearInterval(this.channelArtTimer);
      this.channelArtTimer = null;
    }
  }
}

export const audioController = new AudioController();
