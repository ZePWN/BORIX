import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_KIOSK_CONFIG,
  inferRolePreset,
  normalizeKioskConfig,
  normalizeUserPermissions,
  ROLE_PRESET_PERMISSIONS,
} from '../src/shared/types.ts';
import type {
  AudioSettings,
  KioskConfig,
  PinSessionPolicy,
  ScheduleConfig,
  ScheduleDefaultOnSource,
  ScheduleRule,
  SpotifyPlaylistPreset,
  SpotifyReshuffleQuota,
  Station,
  TrustedDeviceRecord,
  UserPermissions,
  UserPinRecord,
  UserRolePreset,
} from '../src/shared/types.ts';

export interface StoredUserPin extends UserPinRecord {
  pinHash: string;
}

function toPublicUserPin(u: StoredUserPin): UserPinRecord {
  const permissions = normalizeUserPermissions(u.permissions);
  const role = inferRolePreset(permissions);
  return {
    id: u.id,
    label: u.label,
    role,
    permissions,
    createdAt: u.createdAt,
    ...(u.updatedAt ? { updatedAt: u.updatedAt } : {}),
  };
}

export interface StoredAdminAccount {
  username: string;
  passwordHash: string;
  totpSecretEnc: string | null;
  pendingTotpSecretEnc: string | null;
  totpEnabled: boolean;
  lastUsedTotpStep: number | null;
  recoveryCodeHashes: string[];
  createdAt: string;
  updatedAt: string;
}

export interface StoredTrustedDevice extends Omit<TrustedDeviceRecord, 'isCurrent'> {
  tokenHash: string;
}

export interface StoredSpotifyAccount {
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  tokenExpiresAt: number;
  displayName?: string;
  product?: string;
  connectedAt: string;
  updatedAt: string;
}

export interface StoredSpotifyOAuthConfig {
  clientId: string;
  clientSecretEnc: string | null;
  redirectUrl: string;
  updatedAt: string;
}

export interface StoredListenerSession {
  id: string;
  tokenHash: string;
  role: 'user';
  userId?: string;
  userLabel: string;
  deviceId: string | null;
  createdAt: number;
  expiresAt: number | null;
}

interface PersistedConfig {
  version: number;
  adminPinHash: string | null;
  adminAccount: StoredAdminAccount | null;
  requirePinForListeners: boolean;
  requireDeviceAuth: boolean;
  pinSessionPolicy?: PinSessionPolicy;
  listenerSessions?: StoredListenerSession[];
  userPins: StoredUserPin[];
  trustedDevices: StoredTrustedDevice[];
  spotifyOAuthConfig?: StoredSpotifyOAuthConfig | null;
  spotifyAccount: StoredSpotifyAccount | null;
  spotifyPlaylists: SpotifyPlaylistPreset[];
  reshuffleQuota?: {
    used: number;
    windowStartedAt: number | null;
  };
  scheduleConfig?: ScheduleConfig;
  schedules?: ScheduleRule[];
  settings: AudioSettings;
  kioskConfig?: KioskConfig;
  stations: Station[];
}

export const DEFAULT_PIN_SESSION_POLICY: PinSessionPolicy = {
  mode: 'duration',
  durationMinutes: 12 * 60, // 12 hours default
};

export function normalizePinSessionPolicy(raw: unknown): PinSessionPolicy {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PIN_SESSION_POLICY };
  }
  const obj = raw as { mode?: unknown; durationMinutes?: unknown };
  const mode = obj.mode === 'never' ? 'never' : 'duration';
  const rawMinutes = Number(obj.durationMinutes);
  const durationMinutes =
    Number.isFinite(rawMinutes) && rawMinutes >= 1
      ? Math.max(1, Math.min(525600, Math.round(rawMinutes)))
      : DEFAULT_PIN_SESSION_POLICY.durationMinutes;
  return { mode, durationMinutes };
}

export function getServerSystemTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && typeof tz === 'string') return tz;
  } catch {
    // Fallback to UTC
  }
  return 'UTC';
}

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function createDefaultScheduleConfig(): ScheduleConfig {
  return {
    timezone: getServerSystemTimezone(),
    defaultOnSource: { type: 'none' },
    powerOffLocked: false,
    lockedRuleName: null,
    lockedAt: null,
  };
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
    spotifyCrossfadeSeconds: 0,
    spotifyReshuffleLimit: 5,
    spotifyReshuffleWindowMinutes: 30,
    liveSpectrumEnabled: false,
  };
}

