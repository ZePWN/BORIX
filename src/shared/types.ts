export type StreamQuality = 'aac' | 'flac';

export type OutputMode = 'headphone_jack' | 'usb_dac' | 'custom';

export type PlaybackSource = 'idle' | 'radio' | 'spotify';

export type PlaybackStatus = 'stopped' | 'buffering' | 'playing' | 'paused';

export type AudioDriverMode = 'alsa' | 'browser';

export interface Station {
  id: string;
  name: string;
  frequency: string;
  streamUrl: string;
  flacStreamUrl?: string;
  genre: string;
  description: string;
  homepageUrl?: string;
  thumbnailUrl?: string;
  rpChannel?: number | null;
  favorite: boolean;
  sortOrder: number;
  createdAt: string;
}

export interface AudioSettings {
  outputMode: OutputMode;
  customAlsaDevice: string;
  spotifyDeviceName: string;
  defaultVolume: number;
  maxVolume: number;
  preferredQuality: StreamQuality;
  autoTakeoverSpotify: boolean;
  spotifyCrossfadeSeconds: number;
  spotifyReshuffleLimit: number;
  spotifyReshuffleWindowMinutes: number;
  liveSpectrumEnabled: boolean;
}

export interface TrackMetadata {
  artist: string;
  title: string;
  album?: string;
  year?: string;
  coverUrl?: string;
  bitrateLabel?: string;
  updatedAt: string;
}

export interface QueueTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  uri?: string;
  playedAt?: string;
}

export interface SpotifySessionInfo {
  connected: boolean;
  deviceName: string;
  event: string;
  artist?: string;
  title?: string;
  album?: string;
  coverUrl?: string;
  shuffle?: boolean;
  contextUri?: string;
  contextName?: string;
  lastEventAt?: string;
}

export interface TrackProgress {
  positionMs: number;
  durationMs: number;
  syncedAt: number;
}

export interface PlaybackState {
  source: PlaybackSource;
  status: PlaybackStatus;
  stationId: string | null;
  streamUrl: string | null;
  quality: StreamQuality;
  volume: number;
  muted: boolean;
  driverMode: AudioDriverMode;
  activeAlsaDevice: string;
  track: TrackMetadata | null;
  trackProgress: TrackProgress | null;
  spotify: SpotifySessionInfo;
  queue: QueueTrack[];
  history: QueueTrack[];
  queueSourceNote?: string | null;
  channelArt?: Record<number, string>;
  lastError: string | null;
  updatedAt: string;
}

export interface AlsaDevice {
  id: string;
  label: string;
  type: OutputMode;
  cardNumber?: number;
  detected: boolean;
  description: string;
}

export type AuthRole = 'admin' | 'user' | 'pending_2fa' | null;

export type UserRolePreset = 'listener' | 'guest' | 'household' | 'custom';

export interface UserPermissions {
  playback: boolean;
  spotify: boolean;
  volume: boolean;
  schedules: boolean;
}

export const ROLE_PRESET_PERMISSIONS: Record<Exclude<UserRolePreset, 'custom'>, UserPermissions> = {
  listener: { playback: true, spotify: true, volume: true, schedules: false },
  guest: { playback: true, spotify: false, volume: true, schedules: false },
  household: { playback: true, spotify: true, volume: true, schedules: true },
};

export const FULL_ADMIN_PERMISSIONS: UserPermissions = {
  playback: true,
  spotify: true,
  volume: true,
  schedules: true,
};

export const NO_PERMISSIONS: UserPermissions = {
  playback: false,
  spotify: false,
  volume: false,
  schedules: false,
};

export function inferRolePreset(perms: UserPermissions): UserRolePreset {
  for (const [preset, target] of Object.entries(ROLE_PRESET_PERMISSIONS) as Array<
    [Exclude<UserRolePreset, 'custom'>, UserPermissions]
  >) {
    if (
      perms.playback === target.playback &&
      perms.spotify === target.spotify &&
      perms.volume === target.volume &&
      perms.schedules === target.schedules
    ) {
      return preset;
    }
  }
  return 'custom';
}

