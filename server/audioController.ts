import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type {
  AlsaDevice,
  AudioDriverMode,
  AudioSettings,
  PlaybackState,
  Station,
  StreamQuality,
  TrackMetadata,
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
}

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
  private metadataTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<StateListener>();
  private state: PlaybackState;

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
      volume: Math.min(settings.defaultVolume, settings.maxVolume),
      muted: false,
      driverMode,
      activeAlsaDevice: initialAlsa,
      track: null,
      spotify: {
        connected: false,
        deviceName: settings.spotifyDeviceName,
        event: 'idle',
      },
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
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
      spotify: { ...this.state.spotify },
    };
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

  private stopMpvProcess(): void {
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
    if (this.metadataTimer) {
      clearInterval(this.metadataTimer);
      this.metadataTimer = null;
    }
  }

  private sendMpvVolume(volume: number): void {
    const sockPath = '/tmp/borix-mpv.sock';
    if (!this.mpvProcess || !fs.existsSync(sockPath)) return;
    try {
      const client = net.createConnection(sockPath, () => {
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

  private applyHardwareVolume(volume: number, muted: boolean): void {
    if (this.state.driverMode !== 'alsa') return;
    const safeVol = muted ? 0 : Math.max(0, Math.min(100, Math.round(volume)));
    this.sendMpvVolume(safeVol);
    const levelArg = `${safeVol}%`;

    if (hasHostSoundServer()) {
      spawnSync('pactl', ['set-sink-mute', '@DEFAULT_SINK@', muted ? '1' : '0'], {
        stdio: 'ignore',
      });
      const pactlVol = spawnSync('pactl', ['set-sink-volume', '@DEFAULT_SINK@', levelArg], {
        stdio: 'ignore',
      });
      if (pactlVol.status === 0) {
        return;
      }
    }

    const mixers = ['Headphone', 'PCM', 'Master', 'Digital', 'Speaker'];
    for (const control of mixers) {
      const res = spawnSync('amixer', ['sset', control, levelArg], {
        stdio: 'ignore',
      });
      if (res.status === 0) {
        break;
      }
    }
  }

  private startMpvStream(streamUrl: string): void {
    this.stopMpvProcess();
    if (this.state.driverMode !== 'alsa') return;

    const settings = store.getSettings();
    const usePipeWire = hasHostSoundServer();
    const alsaDevice = usePipeWire ? 'pipewire/default' : this.resolveAlsaDevice(settings);
    this.state.activeAlsaDevice = alsaDevice;

    const safeVolume = this.state.muted ? 0 : Math.max(0, Math.min(100, Math.round(this.state.volume)));
    const args = [
      '--no-video',
      '--no-terminal',
      '--really-quiet',
      '--input-ipc-server=/tmp/borix-mpv.sock',
      `--volume=${safeVolume}`,
      '--cache=yes',
      '--demuxer-max-bytes=4MiB',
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

    child.on('error', (err) => {
      if (this.mpvProcess === child) {
        this.mpvProcess = null;
        this.state.status = 'stopped';
        this.state.lastError = `Audio playback error: ${err.message}`;
        this.emitState();
      }
    });

    child.on('exit', (code) => {
      if (this.mpvProcess === child) {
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

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch(
        `https://api.radioparadise.com/api/now_playing?chan=${chan}`,
        {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        }
      );
      if (!response.ok) return;
      const data = (await response.json()) as RadioParadiseNowPlaying;
      if (this.state.source !== 'radio' || this.state.stationId !== station.id) {
        return;
      }

      const rawCover = data.cover || data.cover_med;
      const safeCover =
        typeof rawCover === 'string' && rawCover.startsWith('https://')
          ? rawCover
          : undefined;

      this.state.track = {
        artist: (data.artist || station.name).trim(),
        title: (data.title || 'Live Broadcast').trim(),
        album: data.album ? String(data.album).trim() : undefined,
        year: data.year ? String(data.year).trim() : undefined,
        coverUrl: safeCover,
        bitrateLabel: quality === 'flac' && station.flacStreamUrl ? 'FLAC Lossless' : '320 kbps AAC',
        updatedAt: new Date().toISOString(),
      };
      this.emitState();
    } catch {
      // Keep existing track info silently if metadata fetch times out
    } finally {
      clearTimeout(timeout);
    }
  }

  private startMetadataPolling(station: Station, quality: StreamQuality): void {
    this.stopMetadataPoller();

    const fallbackTrack: TrackMetadata = {
      artist: station.name,
      title: station.genre || 'Live Internet Radio',
      album: station.description,
      bitrateLabel: quality === 'flac' && station.flacStreamUrl ? 'FLAC Lossless' : '320 kbps Stream',
      updatedAt: new Date().toISOString(),
    };
    this.state.track = fallbackTrack;

    if (station.rpChannel !== null && station.rpChannel !== undefined) {
      void this.fetchRadioParadiseMetadata(station, quality);
      this.metadataTimer = setInterval(() => {
        if (this.state.source === 'radio' && this.state.stationId === station.id) {
          void this.fetchRadioParadiseMetadata(station, quality);
        }
      }, 20_000);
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
        this.stopMpvProcess();
        this.state.status = 'paused';
        this.emitState();
      } else if (this.state.source === 'spotify') {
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

    this.applyHardwareVolume(this.state.volume, this.state.muted);

    // If mpv is playing on Pi and ALSA mixer didn't exist, restarting volume isn't needed when amixer works
    this.emitState();
    return this.getState();
  }

  public handleSpotifyEvent(payload: {
    event: string;
    artist?: string;
    title?: string;
    album?: string;
    coverUrl?: string;
    volume?: number;
  }): PlaybackState {
    const settings = store.getSettings();
    const ev = (payload.event || '').toLowerCase().trim();

    if (ev === 'volume_changed' && typeof payload.volume === 'number' && Number.isFinite(payload.volume)) {
      // librespot reports 0..65535 or 0..100
      const normalized =
        payload.volume > 100
          ? Math.round((payload.volume / 65535) * 100)
          : Math.round(payload.volume);
      this.state.volume = Math.max(0, Math.min(settings.maxVolume, normalized));
      this.state.muted = this.state.volume === 0;
      this.emitState();
      return this.getState();
    }

    const takeoverEvents = new Set(['session_connected', 'playing', 'started', 'changed', 'track_changed']);
    if (takeoverEvents.has(ev)) {
      // Automatically stop/pause radio so ALSA hardware is released cleanly for Spotify Connect
      if (settings.autoTakeoverSpotify || this.state.source === 'radio') {
        this.stopMpvProcess();
        this.stopMetadataPoller();
      }

      const prevSpotify = this.state.spotify;
      const artist = payload.artist?.trim() || prevSpotify.artist || 'Spotify Connect';
      const title = payload.title?.trim() || prevSpotify.title || `Streaming to ${settings.spotifyDeviceName}`;
      const album = payload.album?.trim() || prevSpotify.album;
      const coverUrl =
        payload.coverUrl && payload.coverUrl.startsWith('https://')
          ? payload.coverUrl
          : prevSpotify.coverUrl;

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
      this.emitState();
      return this.getState();
    }

    if (ev === 'paused') {
      if (this.state.source === 'spotify') {
        this.state.status = 'paused';
        this.state.spotify = {
          ...this.state.spotify,
          connected: true,
          event: 'paused',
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
        this.state.spotify = {
          connected: false,
          deviceName: settings.spotifyDeviceName,
          event: ev,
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
    this.stopMpvProcess();
    this.stopMetadataPoller();
  }
}

export const audioController = new AudioController();
