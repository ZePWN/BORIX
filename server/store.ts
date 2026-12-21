import fs from 'node:fs';
import path from 'node:path';
import type {
  AudioSettings,
  SpotifyPlaylistPreset,
  Station,
  UserPinRecord,
} from '../src/shared/types.ts';

export interface StoredUserPin extends UserPinRecord {
  pinHash: string;
}

interface PersistedConfig {
  version: number;
  adminPinHash: string | null;
  requirePinForListeners: boolean;
  userPins: StoredUserPin[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  settings: AudioSettings;
  stations: Station[];
}

const DATA_DIR = path.resolve(
  process.env.BORIX_DATA_DIR?.trim() || path.join(process.cwd(), 'data')
);
const CONFIG_FILE = path.resolve(DATA_DIR, 'borix-config.json');

if (!CONFIG_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Resolved config path escaped data directory.');
}

export function createDefaultStations(): Station[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'rp-main',
      name: 'Radio Paradise — Main Mix',
      frequency: '89.1',
      streamUrl: 'https://stream.radioparadise.com/aac-320',
      flacStreamUrl: 'https://stream.radioparadise.com/flac',
      genre: 'Eclectic / Rock / World',
      description:
        'Listener-supported eclectic blend of modern and classic rock, world music, electronica, and thoughtful deep cuts.',
      homepageUrl: 'https://radioparadise.com/',
      rpChannel: 0,
      favorite: true,
      sortOrder: 0,
      createdAt: now,
    },
    {
      id: 'rp-mellow',
      name: 'Radio Paradise — Mellow Mix',
      frequency: '92.5',
      streamUrl: 'https://stream.radioparadise.com/mellow-320',
      flacStreamUrl: 'https://stream.radioparadise.com/mellow-flac',
      genre: 'Mellow / Acoustic / Ambient',
      description:
        'Warm, laid-back acoustic, folk, jazz, and ambient selections curated for calm evening listening.',
      homepageUrl: 'https://radioparadise.com/',
      rpChannel: 1,
      favorite: true,
      sortOrder: 1,
      createdAt: now,
    },
    {
      id: 'rp-rock',
      name: 'Radio Paradise — Rock Mix',
      frequency: '96.3',
      streamUrl: 'https://stream.radioparadise.com/rock-320',
      flacStreamUrl: 'https://stream.radioparadise.com/rock-flac',
      genre: 'Classic & Modern Rock',
      description:
        'Heavier guitar-driven tracks spanning indie, classic rock, alternative, blues, and garage anthems.',
      homepageUrl: 'https://radioparadise.com/',
      rpChannel: 2,
      favorite: false,
      sortOrder: 2,
      createdAt: now,
    },
    {
      id: 'rp-global',
      name: 'Radio Paradise — Global Mix',
      frequency: '101.7',
      streamUrl: 'https://stream.radioparadise.com/eclectic-320',
      flacStreamUrl: 'https://stream.radioparadise.com/eclectic-flac',
      genre: 'Global / World / Roots',
      description:
        'A borderless journey through international grooves, Afrobeat, Latin rhythms, reggae, and global folk.',
      homepageUrl: 'https://radioparadise.com/',
      rpChannel: 3,
      favorite: false,
      sortOrder: 3,
      createdAt: now,
    },
  ];
}

export function createDefaultSettings(): AudioSettings {
  const envDevice = process.env.BORIX_AUDIO_DEVICE?.trim() || '';
  const envName = process.env.BORIX_DEVICE_NAME?.trim() || 'BORIX';
  let outputMode: AudioSettings['outputMode'] = 'headphone_jack';
  let customAlsaDevice = '';

  if (envDevice && envDevice !== 'default') {
    if (envDevice.toLowerCase().includes('headphone')) {
      outputMode = 'headphone_jack';
    } else if (envDevice.toLowerCase().includes('usb') || envDevice.toLowerCase().includes('dac')) {
      outputMode = 'usb_dac';
    } else {
      outputMode = 'custom';
      customAlsaDevice = envDevice;
    }
  }

  return {
    outputMode,
    customAlsaDevice,
    spotifyDeviceName: envName,
    defaultVolume: 65,
    maxVolume: 95,
    preferredQuality: 'aac',
    autoTakeoverSpotify: true,
  };
}