class BorixStore {
  private config: PersistedConfig;
  private lastTouchDiskWrite = new Map<string, number>();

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
        const adminAccount =
          parsed.adminAccount &&
          typeof parsed.adminAccount.username === 'string' &&
          typeof parsed.adminAccount.passwordHash === 'string'
            ? {
                username: parsed.adminAccount.username,
                passwordHash: parsed.adminAccount.passwordHash,
                totpSecretEnc:
                  typeof parsed.adminAccount.totpSecretEnc === 'string'
                    ? parsed.adminAccount.totpSecretEnc
                    : null,
                pendingTotpSecretEnc:
                  typeof parsed.adminAccount.pendingTotpSecretEnc === 'string'
                    ? parsed.adminAccount.pendingTotpSecretEnc
                    : null,
                totpEnabled: Boolean(parsed.adminAccount.totpEnabled),
                lastUsedTotpStep:
                  typeof parsed.adminAccount.lastUsedTotpStep === 'number'
                    ? parsed.adminAccount.lastUsedTotpStep
                    : null,
                recoveryCodeHashes: Array.isArray(parsed.adminAccount.recoveryCodeHashes)
                  ? parsed.adminAccount.recoveryCodeHashes.filter(
                      (x): x is string => typeof x === 'string'
                    )
                  : [],
                createdAt:
                  typeof parsed.adminAccount.createdAt === 'string'
                    ? parsed.adminAccount.createdAt
                    : new Date().toISOString(),
                updatedAt:
                  typeof parsed.adminAccount.updatedAt === 'string'
                    ? parsed.adminAccount.updatedAt
                    : new Date().toISOString(),
              }
            : null;

        const spotifyAccount =
          parsed.spotifyAccount &&
          typeof parsed.spotifyAccount.accessTokenEnc === 'string' &&
          typeof parsed.spotifyAccount.tokenExpiresAt === 'number'
            ? {
                accessTokenEnc: parsed.spotifyAccount.accessTokenEnc,
                refreshTokenEnc:
                  typeof parsed.spotifyAccount.refreshTokenEnc === 'string'
                    ? parsed.spotifyAccount.refreshTokenEnc
                    : null,
                tokenExpiresAt: parsed.spotifyAccount.tokenExpiresAt,
                displayName:
                  typeof parsed.spotifyAccount.displayName === 'string'
                    ? parsed.spotifyAccount.displayName
                    : undefined,
                product:
                  typeof parsed.spotifyAccount.product === 'string'
                    ? parsed.spotifyAccount.product
                    : undefined,
                connectedAt:
                  typeof parsed.spotifyAccount.connectedAt === 'string'
                    ? parsed.spotifyAccount.connectedAt
                    : new Date().toISOString(),
                updatedAt:
                  typeof parsed.spotifyAccount.updatedAt === 'string'
                    ? parsed.spotifyAccount.updatedAt
                    : new Date().toISOString(),
              }
            : null;

