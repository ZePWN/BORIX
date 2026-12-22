import type {
  AdminAuthStatus,
  AlsaDevice,
  AudioDriverMode,
  AudioSettings,
  BorixBootstrapPayload,
  PlaybackState,
  SoloistStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyWebPlaylist,
  Station,
  StreamQuality,
  TrustedDeviceRecord,
  UserPinRecord,
} from '../shared/types';

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'BORIX',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    credentials: 'include',
    ...options,
    headers: {
      ...headers,
      ...(options.headers as Record<string, string> | undefined),
    },
  });

  const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

export interface BorixEventHandlers {
  onState: (state: PlaybackState) => void;
  onStations: (stations: Station[]) => void;
  onSpotifyPlaylists: (playlists: SpotifyPlaylistPreset[]) => void;
  onSettings: (settings: AudioSettings) => void;
  onSoloist: (soloist: SoloistStatus) => void;
  onSpotifyOAuth?: (status: SpotifyOAuthStatus) => void;
  onDeviceRevoked?: (payload: { deviceId: string }) => void;
}

/**
 * Streams Server-Sent Events using fetch() so Authorization: Bearer tokens
 * stay strictly in HTTP headers (never in URL query strings or localStorage).
 */
export function subscribeBorixEvents(
  token: string | null,
  handlers: BorixEventHandlers
): () => void {
  let disposed = false;
  let controller: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (disposed) return;
    controller = new AbortController();

    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/events', {
        credentials: 'include',
        headers,
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        if (res.status === 401 || res.status === 403) {
          return;
        }
        throw new Error(`SSE status ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!disposed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');

          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) continue;
          const rawData = dataLines.join('\n');
          try {
            if (eventName === 'state') {
              handlers.onState(JSON.parse(rawData) as PlaybackState);
            } else if (eventName === 'stations') {
              handlers.onStations(JSON.parse(rawData) as Station[]);
            } else if (eventName === 'spotifyPlaylists') {
              handlers.onSpotifyPlaylists(JSON.parse(rawData) as SpotifyPlaylistPreset[]);
            } else if (eventName === 'settings') {
              handlers.onSettings(JSON.parse(rawData) as AudioSettings);
            } else if (eventName === 'soloist') {
              handlers.onSoloist(JSON.parse(rawData) as SoloistStatus);
            } else if (eventName === 'spotifyOAuth') {
              handlers.onSpotifyOAuth?.(JSON.parse(rawData) as SpotifyOAuthStatus);
            } else if (eventName === 'deviceRevoked') {
              handlers.onDeviceRevoked?.(JSON.parse(rawData) as { deviceId: string });
            }
          } catch {
            // Ignore malformed SSE payload
          }
        }
      }
    } catch {
      // Transient drop or abort; reconnect if not disposed
    }

    if (!disposed) {
      reconnectTimer = setTimeout(() => {
        void connect();
      }, 3000);
    }
  };

  void connect();

  return () => {
    disposed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    controller?.abort();
  };
}

export const borixApi = {
  bootstrap(token?: string | null): Promise<BorixBootstrapPayload> {
    return requestJson<BorixBootstrapPayload>('/api/bootstrap', {}, token);
  },

  playStation(
    stationId: string,
    quality?: StreamQuality,
    token?: string | null
  ): Promise<{ state: PlaybackState }> {
    return requestJson(
      '/api/playback/play',
      {
        method: 'POST',
        body: JSON.stringify({ stationId, quality }),
      },
      token
    );
  },

  controlPlayback(
    action: 'pause' | 'resume' | 'stop' | 'next' | 'prev',
    token?: string | null
  ): Promise<{ state: PlaybackState }> {
    return requestJson(
      '/api/playback/control',
      {
        method: 'POST',
        body: JSON.stringify({ action }),
      },
      token
    );
  },

  setVolume(
    payload: { volume?: number; muted?: boolean },
    token?: string | null
  ): Promise<{ state: PlaybackState }> {
    return requestJson(
      '/api/playback/volume',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    );
  },

  setQuality(
    quality: StreamQuality,
    token?: string | null
  ): Promise<{ state: PlaybackState }> {
    return requestJson(
      '/api/playback/quality',
      {
        method: 'POST',
        body: JSON.stringify({ quality }),
      },
      token
    );
  },

  triggerSpotifyPreview(
    action: 'connect' | 'pause' | 'disconnect',
    token?: string | null
  ): Promise<{ state: PlaybackState }> {
    return requestJson(
      '/api/spotify/preview-event',
      {
        method: 'POST',
        body: JSON.stringify({ action }),
      },
      token
    );
  },

  // Spotify OAuth & Soloist Playlist Playback
  getSpotifyOAuthUrl(token?: string | null): Promise<{ url: string }> {
    return requestJson('/api/spotify/oauth/url', {}, token);
  },

  getSpotifyOAuthStatus(token?: string | null): Promise<SpotifyOAuthStatus> {
    return requestJson('/api/spotify/oauth/status', {}, token);
  },

  logoutSpotifyOAuth(token?: string | null): Promise<{ ok: boolean; spotifyOAuth: SpotifyOAuthStatus }> {
    return requestJson('/api/spotify/oauth/logout', { method: 'POST' }, token);
  },

  getUserSpotifyPlaylists(token?: string | null): Promise<{ playlists: SpotifyWebPlaylist[] }> {
    return requestJson('/api/spotify/oauth/playlists', {}, token);
  },

  playSpotifyPlaylist(
    payload: { uri: string; name?: string; coverUrl?: string; shuffle?: boolean },
    token?: string | null
  ): Promise<{ ok: boolean; via: 'soloist' | 'web_api'; deviceName?: string; state: PlaybackState }> {
    return requestJson(
      '/api/spotify/playlists/play',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    );
  },

  setSpotifyShuffle(
    enabled: boolean,
    token?: string | null
  ): Promise<{ ok: boolean; dispatched: boolean; state: PlaybackState }> {
    return requestJson(
      '/api/spotify/shuffle',
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      },
      token
    );
  },

  getSpotifyQueue(token?: string | null): Promise<{
    connected: boolean;
    syncing?: boolean;
    queue: PlaybackState['queue'];
    history: PlaybackState['history'];
    shuffle?: boolean;
    note?: string | null;
    state: PlaybackState;
  }> {
    return requestJson('/api/spotify/queue', {}, token);
  },

  toggleSpotifyFavorite(
    payload: {
      uri: string;
      name: string;
      description?: string;
      coverUrl?: string;
      source?: 'backoffice' | 'spotify_library';
    },
    token?: string | null
  ): Promise<{ favorited: boolean; spotifyPlaylists: SpotifyPlaylistPreset[] }> {
    return requestJson(
      '/api/spotify/favorites/toggle',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    );
  },

  addSpotifyPreset(
    payload: {
      name: string;
      uri: string;
      description: string;
      coverUrl?: string;
      favorite?: boolean;
    },
    adminToken: string
  ): Promise<{ preset: SpotifyPlaylistPreset; spotifyPlaylists: SpotifyPlaylistPreset[] }> {
    return requestJson(
      '/api/spotify/presets',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  updateSpotifyPreset(
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      coverUrl: string;
      favorite: boolean;
    }>,
    adminToken: string
  ): Promise<{ preset: SpotifyPlaylistPreset; spotifyPlaylists: SpotifyPlaylistPreset[] }> {
    return requestJson(
      `/api/spotify/presets/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  deleteSpotifyPreset(
    id: string,
    adminToken: string
  ): Promise<{ ok: boolean; spotifyPlaylists: SpotifyPlaylistPreset[] }> {
    return requestJson(
      `/api/spotify/presets/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      adminToken
    );
  },

  // PIN Auth & RBAC
  setupPin(pin: string): Promise<{ token: string; auth: AdminAuthStatus }> {
    return requestJson('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },

  loginPin(pin: string): Promise<{ token: string; auth: AdminAuthStatus }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },

  logout(token: string): Promise<{ ok: boolean; auth: AdminAuthStatus }> {
    return requestJson('/api/auth/logout', { method: 'POST' }, token);
  },

  changePin(
    currentPin: string,
    newPin: string,
    adminToken: string
  ): Promise<{ ok: boolean; token: string }> {
    return requestJson(
      '/api/auth/change-pin',
      {
        method: 'POST',
        body: JSON.stringify({ currentPin, newPin }),
      },
      adminToken
    );
  },

  listUserPins(adminToken: string): Promise<{
    users: UserPinRecord[];
    requirePinForListeners: boolean;
  }> {
    return requestJson('/api/users', {}, adminToken);
  },

  createUserPin(
    label: string,
    pin: string,
    adminToken: string
  ): Promise<{
    user: UserPinRecord;
    users: UserPinRecord[];
    requirePinForListeners: boolean;
  }> {
    return requestJson(
      '/api/users',
      {
        method: 'POST',
        body: JSON.stringify({ label, pin }),
      },
      adminToken
    );
  },

  deleteUserPin(
    id: string,
    adminToken: string
  ): Promise<{
    ok: boolean;
    users: UserPinRecord[];
    requirePinForListeners: boolean;
  }> {
    return requestJson(
      `/api/users/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      adminToken
    );
  },

  updateAccessPolicy(
    patch: { requirePinForListeners?: boolean; requireDeviceAuth?: boolean },
    adminToken: string
  ): Promise<{ requirePinForListeners: boolean; requireDeviceAuth: boolean }> {
    return requestJson(
      '/api/auth/policy',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
      adminToken
    );
  },

  // Admin Account, Authenticator 2FA & Trusted Devices
  saveAdminAccount(
    payload: { username: string; password: string; currentPassword?: string },
    adminToken: string
  ): Promise<{ ok: boolean; auth: AdminAuthStatus }> {
    return requestJson(
      '/api/auth/admin-account',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  startTotpEnrollment(
    adminToken: string
  ): Promise<{ qrDataUrl: string; manualSecret: string; otpauthUri: string }> {
    return requestJson('/api/auth/2fa/enroll', { method: 'POST' }, adminToken);
  },

  verifyTotpSetup(
    payload: { code: string; deviceLabel: string },
    adminToken: string
  ): Promise<{
    ok: boolean;
    recoveryCodes: string[];
    device: TrustedDeviceRecord;
    auth: AdminAuthStatus;
    devices: TrustedDeviceRecord[];
  }> {
    return requestJson(
      '/api/auth/2fa/verify-setup',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  regenerateRecoveryCodes(
    payload: { password: string; totpCode: string },
    adminToken: string
  ): Promise<{ ok: boolean; recoveryCodes: string[]; recoveryCodesRemaining: number }> {
    return requestJson(
      '/api/auth/2fa/recovery-codes',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  disableTotp(
    payload: { password: string; code: string },
    adminToken: string
  ): Promise<{ ok: boolean; auth: AdminAuthStatus }> {
    return requestJson(
      '/api/auth/2fa/disable',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  authorizeDevice(payload: {
    username: string;
    password: string;
    code: string;
    deviceLabel: string;
    signInAsAdmin?: boolean;
  }): Promise<{
    ok: boolean;
    device: TrustedDeviceRecord;
    token: string | null;
    usedRecoveryCode: boolean;
    auth: AdminAuthStatus;
  }> {
    return requestJson('/api/auth/device/authorize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listTrustedDevices(adminToken: string): Promise<{
    devices: TrustedDeviceRecord[];
    requireDeviceAuth: boolean;
    hasAdminAccount: boolean;
    adminUsername: string | null;
    totpEnabled: boolean;
    recoveryCodesRemaining: number;
  }> {
    return requestJson('/api/auth/devices', {}, adminToken);
  },

  trustCurrentDevice(
    label: string,
    adminToken: string
  ): Promise<{ ok: boolean; device: TrustedDeviceRecord; devices: TrustedDeviceRecord[] }> {
    return requestJson(
      '/api/auth/devices/trust-current',
      {
        method: 'POST',
        body: JSON.stringify({ label }),
      },
      adminToken
    );
  },

  revokeTrustedDevice(
    id: string,
    adminToken: string
  ): Promise<{ ok: boolean; devices: TrustedDeviceRecord[] }> {
    return requestJson(
      `/api/auth/devices/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      adminToken
    );
  },

  // Radio Stations CRUD
  createStation(
    payload: Omit<Station, 'id' | 'sortOrder' | 'createdAt'>,
    adminToken: string
  ): Promise<{ station: Station; stations: Station[] }> {
    return requestJson(
      '/api/stations',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  updateStation(
    id: string,
    payload: Partial<Omit<Station, 'id' | 'sortOrder' | 'createdAt'>>,
    adminToken: string
  ): Promise<{ station: Station; stations: Station[] }> {
    return requestJson(
      `/api/stations/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  deleteStation(id: string, adminToken: string): Promise<{ ok: boolean; stations: Station[] }> {
    return requestJson(
      `/api/stations/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
      adminToken
    );
  },

  reorderStations(orderedIds: string[], adminToken: string): Promise<{ stations: Station[] }> {
    return requestJson(
      '/api/stations/reorder',
      {
        method: 'POST',
        body: JSON.stringify({ orderedIds }),
      },
      adminToken
    );
  },

  resetDefaultStations(adminToken: string): Promise<{ stations: Station[] }> {
    return requestJson('/api/stations/reset-defaults', { method: 'POST' }, adminToken);
  },

  scanAudioDevices(adminToken: string): Promise<{
    driverMode: AudioDriverMode;
    activeAlsaDevice: string;
    devices: AlsaDevice[];
  }> {
    return requestJson('/api/audio/devices', {}, adminToken);
  },

  updateSettings(
    patch: Partial<AudioSettings>,
    adminToken: string
  ): Promise<{ settings: AudioSettings; state: PlaybackState }> {
    return requestJson(
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
      adminToken
    );
  },
};