class BorixStore {
  private config: PersistedConfig;

  constructor() {
    this.config = this.loadOrInitialize();
  }

  private ensureDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private loadOrInitialize(): PersistedConfig {
    this.ensureDir();
    if (fs.existsSync(CONFIG_FILE)) {
      try {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedConfig>;
        const defaults = createDefaultSettings();
        return {
          version: 1,
          adminPinHash: typeof parsed.adminPinHash === 'string' ? parsed.adminPinHash : null,
          requirePinForListeners: Boolean(parsed.requirePinForListeners),
          userPins: Array.isArray(parsed.userPins)
            ? parsed.userPins.filter(
                (u): u is StoredUserPin =>
                  Boolean(u) &&
                  typeof u.id === 'string' &&
                  typeof u.label === 'string' &&
                  typeof u.pinHash === 'string'
              )
            : [],
          spotifyPlaylists: Array.isArray(parsed.spotifyPlaylists)
            ? parsed.spotifyPlaylists.filter(
                (p): p is SpotifyPlaylistPreset =>
                  Boolean(p) &&
                  typeof p.id === 'string' &&
                  typeof p.name === 'string' &&
                  typeof p.uri === 'string'
              )
            : [],
          settings: {
            ...defaults,
            ...(parsed.settings ?? {}),
          },
          stations:
            Array.isArray(parsed.stations) && parsed.stations.length > 0
              ? parsed.stations
                  .slice()
                  .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
              : createDefaultStations(),
        };
      } catch (err) {
        console.warn('[BORIX] Could not read existing config file, initializing defaults:', err);
      }
    }

    const initial: PersistedConfig = {
      version: 1,
      adminPinHash: null,
      requirePinForListeners: false,
      userPins: [],
      spotifyPlaylists: [],
      settings: createDefaultSettings(),
      stations: createDefaultStations(),
    };
    this.saveConfig(initial);
    return initial;
  }