export function normalizeUserPermissions(raw: unknown): UserPermissions {
  if (!raw || typeof raw !== 'object') {
    return { ...ROLE_PRESET_PERMISSIONS.listener };
  }
  const obj = raw as Partial<Record<keyof UserPermissions, unknown>>;
  return {
    playback: typeof obj.playback === 'boolean' ? obj.playback : true,
    spotify: typeof obj.spotify === 'boolean' ? obj.spotify : true,
    volume: typeof obj.volume === 'boolean' ? obj.volume : true,
    schedules: typeof obj.schedules === 'boolean' ? obj.schedules : false,
  };
}

export type PinSessionMode = 'duration' | 'never';

export interface PinSessionPolicy {
  mode: PinSessionMode;
  durationMinutes: number; // 1 to 525600 (1 minute to 1 year)
}

export interface UserPinRecord {
  id: string;
  label: string;
  role: UserRolePreset;
  permissions: UserPermissions;
  createdAt: string;
  updatedAt?: string;
}

export interface TrustedDeviceRecord {
  id: string;
  label: string;
  platform: string;
  authorizedAt: string;
  lastSeenAt: string;
  isCurrent?: boolean;
}

export interface AdminAuthStatus {
  needsSetup: boolean;
  requiresAdminSetup: boolean;
  requiresTotpSetup: boolean;
  requiresLegacyPinClaim: boolean;
  pending2faSetup: boolean;
  envManaged: boolean;
  authenticated: boolean;
  role: AuthRole;
  userId: string | null;
  userLabel: string | null;
  userRole: UserRolePreset | null;
  permissions: UserPermissions;
  requirePinForListeners: boolean;
  hasUserPins: boolean;
  hasAdminAccount: boolean;
  adminUsername: string | null;
  totpEnabled: boolean;
  requireDeviceAuth: boolean;
  deviceTrusted: boolean;
  deviceLabel: string | null;
  deviceId: string | null;
  trustedDeviceCount: number;
  recoveryCodesRemaining: number;
  pinSessionPolicy: PinSessionPolicy;
  sessionExpiresAt: number | null;
}

export interface SpotifyPlaylistPreset {
  id: string;
  name: string;
  uri: string;
  description: string;
  coverUrl?: string;
  favorite: boolean;
  source?: 'backoffice' | 'spotify_library';
  createdAt: string;
}

export interface SpotifyWebPlaylist {
  id: string;
  name: string;
  uri: string;
  description: string;
  ownerName: string;
  trackCount: number;
  coverUrl?: string;
}

export interface SoloistStatus {
  enabled: boolean;
  connected: boolean;
  authenticated: boolean;
  isActive?: boolean;
  wsUrl: string;
  lastEvent?: string;
  activeContextUri?: string;
  error?: string | null;
}

export interface SpotifyOAuthStatus {
  configured: boolean;
  connected: boolean;
  displayName?: string;
  product?: string;
}

export type SpotifyCredentialSource = 'backoffice' | 'env' | 'none';
export type SpotifyRedirectSource = 'backoffice' | 'env' | 'default';

export interface SpotifyOAuthConfigPublic {
  clientId: string;
  backofficeClientId: string;
  clientIdSource: SpotifyCredentialSource;
  hasClientSecret: boolean;
  hasBackofficeClientSecret: boolean;
  clientSecretSource: SpotifyCredentialSource;
  redirectUrl: string;
  effectiveRedirectUri: string;
  fallbackRedirectUri: string;
  redirectUrlSource: SpotifyRedirectSource;
  configured: boolean;
  hasBackofficeOverrides: boolean;
  updatedAt?: string;
}

export interface SpotifyOAuthConfigUpdateInput {
  clientId?: string;
  clientSecret?: string;
  redirectUrl?: string;
  clearClientSecret?: boolean;
}

export interface SpotifyReshuffleQuota {
  limit: number;
  windowMinutes: number;
  used: number;
  remaining: number;
  windowStartedAt: number | null;
  resetsAt: number | null;
  serverNow: number;
}