        return {
          version: 2,
          adminPinHash: typeof parsed.adminPinHash === 'string' ? parsed.adminPinHash : null,
          adminAccount,
          requirePinForListeners: Boolean(parsed.requirePinForListeners),
          requireDeviceAuth: true,
          pinSessionPolicy: normalizePinSessionPolicy(parsed.pinSessionPolicy),
          listenerSessions: Array.isArray(parsed.listenerSessions)
            ? parsed.listenerSessions.filter(
                (s): s is StoredListenerSession =>
                  Boolean(s) &&
                  typeof s.id === 'string' &&
                  typeof s.tokenHash === 'string' &&
                  s.role === 'user' &&
                  typeof s.userLabel === 'string' &&
                  (s.expiresAt === null || (typeof s.expiresAt === 'number' && s.expiresAt > Date.now()))
              )
            : [],
          userPins: Array.isArray(parsed.userPins)
            ? parsed.userPins
                .filter(
                  (u): u is StoredUserPin =>
                    Boolean(u) &&
                    typeof u.id === 'string' &&
                    typeof u.label === 'string' &&
                    typeof u.pinHash === 'string'
                )
                .map((u) => {
                  const permissions = normalizeUserPermissions(u.permissions);
                  return {
                    ...u,
                    permissions,
                    role: inferRolePreset(permissions),
                  };
                })
            : [],
          trustedDevices: Array.isArray(parsed.trustedDevices)
            ? parsed.trustedDevices.filter(
                (d): d is StoredTrustedDevice =>
                  Boolean(d) &&
                  typeof d.id === 'string' &&
                  typeof d.label === 'string' &&
                  typeof d.tokenHash === 'string'
              )
            : [],
          spotifyOAuthConfig:
            parsed.spotifyOAuthConfig && typeof parsed.spotifyOAuthConfig === 'object'
              ? {
                  clientId:
                    typeof parsed.spotifyOAuthConfig.clientId === 'string'
                      ? parsed.spotifyOAuthConfig.clientId.trim()
                      : '',
                  clientSecretEnc:
                    typeof parsed.spotifyOAuthConfig.clientSecretEnc === 'string' &&
                    parsed.spotifyOAuthConfig.clientSecretEnc.length > 0
                      ? parsed.spotifyOAuthConfig.clientSecretEnc
                      : null,
                  redirectUrl:
                    typeof parsed.spotifyOAuthConfig.redirectUrl === 'string'
                      ? parsed.spotifyOAuthConfig.redirectUrl.trim()
                      : '',
                  updatedAt:
                    typeof parsed.spotifyOAuthConfig.updatedAt === 'string'
                      ? parsed.spotifyOAuthConfig.updatedAt
                      : new Date().toISOString(),
                }
              : null,
          spotifyAccount,
          spotifyPlaylists: Array.isArray(parsed.spotifyPlaylists)
            ? parsed.spotifyPlaylists
                .filter(
                  (p): p is SpotifyPlaylistPreset =>
                    Boolean(p) &&
                    typeof p.id === 'string' &&
                    typeof p.name === 'string' &&
                    typeof p.uri === 'string'
                )
                .map((p) => ({
                  ...p,
                  favorite: typeof p.favorite === 'boolean' ? p.favorite : true,
                  source:
                    p.source === 'spotify_library' || p.source === 'backoffice'
                      ? p.source
                      : 'backoffice',
                }))
            : [],
          reshuffleQuota:
            parsed.reshuffleQuota &&
            typeof parsed.reshuffleQuota.used === 'number' &&
            Number.isFinite(parsed.reshuffleQuota.used) &&
            parsed.reshuffleQuota.used > 0 &&
            typeof parsed.reshuffleQuota.windowStartedAt === 'number' &&
            Number.isFinite(parsed.reshuffleQuota.windowStartedAt)
              ? {
                  used: Math.max(0, Math.round(parsed.reshuffleQuota.used)),
                  windowStartedAt: parsed.reshuffleQuota.windowStartedAt,
                }
              : { used: 0, windowStartedAt: null },
          scheduleConfig: (() => {
            const def = createDefaultScheduleConfig();
            const raw = parsed.scheduleConfig;
            if (!raw || typeof raw !== 'object') return def;
            const tz =
              typeof raw.timezone === 'string' && isValidIanaTimezone(raw.timezone.trim())
                ? raw.timezone.trim()
                : def.timezone;
            const rawSrc = raw.defaultOnSource;
            const defaultOnSource: ScheduleDefaultOnSource =
              rawSrc && rawSrc.type === 'station' && typeof rawSrc.stationId === 'string'
                ? { type: 'station', stationId: rawSrc.stationId }
                : rawSrc && rawSrc.type === 'playlist' && typeof rawSrc.playlistUri === 'string'
                  ? {
                      type: 'playlist',
                      playlistUri: rawSrc.playlistUri,
                      playlistName:
                        typeof rawSrc.playlistName === 'string' ? rawSrc.playlistName : undefined,
                      playlistCoverUrl:
                        typeof rawSrc.playlistCoverUrl === 'string'
                          ? rawSrc.playlistCoverUrl
                          : undefined,
                      shuffle: Boolean(rawSrc.shuffle),
                    }
                  : { type: 'none' };
            return {
              timezone: tz,
              defaultOnSource,
              powerOffLocked: Boolean(raw.powerOffLocked),
              lockedRuleName:
                typeof raw.lockedRuleName === 'string' ? raw.lockedRuleName : null,
              lockedAt: typeof raw.lockedAt === 'string' ? raw.lockedAt : null,
            };
          })(),
          schedules: Array.isArray(parsed.schedules)
            ? parsed.schedules.filter(
                (r): r is ScheduleRule =>
                  Boolean(r) &&
                  typeof r.id === 'string' &&
                  typeof r.name === 'string' &&
                  typeof r.time === 'string' &&
                  /^\d{2}:\d{2}$/.test(r.time) &&
                  Array.isArray(r.days) &&
                  typeof r.action === 'string'
              )
            : [],
          settings: {
            ...defaults,
            ...(parsed.settings ?? {}),
            spotifyCrossfadeSeconds:
              typeof parsed.settings?.spotifyCrossfadeSeconds === 'number' &&
              Number.isFinite(parsed.settings.spotifyCrossfadeSeconds)
                ? Math.max(0, Math.min(12, Math.round(parsed.settings.spotifyCrossfadeSeconds)))
                : 0,
            spotifyReshuffleLimit:
              typeof parsed.settings?.spotifyReshuffleLimit === 'number' &&
              Number.isFinite(parsed.settings.spotifyReshuffleLimit)
                ? Math.max(1, Math.min(50, Math.round(parsed.settings.spotifyReshuffleLimit)))
                : 5,
            spotifyReshuffleWindowMinutes:
              typeof parsed.settings?.spotifyReshuffleWindowMinutes === 'number' &&
              Number.isFinite(parsed.settings.spotifyReshuffleWindowMinutes)
                ? Math.max(5, Math.min(180, Math.round(parsed.settings.spotifyReshuffleWindowMinutes)))
                : 30,
            liveSpectrumEnabled:
              typeof parsed.settings?.liveSpectrumEnabled === 'boolean'
                ? parsed.settings.liveSpectrumEnabled
                : false,
          },
          kioskConfig: normalizeKioskConfig(parsed.kioskConfig),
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
      version: 2,
      adminPinHash: null,
      adminAccount: null,
      requirePinForListeners: false,
      requireDeviceAuth: true,
      pinSessionPolicy: { ...DEFAULT_PIN_SESSION_POLICY },
      listenerSessions: [],
      userPins: [],
      trustedDevices: [],
      spotifyOAuthConfig: null,
      spotifyAccount: null,
      spotifyPlaylists: [],
      reshuffleQuota: { used: 0, windowStartedAt: null },
      scheduleConfig: createDefaultScheduleConfig(),
      schedules: [],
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
    fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, CONFIG_FILE);
  }

  // Admin PIN
  public getAdminPinHash(): string | null {
    return this.config.adminPinHash;
  }

  public setAdminPinHash(hash: string): void {
    this.config = { ...this.config, adminPinHash: hash };
    this.saveConfig(this.config);
  }

  // Admin Account & TOTP 2FA
  public getAdminAccount(): StoredAdminAccount | null {
    return this.config.adminAccount ? { ...this.config.adminAccount } : null;
  }

  public upsertAdminAccount(username: string, passwordHash: string): StoredAdminAccount {
    const now = new Date().toISOString();
    const existing = this.config.adminAccount;
    const nextAccount: StoredAdminAccount = existing
      ? {
          ...existing,
          username,
          passwordHash,
          updatedAt: now,
        }
      : {
          username,
          passwordHash,
          totpSecretEnc: null,
          pendingTotpSecretEnc: null,
          totpEnabled: false,
          lastUsedTotpStep: null,
          recoveryCodeHashes: [],
          createdAt: now,
          updatedAt: now,
        };
    this.config = { ...this.config, adminAccount: nextAccount };
    this.saveConfig(this.config);
    return { ...nextAccount };
  }

  public setPendingTotpSecret(secretEnc: string): void {
    if (!this.config.adminAccount) return;
    this.config = {
      ...this.config,
      adminAccount: {
        ...this.config.adminAccount,
        pendingTotpSecretEnc: secretEnc,
        updatedAt: new Date().toISOString(),
      },
    };
    this.saveConfig(this.config);
  }

  public activateTotp(
    secretEnc: string,
    recoveryCodeHashes: string[],
    lastUsedStep: number
  ): void {
    if (!this.config.adminAccount) return;
    this.config = {
      ...this.config,
      requireDeviceAuth: true,
      adminAccount: {
        ...this.config.adminAccount,
        totpSecretEnc: secretEnc,
        pendingTotpSecretEnc: null,
        totpEnabled: true,
        lastUsedTotpStep: lastUsedStep,
        recoveryCodeHashes,
        updatedAt: new Date().toISOString(),
      },
    };
    this.saveConfig(this.config);
  }

  public disableTotp(): void {
    if (!this.config.adminAccount) return;
    this.config = {
      ...this.config,
      requireDeviceAuth: true,
      adminAccount: {
        ...this.config.adminAccount,
        totpSecretEnc: null,
        pendingTotpSecretEnc: null,
        totpEnabled: false,
        lastUsedTotpStep: null,
        recoveryCodeHashes: [],
        updatedAt: new Date().toISOString(),
      },
    };
    this.saveConfig(this.config);
  }

  public setLastUsedTotpStep(step: number): void {
    if (!this.config.adminAccount) return;
    this.config = {
      ...this.config,
      adminAccount: {
        ...this.config.adminAccount,
        lastUsedTotpStep: step,
      },
    };
    this.saveConfig(this.config);
  }

  public setRecoveryCodeHashes(hashes: string[]): void {
    if (!this.config.adminAccount) return;
    this.config = {
      ...this.config,
      adminAccount: {
        ...this.config.adminAccount,
        recoveryCodeHashes: hashes,
        updatedAt: new Date().toISOString(),
      },
    };
    this.saveConfig(this.config);
  }

  // Access Policies
  public getRequirePinForListeners(): boolean {
    return this.config.requirePinForListeners;
  }

  public setRequirePinForListeners(required: boolean): boolean {
    this.config = { ...this.config, requirePinForListeners: required };
    this.saveConfig(this.config);
    return this.config.requirePinForListeners;
  }

  public getRequireDeviceAuth(): boolean {
    return true;
  }

  public setRequireDeviceAuth(_required: boolean): boolean {
    this.config = { ...this.config, requireDeviceAuth: true };
    this.saveConfig(this.config);
    return true;
  }

  // PIN Session Timeout Policy
  public getPinSessionPolicy(): PinSessionPolicy {
    return normalizePinSessionPolicy(this.config.pinSessionPolicy);
  }

  public setPinSessionPolicy(policy: PinSessionPolicy): PinSessionPolicy {
    const normalized = normalizePinSessionPolicy(policy);
    this.config = { ...this.config, pinSessionPolicy: normalized };
    this.saveConfig(this.config);
    return normalized;
  }

  // Persisted Listener Sessions (SHA-256 token hashes only)
  public getListenerSessions(): StoredListenerSession[] {
    const now = Date.now();
    return (this.config.listenerSessions ?? [])
      .filter((s) => s.expiresAt === null || s.expiresAt > now)
      .map((s) => ({ ...s }));
  }

  public saveListenerSession(session: StoredListenerSession): void {
    const now = Date.now();
    const active = (this.config.listenerSessions ?? []).filter(
      (s) => s.tokenHash !== session.tokenHash && (s.expiresAt === null || s.expiresAt > now)
    );
    // Cap persisted listener sessions at 64 to keep config compact on SD cards
    const next = [session, ...active].slice(0, 64);
    this.config = { ...this.config, listenerSessions: next };
    this.saveConfig(this.config);
  }

  public deleteListenerSessionByTokenHash(tokenHash: string): boolean {
    const existing = this.config.listenerSessions ?? [];
    const remaining = existing.filter((s) => s.tokenHash !== tokenHash);
    if (remaining.length === existing.length) return false;
    this.config = { ...this.config, listenerSessions: remaining };
    this.saveConfig(this.config);
    return true;
  }

  public deleteListenerSessionsForDevice(deviceId: string): boolean {
    const existing = this.config.listenerSessions ?? [];
    const remaining = existing.filter((s) => s.deviceId !== deviceId);
    if (remaining.length === existing.length) return false;
    this.config = { ...this.config, listenerSessions: remaining };
    this.saveConfig(this.config);
    return true;
  }

  public deleteListenerSessionsForUser(userId: string): boolean {
    const existing = this.config.listenerSessions ?? [];
    const remaining = existing.filter((s) => s.userId !== userId);
    if (remaining.length === existing.length) return false;
    this.config = { ...this.config, listenerSessions: remaining };
    this.saveConfig(this.config);
    return true;
  }

  public clampListenerSessionsToPolicy(policy: PinSessionPolicy): void {
    const existing = this.config.listenerSessions ?? [];
    if (existing.length === 0) return;
    if (policy.mode === 'never') {
      // Existing sessions keep their current expiry; new logins never expire
      return;
    }
    const maxExpiry = Date.now() + policy.durationMinutes * 60 * 1000;
    let changed = false;
    const next = existing.map((s) => {
      if (s.expiresAt === null || s.expiresAt > maxExpiry) {
        changed = true;
        return { ...s, expiresAt: maxExpiry };
      }
      return s;
    });
    if (changed) {
      this.config = { ...this.config, listenerSessions: next };
      this.saveConfig(this.config);
    }
  }

  // Trusted Devices (Stay trusted until explicitly revoked in Back-Office)
  public getTrustedDevices(currentDeviceId?: string | null): TrustedDeviceRecord[] {
    return this.config.trustedDevices.map(({ id, label, platform, authorizedAt, lastSeenAt }) => ({
      id,
      label,
      platform,
      authorizedAt,
      lastSeenAt,
      isCurrent: Boolean(currentDeviceId && id === currentDeviceId),
    }));
  }

  public getTrustedDeviceCount(): number {
    return this.config.trustedDevices.length;
  }

  public findTrustedDeviceByTokenHash(tokenHash: string): StoredTrustedDevice | null {
    const found = this.config.trustedDevices.find((d) => d.tokenHash === tokenHash);
    return found ? { ...found } : null;
  }

  public addTrustedDevice(
    id: string,
    label: string,
    platform: string,
    tokenHash: string
  ): TrustedDeviceRecord {
    const now = new Date().toISOString();
    const record: StoredTrustedDevice = {
      id,
      label,
      platform,
      tokenHash,
      authorizedAt: now,
      lastSeenAt: now,
    };
    this.config = {
      ...this.config,
      trustedDevices: [record, ...this.config.trustedDevices],
    };
    this.saveConfig(this.config);
    return {
      id: record.id,
      label: record.label,
      platform: record.platform,
      authorizedAt: record.authorizedAt,
      lastSeenAt: record.lastSeenAt,
      isCurrent: true,
    };
  }

  public touchTrustedDevice(id: string): void {
    const nowMs = Date.now();
    const lastWrite = this.lastTouchDiskWrite.get(id) ?? 0;
    // Throttle SD-card disk writes to at most once every 5 minutes per device
    if (nowMs - lastWrite < 5 * 60 * 1000) return;

    const idx = this.config.trustedDevices.findIndex((d) => d.id === id);
    if (idx === -1) return;

    const next = this.config.trustedDevices.slice();
    next[idx] = { ...next[idx], lastSeenAt: new Date(nowMs).toISOString() };
    this.config = { ...this.config, trustedDevices: next };
    this.lastTouchDiskWrite.set(id, nowMs);
    this.saveConfig(this.config);
  }

  public revokeTrustedDevice(id: string): boolean {
    const remaining = this.config.trustedDevices.filter((d) => d.id !== id);
    if (remaining.length === this.config.trustedDevices.length) return false;
    this.config = { ...this.config, trustedDevices: remaining };
    this.lastTouchDiskWrite.delete(id);
    this.saveConfig(this.config);
    return true;
  }

  // Listener User PINs
  public getUserPins(): UserPinRecord[] {
    return this.config.userPins.map(toPublicUserPin);
  }

  public getUserPinById(id: string): UserPinRecord | null {
    const match = this.config.userPins.find((u) => u.id === id);
    return match ? toPublicUserPin(match) : null;
  }

  public getUserPinsWithHashes(): StoredUserPin[] {
    return this.config.userPins.map((u) => {
      const permissions = normalizeUserPermissions(u.permissions);
      return {
        ...u,
        permissions,
        role: inferRolePreset(permissions),
      };
    });
  }

  public addUserPin(
    id: string,
    label: string,
    pinHash: string,
    role?: UserRolePreset,
    permissions?: UserPermissions
  ): UserPinRecord {
    const normalizedPerms = permissions
      ? normalizeUserPermissions(permissions)
      : role && role !== 'custom'
        ? { ...ROLE_PRESET_PERMISSIONS[role] }
        : { ...ROLE_PRESET_PERMISSIONS.listener };
    const resolvedRole = inferRolePreset(normalizedPerms);
    const now = new Date().toISOString();
    const entry: StoredUserPin = {
      id,
      label,
      pinHash,
      role: resolvedRole,
      permissions: normalizedPerms,
      createdAt: now,
      updatedAt: now,
    };
    this.config = {
      ...this.config,
      userPins: [...this.config.userPins, entry],
    };
    this.saveConfig(this.config);
    return toPublicUserPin(entry);
  }

  public updateUserPin(
    id: string,
    patch: {
      label?: string;
      role?: UserRolePreset;
      permissions?: UserPermissions;
      pinHash?: string;
    }
  ): UserPinRecord | null {
    const idx = this.config.userPins.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    const current = this.config.userPins[idx];
    const nextPermissions = patch.permissions
      ? normalizeUserPermissions(patch.permissions)
      : patch.role && patch.role !== 'custom'
        ? { ...ROLE_PRESET_PERMISSIONS[patch.role] }
        : normalizeUserPermissions(current.permissions);
    const nextRole = inferRolePreset(nextPermissions);
    const nextLabel = patch.label !== undefined ? patch.label : current.label;
    const updated: StoredUserPin = {
      ...current,
      label: nextLabel,
      role: nextRole,
      permissions: nextPermissions,
      pinHash: patch.pinHash !== undefined ? patch.pinHash : current.pinHash,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [...this.config.userPins];
    nextList[idx] = updated;

    // Keep persisted listener sessions in sync when a user is renamed
    const existingSessions = this.config.listenerSessions ?? [];
    const nextSessions =
      nextLabel !== current.label
        ? existingSessions.map((s) => (s.userId === id ? { ...s, userLabel: nextLabel } : s))
        : existingSessions;

    this.config = {
      ...this.config,
      userPins: nextList,
      listenerSessions: nextSessions,
    };
    this.saveConfig(this.config);
    return toPublicUserPin(updated);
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

  // Back-Office Spotify Developer App Credentials (overrides .env; Client Secret encrypted at rest)
  public getSpotifyOAuthConfig(): StoredSpotifyOAuthConfig | null {
    return this.config.spotifyOAuthConfig ? { ...this.config.spotifyOAuthConfig } : null;
  }

  public setSpotifyOAuthConfig(config: StoredSpotifyOAuthConfig | null): void {
    const normalized =
      config &&
      (config.clientId.trim().length > 0 ||
        Boolean(config.clientSecretEnc) ||
        config.redirectUrl.trim().length > 0)
        ? {
            clientId: config.clientId.trim(),
            clientSecretEnc: config.clientSecretEnc || null,
            redirectUrl: config.redirectUrl.trim(),
            updatedAt: config.updatedAt || new Date().toISOString(),
          }
        : null;
    this.config = {
      ...this.config,
      spotifyOAuthConfig: normalized,
    };
    this.saveConfig(this.config);
  }

  public clearSpotifyOAuthConfig(): void {
    if (!this.config.spotifyOAuthConfig) return;
    this.config = {
      ...this.config,
      spotifyOAuthConfig: null,
    };
    this.saveConfig(this.config);
  }

  // Persistent Encrypted Spotify OAuth Account (shared across all signed-in devices)
  public getSpotifyAccount(): StoredSpotifyAccount | null {
    return this.config.spotifyAccount ? { ...this.config.spotifyAccount } : null;
  }

  public setSpotifyAccount(account: StoredSpotifyAccount): void {
    this.config = {
      ...this.config,
      spotifyAccount: { ...account },
    };
    this.saveConfig(this.config);
  }

  public clearSpotifyAccount(): void {
    if (!this.config.spotifyAccount) return;
    this.config = {
      ...this.config,
      spotifyAccount: null,
    };
    this.saveConfig(this.config);
  }

  // Spotify Playlist Presets
  public getSpotifyPlaylists(): SpotifyPlaylistPreset[] {
    return this.config.spotifyPlaylists.map((p) => ({ ...p }));
  }

  public addSpotifyPlaylist(
    preset: Omit<SpotifyPlaylistPreset, 'createdAt'>
  ): SpotifyPlaylistPreset {
    const created: SpotifyPlaylistPreset = {
      ...preset,
      favorite: typeof preset.favorite === 'boolean' ? preset.favorite : true,
      source: preset.source || 'backoffice',
      createdAt: new Date().toISOString(),
    };
    this.config = {
      ...this.config,
      spotifyPlaylists: [...this.config.spotifyPlaylists, created],
    };
    this.saveConfig(this.config);
    return { ...created };
  }

  public updateSpotifyPlaylist(
    id: string,
    patch: Partial<Omit<SpotifyPlaylistPreset, 'id' | 'createdAt'>>
  ): SpotifyPlaylistPreset | null {
    const idx = this.config.spotifyPlaylists.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const updated: SpotifyPlaylistPreset = {
      ...this.config.spotifyPlaylists[idx],
      ...patch,
      id,
    };
    const next = this.config.spotifyPlaylists.slice();
    next[idx] = updated;
    this.config = { ...this.config, spotifyPlaylists: next };
    this.saveConfig(this.config);
    return { ...updated };
  }

  public toggleSpotifyPlaylistFavoriteByUri(payload: {
    id: string;
    uri: string;
    name: string;
    description: string;
    coverUrl?: string;
    source?: 'backoffice' | 'spotify_library';
  }): { favorited: boolean; spotifyPlaylists: SpotifyPlaylistPreset[] } {
    const existingIdx = this.config.spotifyPlaylists.findIndex((p) => p.uri === payload.uri);
    if (existingIdx !== -1) {
      const existing = this.config.spotifyPlaylists[existingIdx];
      const nextFav = !existing.favorite;
      // If it was added only from the user's Spotify library and is now unstarred, remove it cleanly
      if (!nextFav && existing.source === 'spotify_library') {
        const remaining = this.config.spotifyPlaylists.filter((_, idx) => idx !== existingIdx);
        this.config = { ...this.config, spotifyPlaylists: remaining };
        this.saveConfig(this.config);
        return { favorited: false, spotifyPlaylists: this.getSpotifyPlaylists() };
      }

      const next = this.config.spotifyPlaylists.slice();
      next[existingIdx] = {
        ...existing,
        favorite: nextFav,
        coverUrl: existing.coverUrl || payload.coverUrl,
      };
      this.config = { ...this.config, spotifyPlaylists: next };
      this.saveConfig(this.config);
      return { favorited: nextFav, spotifyPlaylists: this.getSpotifyPlaylists() };
    }

    const created: SpotifyPlaylistPreset = {
      id: payload.id,
      name: payload.name,
      uri: payload.uri,
      description: payload.description,
      coverUrl: payload.coverUrl,
      favorite: true,
      source: payload.source || 'spotify_library',
      createdAt: new Date().toISOString(),
    };
    this.config = {
      ...this.config,
      spotifyPlaylists: [...this.config.spotifyPlaylists, created],
    };
    this.saveConfig(this.config);
    return { favorited: true, spotifyPlaylists: this.getSpotifyPlaylists() };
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

  // Audio Settings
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

  // Kiosk Display Configuration
  public getKioskConfig(): KioskConfig {
    return normalizeKioskConfig(this.config.kioskConfig ?? DEFAULT_KIOSK_CONFIG);
  }

  public updateKioskConfig(partial: Partial<KioskConfig>): KioskConfig {
    const merged = normalizeKioskConfig({
      ...this.getKioskConfig(),
      ...partial,
    });
    this.config = { ...this.config, kioskConfig: merged };
    this.saveConfig(this.config);
    return merged;
  }

  public getReshuffleQuotaSnapshot(now = Date.now()): SpotifyReshuffleQuota {
    const limit = Math.max(1, Math.min(50, Math.round(this.config.settings.spotifyReshuffleLimit ?? 5)));
    const windowMinutes = Math.max(
      5,
      Math.min(180, Math.round(this.config.settings.spotifyReshuffleWindowMinutes ?? 30))
    );
    const windowMs = windowMinutes * 60_000;
    const raw = this.config.reshuffleQuota ?? { used: 0, windowStartedAt: null };

    let used = raw.used > 0 ? raw.used : 0;
    let windowStartedAt = raw.windowStartedAt;

    if (windowStartedAt !== null && now >= windowStartedAt + windowMs) {
      used = 0;
      windowStartedAt = null;
      this.config = {
        ...this.config,
        reshuffleQuota: { used: 0, windowStartedAt: null },
      };
      this.saveConfig(this.config);
    }

    const resetsAt = windowStartedAt !== null ? windowStartedAt + windowMs : null;
    const remaining = Math.max(0, limit - used);
    return {
      limit,
      windowMinutes,
      used,
      remaining,
      windowStartedAt,
      resetsAt,
      serverNow: now,
    };
  }

  public consumeReshuffleQuota(now = Date.now()): {
    allowed: boolean;
    quota: SpotifyReshuffleQuota;
  } {
    const snapshot = this.getReshuffleQuotaSnapshot(now);
    if (snapshot.remaining <= 0) {
      return { allowed: false, quota: snapshot };
    }

    const nextUsed = snapshot.used + 1;
    const nextStartedAt = snapshot.windowStartedAt ?? now;
    const windowMs = snapshot.windowMinutes * 60_000;

    this.config = {
      ...this.config,
      reshuffleQuota: {
        used: nextUsed,
        windowStartedAt: nextStartedAt,
      },
    };
    this.saveConfig(this.config);

    return {
      allowed: true,
      quota: {
        limit: snapshot.limit,
        windowMinutes: snapshot.windowMinutes,
        used: nextUsed,
        remaining: Math.max(0, snapshot.limit - nextUsed),
        windowStartedAt: nextStartedAt,
        resetsAt: nextStartedAt + windowMs,
        serverNow: now,
      },
    };
  }

  // Schedules & Power-Off Lock
  public getScheduleConfig(): ScheduleConfig {
    const cfg = this.config.scheduleConfig ?? createDefaultScheduleConfig();
    return {
      ...cfg,
      defaultOnSource: { ...cfg.defaultOnSource },
    };
  }

  public updateScheduleConfig(
    partial: Partial<Pick<ScheduleConfig, 'timezone' | 'defaultOnSource'>>
  ): ScheduleConfig {
    const current = this.getScheduleConfig();
    const next: ScheduleConfig = {
      ...current,
      ...(partial.timezone !== undefined && isValidIanaTimezone(partial.timezone)
        ? { timezone: partial.timezone }
        : {}),
      ...(partial.defaultOnSource !== undefined
        ? { defaultOnSource: { ...partial.defaultOnSource } }
        : {}),
    };
    this.config = { ...this.config, scheduleConfig: next };
    this.saveConfig(this.config);
    return this.getScheduleConfig();
  }

  public setSchedulePowerLock(locked: boolean, ruleName: string | null = null): ScheduleConfig {
    const current = this.getScheduleConfig();
    const next: ScheduleConfig = {
      ...current,
      powerOffLocked: locked,
      lockedRuleName: locked ? ruleName || 'Scheduled Turn Off' : null,
      lockedAt: locked ? new Date().toISOString() : null,
    };
    this.config = { ...this.config, scheduleConfig: next };
    this.saveConfig(this.config);
    return this.getScheduleConfig();
  }

  public getScheduleRules(): ScheduleRule[] {
    const list = this.config.schedules ?? [];
    return list
      .slice()
      .sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name))
      .map((r) => ({ ...r, days: r.days.slice() }));
  }

  public getScheduleRuleById(id: string): ScheduleRule | undefined {
    const found = (this.config.schedules ?? []).find((r) => r.id === id);
    return found ? { ...found, days: found.days.slice() } : undefined;
  }

  public addScheduleRule(
    rule: Omit<ScheduleRule, 'createdAt' | 'updatedAt' | 'lastTriggeredKey'>
  ): ScheduleRule {
    const now = new Date().toISOString();
    const created: ScheduleRule = {
      ...rule,
      days: rule.days.slice().sort((a, b) => a - b),
      lastTriggeredKey: null,
      createdAt: now,
      updatedAt: now,
    };
    const nextList = [...(this.config.schedules ?? []), created];
    this.config = { ...this.config, schedules: nextList };
    this.saveConfig(this.config);
    return { ...created, days: created.days.slice() };
  }

  public updateScheduleRule(
    id: string,
    patch: Partial<Omit<ScheduleRule, 'id' | 'createdAt'>>
  ): ScheduleRule | null {
    const list = this.config.schedules ?? [];
    const idx = list.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated: ScheduleRule = {
      ...list[idx],
      ...patch,
      id,
      days: (patch.days ?? list[idx].days).slice().sort((a, b) => a - b),
      updatedAt: new Date().toISOString(),
    };
    const nextList = list.slice();
    nextList[idx] = updated;
    this.config = { ...this.config, schedules: nextList };
    this.saveConfig(this.config);
    return { ...updated, days: updated.days.slice() };
  }

  public deleteScheduleRule(id: string): boolean {
    const list = this.config.schedules ?? [];
    const remaining = list.filter((r) => r.id !== id);
    if (remaining.length === list.length) return false;
    this.config = { ...this.config, schedules: remaining };
    this.saveConfig(this.config);
    return true;
  }

  public markScheduleRuleTriggered(id: string, key: string): void {
    const list = this.config.schedules ?? [];
    const idx = list.findIndex((r) => r.id === id);
    if (idx === -1) return;
    if (list[idx].lastTriggeredKey === key) return;
    const nextList = list.slice();
    nextList[idx] = { ...list[idx], lastTriggeredKey: key };
    this.config = { ...this.config, schedules: nextList };
    this.saveConfig(this.config);
  }

  public syncSoloistCrossfadePrefs(seconds: number): void {
    const clamped = Math.max(0, Math.min(12, Math.round(Number.isFinite(seconds) ? seconds : 0)));
    const soloistDir = path.resolve(DATA_DIR, 'soloist');
    if (!soloistDir.startsWith(DATA_DIR + path.sep)) {
      return;
    }

    const upsertPrefsFile = (filePath: string, enabled: boolean, durationMs: number): void => {
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(soloistDir + path.sep)) {
        return;
      }
      let existingLines: string[] = [];
      if (fs.existsSync(resolved)) {
        const raw = fs.readFileSync(resolved, 'utf8');
        existingLines = raw
          .split(/\r?\n/)
          .filter(
            (line) =>
              line.trim().length > 0 &&
              !line.startsWith('audio.crossfade_v2=') &&
              !line.startsWith('audio.crossfade.time_v2=')
          );
      }
      existingLines.push(`audio.crossfade_v2=${enabled ? 'true' : 'false'}`);
      existingLines.push(`audio.crossfade.time_v2=${durationMs}`);
      const tmpPath = `${resolved}.borix.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, `${existingLines.join('\n')}\n`, 'utf8');
      fs.renameSync(tmpPath, resolved);
    };

    try {
      if (!fs.existsSync(soloistDir)) {
        fs.mkdirSync(soloistDir, { recursive: true });
      }
      const markerPath = path.resolve(soloistDir, '.borix-crossfade');
      const markerTmp = `${markerPath}.${process.pid}.tmp`;
      fs.writeFileSync(markerTmp, `${clamped}\n`, 'utf8');
      fs.renameSync(markerTmp, markerPath);

      const enabled = clamped > 0;
      const durationMs = enabled ? clamped * 1000 : 0;
      upsertPrefsFile(path.join(soloistDir, 'prefs'), enabled, durationMs);

      const usersDir = path.join(soloistDir, 'Users');
      if (fs.existsSync(usersDir)) {
        for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            upsertPrefsFile(path.join(usersDir, entry.name, 'prefs'), enabled, durationMs);
          }
        }
      }
    } catch (err) {
      console.warn('[BORIX] Could not sync Spotify Soloist crossfade prefs:', err);
    }
  }

  // Radio Stations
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
