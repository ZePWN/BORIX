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

export type AuthRole = 'admin' | 'user' | null;

export interface UserPinRecord {
  id: string;
  label: string;
  createdAt: string;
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
  envManaged: boolean;
  authenticated: boolean;
  role: AuthRole;
  userLabel: string | null;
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

export interface BorixBootstrapPayload {
  state: PlaybackState;
  stations: Station[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  settings: AudioSettings;
  auth: AdminAuthStatus;
  soloist: SoloistStatus;
  spotifyOAuth: SpotifyOAuthStatus;
}