export type ScheduleActionType =
  | 'turn_on'
  | 'turn_off'
  | 'set_volume'
  | 'play_station'
  | 'play_playlist';

export interface ScheduleDefaultOnSource {
  type: 'none' | 'station' | 'playlist';
  stationId?: string;
  playlistUri?: string;
  playlistName?: string;
  playlistCoverUrl?: string;
  shuffle?: boolean;
}

export interface ScheduleRule {
  id: string;
  name: string;
  enabled: boolean;
  days: number[]; // 0 = Sun, 1 = Mon, ... 6 = Sat
  time: string; // 24-hour "HH:MM"
  action: ScheduleActionType;
  targetVolume?: number;
  stationId?: string;
  playlistUri?: string;
  playlistName?: string;
  playlistCoverUrl?: string;
  shuffle?: boolean;
  useDefaultOnSource?: boolean;
  lastTriggeredKey?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleConfig {
  timezone: string;
  defaultOnSource: ScheduleDefaultOnSource;
  powerOffLocked: boolean;
  lockedRuleName: string | null;
  lockedAt: string | null;
}

export interface ScheduleNextEvent {
  ruleId: string;
  ruleName: string;
  action: ScheduleActionType;
  dayLabel: string;
  time: string;
  localTimeLabel: string;
}

export interface ScheduleStatus {
  powerOffLocked: boolean;
  lockedRuleName: string | null;
  fadeOutActive: boolean;
  fadeOutSecondsLeft: number;
  activeTimezone: string;
  serverTimezone: string;
  defaultOnSource: ScheduleDefaultOnSource;
  nextEvent: ScheduleNextEvent | null;
  nextTurnOn: ScheduleNextEvent | null;
  lastError: string | null;
  lastExecutedLabel: string | null;
}

export type KioskStyle = 'faceplate' | 'kenburns' | 'large_art' | 'vinyl';

export interface KioskConfig {
  style: KioskStyle;
  showTopBar: boolean;
  showEq: boolean;
  showStationUrl: boolean;
  showNextTrack: boolean;
}

export const DEFAULT_KIOSK_CONFIG: KioskConfig = {
  style: 'faceplate',
  showTopBar: true,
  showEq: true,
  showStationUrl: false,
  showNextTrack: false,
};

const VALID_KIOSK_STYLES: ReadonlySet<KioskStyle> = new Set([
  'faceplate',
  'kenburns',
  'large_art',
  'vinyl',
]);

export function normalizeKioskConfig(raw: unknown): KioskConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_KIOSK_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const rawStyle = obj.style;
  const style: KioskStyle =
    typeof rawStyle === 'string' && VALID_KIOSK_STYLES.has(rawStyle as KioskStyle)
      ? (rawStyle as KioskStyle)
      : DEFAULT_KIOSK_CONFIG.style;
  return {
    style,
    showTopBar:
      typeof obj.showTopBar === 'boolean' ? obj.showTopBar : DEFAULT_KIOSK_CONFIG.showTopBar,
    showEq: typeof obj.showEq === 'boolean' ? obj.showEq : DEFAULT_KIOSK_CONFIG.showEq,
    showStationUrl:
      typeof obj.showStationUrl === 'boolean'
        ? obj.showStationUrl
        : DEFAULT_KIOSK_CONFIG.showStationUrl,
    showNextTrack:
      typeof obj.showNextTrack === 'boolean'
        ? obj.showNextTrack
        : DEFAULT_KIOSK_CONFIG.showNextTrack,
  };
}

export interface BorixBootstrapPayload {
  state: PlaybackState;
  stations: Station[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  settings: AudioSettings;
  kioskConfig?: KioskConfig;
  auth: AdminAuthStatus;
  soloist: SoloistStatus;
  spotifyOAuth: SpotifyOAuthStatus;
  reshuffleQuota: SpotifyReshuffleQuota;
  schedules: ScheduleRule[];
  scheduleStatus: ScheduleStatus;
}
