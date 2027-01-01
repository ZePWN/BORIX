import type {
  AdminAuthStatus,
  AlsaDevice,
  AudioDriverMode,
  AudioSettings,
  BorixBootstrapPayload,
  KioskConfig,
  PinSessionPolicy,
  PlaybackState,
  ScheduleActionType,
  ScheduleConfig,
  ScheduleDefaultOnSource,
  ScheduleRule,
  ScheduleStatus,
  SoloistStatus,
  SpotifyOAuthConfigPublic,
  SpotifyOAuthConfigUpdateInput,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyReshuffleQuota,
  SpotifyWebPlaylist,
  Station,
  StreamQuality,
  TrustedDeviceRecord,
  UserPermissions,
  UserPinRecord,
  UserRolePreset,
} from '../shared/types';

export interface BorixApiError extends Error {
  status?: number;
  reshuffleQuota?: SpotifyReshuffleQuota;
  scheduleStatus?: ScheduleStatus;
}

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

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    reshuffleQuota?: SpotifyReshuffleQuota;
    scheduleStatus?: ScheduleStatus;
  } & T;
  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`) as BorixApiError;
    err.status = response.status;
    if (data.reshuffleQuota) {
      err.reshuffleQuota = data.reshuffleQuota;
    }
    if (data.scheduleStatus) {
      err.scheduleStatus = data.scheduleStatus;
    }
    throw err;
  }
  return data;
}

export interface BorixEventHandlers {
  onState: (state: PlaybackState) => void;
  onStations: (stations: Station[]) => void;
  onSpotifyPlaylists: (playlists: SpotifyPlaylistPreset[]) => void;
  onSettings: (settings: AudioSettings) => void;
  onKioskConfig?: (config: KioskConfig) => void;
  onSoloist: (soloist: SoloistStatus) => void;
  onSpotifyOAuth?: (status: SpotifyOAuthStatus) => void;
  onReshuffleQuota?: (quota: SpotifyReshuffleQuota) => void;
  onSchedules?: (rules: ScheduleRule[]) => void;
  onScheduleStatus?: (status: ScheduleStatus) => void;
  onDeviceRevoked?: (payload: { deviceId: string }) => void;
  onUserRevoked?: (payload: { userId: string; reason?: string }) => void;
  onAuthUpdated?: (payload: { userId: string; user: UserPinRecord }) => void;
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
            } else if (eventName === 'kioskConfig') {
              handlers.onKioskConfig?.(JSON.parse(rawData) as KioskConfig);
            } else if (eventName === 'soloist') {
              handlers.onSoloist(JSON.parse(rawData) as SoloistStatus);
            } else if (eventName === 'spotifyOAuth') {
              handlers.onSpotifyOAuth?.(JSON.parse(rawData) as SpotifyOAuthStatus);
            } else if (eventName === 'reshuffleQuota') {
              handlers.onReshuffleQuota?.(JSON.parse(rawData) as SpotifyReshuffleQuota);
            } else if (eventName === 'schedules') {
              handlers.onSchedules?.(JSON.parse(rawData) as ScheduleRule[]);
            } else if (eventName === 'scheduleStatus') {
              handlers.onScheduleStatus?.(JSON.parse(rawData) as ScheduleStatus);
            } else if (eventName === 'deviceRevoked') {
              handlers.onDeviceRevoked?.(JSON.parse(rawData) as { deviceId: string });
            } else if (eventName === 'userRevoked') {
              handlers.onUserRevoked?.(JSON.parse(rawData) as { userId: string; reason?: string });
            } else if (eventName === 'authUpdated') {
              handlers.onAuthUpdated?.(JSON.parse(rawData) as { userId: string; user: UserPinRecord });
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
  getSpotifyOAuthConfig(adminToken?: string | null): Promise<{
    config: SpotifyOAuthConfigPublic;
    spotifyOAuth: SpotifyOAuthStatus;
  }> {
    return requestJson('/api/spotify/oauth/config', {}, adminToken);
  },

  saveSpotifyOAuthConfig(
    payload: SpotifyOAuthConfigUpdateInput,
    adminToken?: string | null
  ): Promise<{
    ok: boolean;
    config: SpotifyOAuthConfigPublic;
    spotifyOAuth: SpotifyOAuthStatus;
  }> {
    return requestJson(
      '/api/spotify/oauth/config',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  clearSpotifyOAuthConfig(adminToken?: string | null): Promise<{
    ok: boolean;
    config: SpotifyOAuthConfigPublic;
    spotifyOAuth: SpotifyOAuthStatus;
  }> {
    return requestJson('/api/spotify/oauth/config', { method: 'DELETE' }, adminToken);
  },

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

  reshuffleSpotifyQueue(
    token?: string | null
  ): Promise<{
    ok: boolean;
    dispatched: boolean;
    unlimited: boolean;
    state: PlaybackState;
    reshuffleQuota: SpotifyReshuffleQuota;
  }> {
    return requestJson(
      '/api/spotify/reshuffle',
      {
        method: 'POST',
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

  setupAdminAccount(payload: {
    username: string;
    password: string;
    legacyPin?: string;
  }): Promise<{ token: string; requiresTotpSetup: boolean; auth: AdminAuthStatus }> {
    return requestJson('/api/auth/admin/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  loginAdmin(payload: {
    username: string;
    password: string;
    code?: string;
  }): Promise<{
    token: string;
    requiresTotpSetup: boolean;
    usedRecoveryCode?: boolean;
    auth: AdminAuthStatus;
  }> {
    return requestJson('/api/auth/admin/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  loginPin(pin: string): Promise<{ token: string; auth: AdminAuthStatus }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },

  logout(token: string | null): Promise<{ ok: boolean; auth: AdminAuthStatus }> {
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
    adminToken: string,
    options?: { role?: UserRolePreset; permissions?: UserPermissions }
  ): Promise<{
    user: UserPinRecord;
    users: UserPinRecord[];
    requirePinForListeners: boolean;
  }> {
    return requestJson(
      '/api/users',
      {
        method: 'POST',
        body: JSON.stringify({
          label,
          pin,
          ...(options?.role ? { role: options.role } : {}),
          ...(options?.permissions ? { permissions: options.permissions } : {}),
        }),
      },
      adminToken
    );
  },

  updateUserPin(
    id: string,
    patch: {
      label?: string;
      pin?: string;
      role?: UserRolePreset;
      permissions?: UserPermissions;
    },
    adminToken: string
  ): Promise<{
    user: UserPinRecord;
    users: UserPinRecord[];
    signedOutSessions: boolean;
    requirePinForListeners: boolean;
  }> {
    return requestJson(
      `/api/users/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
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
    patch: { requirePinForListeners?: boolean; requireDeviceAuth?: boolean; pinSessionPolicy?: PinSessionPolicy },
    adminToken: string
  ): Promise<{
    requirePinForListeners: boolean;
    requireDeviceAuth: boolean;
    pinSessionPolicy: PinSessionPolicy;
    auth: AdminAuthStatus;
  }> {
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
    adminToken?: string | null
  ): Promise<{ qrDataUrl: string; manualSecret: string; otpauthUri: string }> {
    return requestJson('/api/auth/2fa/enroll', { method: 'POST' }, adminToken);
  },

  verifyTotpSetup(
    payload: { code: string; deviceLabel: string; authorizeDevice?: boolean },
    adminToken?: string | null
  ): Promise<{
    ok: boolean;
    token: string | null;
    recoveryCodes: string[];
    device: TrustedDeviceRecord | null;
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
    pinSessionPolicy: PinSessionPolicy;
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

  // Schedules & Automated Power Controls
  getSchedules(adminToken: string): Promise<{
    rules: ScheduleRule[];
    config: ScheduleConfig;
    status: ScheduleStatus;
  }> {
    return requestJson('/api/schedules', {}, adminToken);
  },

  createSchedule(
    payload: {
      name: string;
      enabled: boolean;
      days: number[];
      time: string;
      action: ScheduleActionType;
      targetVolume?: number;
      stationId?: string;
      playlistUri?: string;
      playlistName?: string;
      playlistCoverUrl?: string;
      shuffle?: boolean;
      useDefaultOnSource?: boolean;
    },
    adminToken: string
  ): Promise<{ rule: ScheduleRule; rules: ScheduleRule[]; status: ScheduleStatus }> {
    return requestJson(
      '/api/schedules',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  updateSchedule(
    id: string,
    payload: Partial<{
      name: string;
      enabled: boolean;
      days: number[];
      time: string;
      action: ScheduleActionType;
      targetVolume?: number;
      stationId?: string;
      playlistUri?: string;
      playlistName?: string;
      playlistCoverUrl?: string;
      shuffle?: boolean;
      useDefaultOnSource?: boolean;
    }>,
    adminToken: string
  ): Promise<{ rule: ScheduleRule; rules: ScheduleRule[]; status: ScheduleStatus }> {
    return requestJson(
      `/api/schedules/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
      adminToken
    );
  },

  deleteSchedule(
    id: string,
    adminToken: string
  ): Promise<{ ok: boolean; rules: ScheduleRule[]; status: ScheduleStatus }> {
    return requestJson(
      `/api/schedules/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
      adminToken
    );
  },

  runScheduleNow(
    id: string,
    adminToken: string
  ): Promise<{ ok: boolean; status: ScheduleStatus; state: PlaybackState }> {
    return requestJson(
      `/api/schedules/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
      },
      adminToken
    );
  },

  updateScheduleConfig(
    patch: { timezone?: string; defaultOnSource?: ScheduleDefaultOnSource },
    adminToken: string
  ): Promise<{ config: ScheduleConfig; status: ScheduleStatus }> {
    return requestJson(
      '/api/schedules/config',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
      adminToken
    );
  },

  toggleScheduleRule(
    id: string,
    enabled: boolean,
    sessionToken: string | null
  ): Promise<{ rule: ScheduleRule; rules: ScheduleRule[]; status: ScheduleStatus }> {
    return requestJson(
      `/api/schedules/${encodeURIComponent(id)}/toggle`,
      {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      },
      sessionToken
    );
  },

  setSchedulePower(
    action: 'turn_on' | 'turn_off',
    sessionToken: string | null,
    options?: { playDefaultSource?: boolean }
  ): Promise<{ ok: boolean; status: ScheduleStatus; state: PlaybackState }> {
    return requestJson(
      '/api/schedules/power',
      {
        method: 'POST',
        body: JSON.stringify({ action, playDefaultSource: options?.playDefaultSource }),
      },
      sessionToken
    );
  },

  updateKioskConfig(
    patch: Partial<KioskConfig>,
    adminToken: string | null
  ): Promise<{ kioskConfig: KioskConfig }> {
    return requestJson(
      '/api/kiosk',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
      adminToken
    );
  },
};