  private saveConfig(next: PersistedConfig): void {
    this.ensureDir();
    const tmpFile = path.resolve(DATA_DIR, `borix-config.${process.pid}.tmp`);
    if (!tmpFile.startsWith(DATA_DIR + path.sep)) {
      throw new Error('Temporary config path escaped data directory.');
    }
    fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmpFile, CONFIG_FILE);
  }

  public getAdminPinHash(): string | null {
    return this.config.adminPinHash;
  }

  public setAdminPinHash(hash: string): void {
    this.config = { ...this.config, adminPinHash: hash };
    this.saveConfig(this.config);
  }

  public getRequirePinForListeners(): boolean {
    return this.config.requirePinForListeners;
  }

  public setRequirePinForListeners(required: boolean): boolean {
    this.config = { ...this.config, requirePinForListeners: required };
    this.saveConfig(this.config);
    return this.config.requirePinForListeners;
  }

  public getUserPins(): UserPinRecord[] {
    return this.config.userPins.map(({ id, label, createdAt }) => ({
      id,
      label,
      createdAt,
    }));
  }

  public getUserPinsWithHashes(): StoredUserPin[] {
    return this.config.userPins.map((u) => ({ ...u }));
  }

  public addUserPin(id: string, label: string, pinHash: string): UserPinRecord {
    const entry: StoredUserPin = {
      id,
      label,
      pinHash,
      createdAt: new Date().toISOString(),
    };
    this.config = {
      ...this.config,
      userPins: [...this.config.userPins, entry],
    };
    this.saveConfig(this.config);
    return { id: entry.id, label: entry.label, createdAt: entry.createdAt };
  }

  public deleteUserPin(id: string): boolean {
    const remaining = this.config.userPins.filter((u) => u.id !== id);
    if (remaining.length === this.config.userPins.length) return false;
    this.config = {
      ...this.config,
      userPins: remaining,
    };
    this.saveConfig(this.config);
    return true;
  }

  public getSpotifyPlaylists(): SpotifyPlaylistPreset[] {
    return this.config.spotifyPlaylists.map((p) => ({ ...p }));
  }

  public addSpotifyPlaylist(
    preset: Omit<SpotifyPlaylistPreset, 'createdAt'>
  ): SpotifyPlaylistPreset {
    const created: SpotifyPlaylistPreset = {
      ...preset,
      createdAt: new Date().toISOString(),
    };
    this.config = {
      ...this.config,
      spotifyPlaylists: [...this.config.spotifyPlaylists, created],
    };
    this.saveConfig(this.config);
    return { ...created };
  }

  public deleteSpotifyPlaylist(id: string): boolean {
    const remaining = this.config.spotifyPlaylists.filter((p) => p.id !== id);
    if (remaining.length === this.config.spotifyPlaylists.length) return false;
    this.config = {
      ...this.config,
      spotifyPlaylists: remaining,
    };
    this.saveConfig(this.config);
    return true;
  }

  public getSettings(): AudioSettings {
    return { ...this.config.settings };
  }

  public updateSettings(partial: Partial<AudioSettings>): AudioSettings {
    const merged: AudioSettings = {
      ...this.config.settings,
      ...partial,
    };
    this.config = { ...this.config, settings: merged };
    this.saveConfig(this.config);
    return { ...merged };
  }

  public getStations(): Station[] {
    return this.config.stations
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((s) => ({ ...s }));
  }

  public getStationById(id: string): Station | undefined {
    const found = this.config.stations.find((s) => s.id === id);
    return found ? { ...found } : undefined;
  }

  public addStation(station: Omit<Station, 'sortOrder' | 'createdAt'>): Station {
    const nextOrder =
      this.config.stations.length > 0
        ? Math.max(...this.config.stations.map((s) => s.sortOrder)) + 1
        : 0;
    const created: Station = {
      ...station,
      sortOrder: nextOrder,
      createdAt: new Date().toISOString(),
    };
    this.config = {
      ...this.config,
      stations: [...this.config.stations, created],
    };
    this.saveConfig(this.config);
    return { ...created };
  }

  public updateStation(id: string, patch: Partial<Omit<Station, 'id' | 'createdAt'>>): Station | null {
    const idx = this.config.stations.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const updated: Station = {
      ...this.config.stations[idx],
      ...patch,
      id,
    };
    const nextStations = this.config.stations.slice();
    nextStations[idx] = updated;
    this.config = { ...this.config, stations: nextStations };
    this.saveConfig(this.config);
    return { ...updated };
  }

  public deleteStation(id: string): boolean {
    const before = this.config.stations.length;
    const remaining = this.config.stations
      .filter((s) => s.id !== id)
      .map((s, index) => ({ ...s, sortOrder: index }));
    if (remaining.length === before) return false;
    this.config = { ...this.config, stations: remaining };
    this.saveConfig(this.config);
    return true;
  }

  public reorderStations(orderedIds: string[]): Station[] {
    const byId = new Map(this.config.stations.map((s) => [s.id, s]));
    const reordered: Station[] = [];
    for (const id of orderedIds) {
      const item = byId.get(id);
      if (item) {
        reordered.push({ ...item, sortOrder: reordered.length });
        byId.delete(id);
      }
    }
    for (const leftover of byId.values()) {
      reordered.push({ ...leftover, sortOrder: reordered.length });
    }
    this.config = { ...this.config, stations: reordered };
    this.saveConfig(this.config);
    return this.getStations();
  }

  public resetDefaultStations(): Station[] {
    const defaults = createDefaultStations();
    this.config = { ...this.config, stations: defaults };
    this.saveConfig(this.config);
    return this.getStations();
  }
}

export const store = new BorixStore();
