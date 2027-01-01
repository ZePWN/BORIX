import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import {
  DEFAULT_KIOSK_CONFIG,
  inferRolePreset,
  normalizeKioskConfig,
  normalizeUserPermissions,
  ROLE_PRESET_PERMISSIONS,
} from './src/shared/types.ts';
import type {
  AdminAuthStatus,
  AudioSettings,
  KioskConfig,
  OutputMode,
  PlaybackState,
  ScheduleActionType,
  ScheduleDefaultOnSource,
  Station,
  StreamQuality,
  UserPermissions,
  UserRolePreset,
} from './src/shared/types.ts';
import { audioController } from './server/audioController.ts';
import { scheduleEngine } from './server/scheduler.ts';
import {
  DEVICE_TRUST_COOKIE_NAME,
  SESSION_AUTH_COOKIE_NAME,
  applyPinSessionPolicyToActiveSessions,
  checkAuthRateLimit,
  clearAuthFailures,
  createListenerAuthMiddleware,
  createPermissionMiddleware,
  createSession,
  extractSessionToken,
  getClientRateKey,
  getEffectiveUserProfile,
  getEnvAdminPin,
  getValidSession,
  hashPin,
  hashTokenSha256,
  isTrustedRequestOrigin,
  isValidAlsaDevice,
  isValidPassword,
  isValidPinFormat,
  isValidUsername,
  recordAuthFailure,
  requireAdminAuth,
  requireAdminOrPending2fa,
  revokeSessionToken,
  revokeSessionsByRole,
  revokeSessionsForDevice,
  revokeSessionsForUser,
  timingSafeEqualText,
  updateListenerSessionLabel,
  validateExternalHttpUrl,
  validateSpotifyBridgeRequest,
  verifyPinHash,
} from './server/security.ts';
import { soloistClient } from './server/soloistClient.ts';
import { spectrumAnalyzer } from './server/spectrumAnalyzer.ts';
import {
  SESSION_COOKIE_NAME,
  SPOTIFY_AUTHORIZE_URL,
  SPOTIFY_SCOPES,
  SPOTIFY_TOKEN_URL,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  controlSpotifyPlaybackViaWebApi,
  createOAuthState,
  deleteSpotifySession,
  fetchSpotifyProfile,
  fetchSpotifyQueueViaWebApi,
  fetchUserSpotifyPlaylists,
  getEffectiveSpotifyCredentials,
  getRedirectUri,
  getSpotifyBasicAuthHeader,
  getSpotifyOAuthConfigPublic,
  getSpotifyOAuthStatus,
  hasConnectedSpotifyAccount,
  isSpotifyOAuthConfigured,
  normalizeSpotifyUri,
  playPlaylistViaSpotifyWebApi,
  renderOAuthCallbackHtml,
  saveSpotifySession,
  setSpotifyShuffleViaWebApi,
  setSpotifyVolumeViaWebApi,
  validateAndNormalizeRedirectUrl,
} from './server/spotifyOAuth.ts';
import { isValidIanaTimezone, store, type StoredTrustedDevice } from './server/store.ts';
import {
  buildOtpAuthUri,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  parseDevicePlatform,
  verifyTotpCode,
} from './server/totp.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Trusted devices stay trusted until explicitly revoked in Back-Office (10-year cookie)
const DEVICE_TRUST_MAX_AGE_MS = 10 * 365 * 24 * 60 * 60 * 1000;

function resolveTrustedDevice(req: Request): StoredTrustedDevice | null {
  const rawToken = req.cookies?.[DEVICE_TRUST_COOKIE_NAME];
  if (typeof rawToken !== 'string' || rawToken.length < 32) return null;
  const found = store.findTrustedDeviceByTokenHash(hashTokenSha256(rawToken));
  if (!found) return null;
  store.touchTrustedDevice(found.id);
  return found;
}

function getAuthStatus(
  req: Request,
  overrideSession?: {
    role: 'admin' | 'user' | 'pending_2fa';
    userId?: string;
    userLabel: string;
    expiresAt?: number | null;
  } | null
): AdminAuthStatus {
  const envPin = getEnvAdminPin();
  const storedHash = store.getAdminPinHash();
  const adminAccount = store.getAdminAccount();
  const trustedDevice = resolveTrustedDevice(req);
  const rawSession =
    overrideSession !== undefined ? overrideSession : getValidSession(extractSessionToken(req));

  // Listener PIN sessions are strictly invalid if the device is no longer trusted
  const session =
    rawSession && rawSession.role === 'user' && !trustedDevice ? null : rawSession;

  const hasAdminAccount = Boolean(adminAccount);
  const totpEnabled = Boolean(adminAccount?.totpEnabled);
  const hasLegacyPin = Boolean(envPin || storedHash);
  const requiresAdminSetup = !hasAdminAccount;
  const requiresTotpSetup = !totpEnabled;
  const requiresLegacyPinClaim = !hasAdminAccount && hasLegacyPin;
  const needsSetup = requiresAdminSetup || requiresTotpSetup;
  const userPins = store.getUserPins();
  const pinSessionPolicy = store.getPinSessionPolicy();
  const { userRole, permissions } = getEffectiveUserProfile(session);

  return {
    needsSetup,
    requiresAdminSetup,
    requiresTotpSetup,
    requiresLegacyPinClaim,
    pending2faSetup: session?.role === 'pending_2fa',
    envManaged: Boolean(envPin),
    authenticated: Boolean(session && session.role !== 'pending_2fa'),
    role: session ? session.role : null,
    userId: session?.userId ?? null,
    userLabel: session ? session.userLabel : null,
    userRole,
    permissions,
    requirePinForListeners: true,
    hasUserPins: userPins.length > 0,
    hasAdminAccount,
    adminUsername: adminAccount && session?.role === 'admin' ? adminAccount.username : null,
    totpEnabled,
    requireDeviceAuth: true,
    deviceTrusted: Boolean(trustedDevice),
    deviceLabel: trustedDevice ? trustedDevice.label : null,
    deviceId: trustedDevice ? trustedDevice.id : null,
    trustedDeviceCount: store.getTrustedDeviceCount(),
    recoveryCodesRemaining: adminAccount ? adminAccount.recoveryCodeHashes.length : 0,
    pinSessionPolicy,
    sessionExpiresAt: session?.expiresAt ?? null,
  };
}

function sanitizeReadOnlyState(
  state: PlaybackState,
  includeNextTrack = false
): PlaybackState {
  let sanitizedQueue: PlaybackState['queue'] = [];
  if (includeNextTrack && Array.isArray(state.queue) && state.queue.length > 0) {
    const next = state.queue[0];
    if (next && typeof next.title === 'string' && next.title.trim() && typeof next.artist === 'string' && next.artist.trim()) {
      sanitizedQueue = [
        {
          id: next.id,
          title: next.title,
          artist: next.artist,
          coverUrl:
            typeof next.coverUrl === 'string' && next.coverUrl.startsWith('https://')
              ? next.coverUrl
              : undefined,
        },
      ];
    }
  }
  return {
    ...state,
    streamUrl: null,
    activeAlsaDevice: 'protected',
    queue: sanitizedQueue,
    history: [],
    queueSourceNote: null,
    channelArt: {},
    lastError: null,
  };
}

function sanitizeActiveStationOnly(stations: Station[], activeStationId: string | null): Station[] {
  if (!activeStationId) return [];
  const match = stations.find((s) => s.id === activeStationId);
  if (!match) return [];
  return [
    {
      ...match,
      streamUrl: '',
      flacStreamUrl: undefined,
    },
  ];
}

const isDeviceTrustedCheck = (req: Request) => Boolean(resolveTrustedDevice(req));
const requireListenerAuth = createListenerAuthMiddleware({
  isDeviceTrusted: isDeviceTrustedCheck,
});
const requirePlaybackPerm = createPermissionMiddleware('playback', {
  isDeviceTrusted: isDeviceTrustedCheck,
});
const requireSpotifyPerm = createPermissionMiddleware('spotify', {
  isDeviceTrusted: isDeviceTrustedCheck,
});
const requireVolumePerm = createPermissionMiddleware('volume', {
  isDeviceTrusted: isDeviceTrustedCheck,
});
const requireSchedulesPerm = createPermissionMiddleware('schedules', {
  isDeviceTrusted: isDeviceTrustedCheck,
});

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  // CRITICAL: Trust upstream TLS proxy (AI Studio preview / Caddy Cloudflare HTTPS)
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());

  const BASE_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  const STATE_COOKIE_BASE = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  function isHttpsRequest(req: Request): boolean {
    const forwardedProto = (req.headers['x-forwarded-proto'] || '')
      .toString()
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(req.secure || forwardedProto === 'https');
  }

  function getCookieOptions(req: Request) {
    if (isHttpsRequest(req)) {
      return {
        httpOnly: true,
        secure: true,
        sameSite: 'none' as const,
        partitioned: true,
        path: '/',
      };
    }
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  function issueTrustedDeviceCookie(req: Request, res: Response, label: string) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashTokenSha256(rawToken);
    const id = `dev-${crypto.randomBytes(6).toString('hex')}`;
    const platform = parseDevicePlatform(req.headers['user-agent']);
    const record = store.addTrustedDevice(id, label, platform, tokenHash);
    res.cookie(DEVICE_TRUST_COOKIE_NAME, rawToken, {
      ...getCookieOptions(req),
      maxAge: DEVICE_TRUST_MAX_AGE_MS,
    });
    return record;
  }

  function issueListenerSessionCookie(
    req: Request,
    res: Response,
    token: string,
    expiresAt: number | null
  ) {
    const maxAge =
      expiresAt === null
        ? DEVICE_TRUST_MAX_AGE_MS
        : Math.max(60 * 1000, expiresAt - Date.now());
    res.cookie(SESSION_AUTH_COOKIE_NAME, token, {
      ...getCookieOptions(req),
      maxAge,
    });
  }

  function clearListenerSessionCookie(req: Request, res: Response) {
    res.clearCookie(SESSION_AUTH_COOKIE_NAME, getCookieOptions(req));
    res.clearCookie(SESSION_AUTH_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  }

  // ---------------------------------------------------------------------------
  // Health & Bootstrap
  // ---------------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    const state = audioController.getState();
    res.json({
      ok: true,
      app: 'BORIX',
      driverMode: state.driverMode,
      source: state.source,
      soloistConnected: soloistClient.getStatus().connected,
    });
  });

  app.get('/api/bootstrap', (req: Request, res: Response) => {
    const auth = getAuthStatus(req);
    const spotifyOAuth = getSpotifyOAuthStatus();
    const soloist = soloistClient.getStatus();

    const isReadOnlyViewer =
      auth.role !== 'admin' && (auth.role !== 'user' || !auth.deviceTrusted);

    if (isReadOnlyViewer) {
      const currentState = audioController.getState();
      const rawSettings = store.getSettings();
      const kioskConfig = store.getKioskConfig();
      res.json({
        state: sanitizeReadOnlyState(currentState, kioskConfig.showNextTrack),
        stations: sanitizeActiveStationOnly(store.getStations(), currentState.stationId),
        spotifyPlaylists: [],
        settings: {
          ...rawSettings,
          customAlsaDevice: '',
        },
        kioskConfig,
        auth,
        soloist: { ...soloist, wsUrl: 'local' },
        spotifyOAuth: { configured: spotifyOAuth.configured, connected: false },
        reshuffleQuota: store.getReshuffleQuotaSnapshot(),
        schedules: [],
        scheduleStatus: scheduleEngine.getStatus(),
      });
      return;
    }

    res.json({
      state: audioController.getState(),
      stations: store.getStations(),
      spotifyPlaylists: store.getSpotifyPlaylists(),
      settings: store.getSettings(),
      kioskConfig: store.getKioskConfig(),
      auth,
      soloist,
      spotifyOAuth,
      reshuffleQuota: store.getReshuffleQuotaSnapshot(),
      schedules:
        auth.role === 'admin' || auth.permissions.schedules ? store.getScheduleRules() : [],
      scheduleStatus: scheduleEngine.getStatus(),
    });
  });

  app.get('/api/kiosk', (_req: Request, res: Response) => {
    res.json({ kioskConfig: store.getKioskConfig() });
  });

  app.put('/api/kiosk', requireAdminAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const current = store.getKioskConfig();
    const patch: Partial<KioskConfig> = {};

    if (typeof body.style === 'string') {
      const normalized = normalizeKioskConfig({ ...DEFAULT_KIOSK_CONFIG, style: body.style });
      patch.style = normalized.style;
    }
    if (typeof body.showTopBar === 'boolean') {
      patch.showTopBar = body.showTopBar;
    }
    if (typeof body.showEq === 'boolean') {
      patch.showEq = body.showEq;
    }
    if (typeof body.showStationUrl === 'boolean') {
      patch.showStationUrl = body.showStationUrl;
    }
    if (typeof body.showNextTrack === 'boolean') {
      patch.showNextTrack = body.showNextTrack;
    }

    const updated =
      Object.keys(patch).length > 0 ? store.updateKioskConfig(patch) : current;
    audioController.broadcast('kioskConfig', updated);
    if (updated.showNextTrack !== current.showNextTrack) {
      audioController.broadcast('state', audioController.getState());
    }
    res.json({ kioskConfig: updated });
  });

  app.get('/api/state', requireListenerAuth, (_req: Request, res: Response) => {
    res.json(audioController.getState());
  });

  app.get('/api/stations', requireListenerAuth, (_req: Request, res: Response) => {
    res.json({ stations: store.getStations() });
  });

  // ---------------------------------------------------------------------------
  // Real-time Server-Sent Events (SSE) for multi-client sync
  // Streams live sanitized Now Playing state to signed-out viewers
  // ---------------------------------------------------------------------------
  app.get('/api/events', (req: Request, res: Response) => {
    const auth = getAuthStatus(req);
    const isReadOnlyViewer =
      auth.role !== 'admin' && (auth.role !== 'user' || !auth.deviceTrusted);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    if (isReadOnlyViewer) {
      const currentState = audioController.getState();
      const kioskConfig = store.getKioskConfig();
      sendEvent('state', sanitizeReadOnlyState(currentState, kioskConfig.showNextTrack));
      sendEvent('stations', sanitizeActiveStationOnly(store.getStations(), currentState.stationId));
      sendEvent('scheduleStatus', scheduleEngine.getStatus());
      sendEvent('kioskConfig', kioskConfig);
    } else {
      sendEvent('state', audioController.getState());
      sendEvent('stations', store.getStations());
      sendEvent('spotifyPlaylists', store.getSpotifyPlaylists());
      sendEvent('settings', store.getSettings());
      sendEvent('kioskConfig', store.getKioskConfig());
      sendEvent('soloist', soloistClient.getStatus());
      sendEvent('spotifyOAuth', getSpotifyOAuthStatus());
      sendEvent('reshuffleQuota', store.getReshuffleQuotaSnapshot());
      sendEvent('scheduleStatus', scheduleEngine.getStatus());
      if (auth.role === 'admin' || auth.permissions.schedules) {
        sendEvent('schedules', store.getScheduleRules());
      }
    }

    const unsubscribe = audioController.subscribe((eventName, payload) => {
      if (eventName === 'deviceRevoked' || eventName === 'userRevoked' || eventName === 'authUpdated') {
        sendEvent(eventName, payload);
        return;
      }
      if (eventName === 'schedules') {
        const liveAuth = getAuthStatus(req);
        if (liveAuth.role !== 'admin' && !liveAuth.permissions.schedules) {
          return;
        }
      }
      if (isReadOnlyViewer) {
        if (eventName === 'state') {
          const nextState = payload as PlaybackState;
          const includeNextTrack = store.getKioskConfig().showNextTrack;
          sendEvent('state', sanitizeReadOnlyState(nextState, includeNextTrack));
          sendEvent('stations', sanitizeActiveStationOnly(store.getStations(), nextState.stationId));
        } else if (eventName === 'stations') {
          const activeId = audioController.getState().stationId;
          sendEvent('stations', sanitizeActiveStationOnly(payload as Station[], activeId));
        } else if (eventName === 'scheduleStatus') {
          sendEvent('scheduleStatus', payload);
        } else if (eventName === 'kioskConfig') {
          sendEvent('kioskConfig', payload);
        }
        return;
      }
      sendEvent(eventName, payload);
    });

    const keepAlive = setInterval(() => {
      res.write(': keep-alive\n\n');
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  });

  // ---------------------------------------------------------------------------
  // Listener Playback Controls (Open on LAN or protected by User/Admin PIN)
  // ---------------------------------------------------------------------------
  let spotifySyncTimers: Array<ReturnType<typeof setTimeout>> = [];

  const clearScheduledSpotifySyncs = () => {
    for (const t of spotifySyncTimers) clearTimeout(t);
    spotifySyncTimers = [];
  };

  const syncSpotifyNow = async () => {
    const current = audioController.getState();
    if (current.source !== 'spotify') return;

    if (soloistClient.isReadyForControl()) {
      soloistClient.requestState();
      soloistClient.requestQueue();
    }

    if (!hasConnectedSpotifyAccount()) return;
    try {
      const data = await fetchSpotifyQueueViaWebApi(undefined, {
        expectedContextUri: current.spotify.contextUri,
      });
      if (data.contextMismatch) {
        return;
      }
      if (audioController.getState().source !== 'spotify') return;
      audioController.setSpotifyQueue(data.queue, {
        shuffle: data.shuffle,
        note: data.filteredToPlaylist
          ? data.queue.length > 0
            ? 'Current playlist Up Next'
            : 'End of current playlist queue'
          : data.queue.length > 0
            ? 'Live Spotify queue'
            : 'Spotify queue is empty',
        currentTrack: data.currentlyPlaying,
        contextUri: data.contextUri,
        isPlaying: data.isPlaying,
        progress: data.progress,
      });
    } catch {
      // Ignore transient background sync errors
    }
  };

  const scheduleSpotifySync = (delaysMs: number[]) => {
    clearScheduledSpotifySyncs();
    for (const delay of delaysMs) {
      const timer = setTimeout(() => {
        void syncSpotifyNow();
      }, delay);
      spotifySyncTimers.push(timer);
    }
  };

  const enforceScheduleUnlocked = (req: Request, res: Response): boolean => {
    const cfg = store.getScheduleConfig();
    if (!cfg.powerOffLocked) return true;
    const callerSession = getValidSession(extractSessionToken(req));
    if (callerSession?.role === 'admin') return true;
    const status = scheduleEngine.getStatus();
    res.status(423).json({
      error: status.nextTurnOn
        ? `BORIX is turned off by schedule until ${status.nextTurnOn.localTimeLabel}. Only an Admin can override.`
        : 'BORIX is turned off by schedule. Only an Admin can override.',
      scheduleStatus: status,
    });
    return false;
  };

  const executeStationSwitch = async (
    stationId: string,
    quality?: StreamQuality
  ): Promise<PlaybackState> => {
    clearScheduledSpotifySyncs();
    // Pause Spotify on the Raspberry Pi if active so PipeWire/ALSA releases cleanly for radio
    if (audioController.getState().source === 'spotify') {
      const settings = store.getSettings();
      let pausedSoloist = false;
      if (soloistClient.isReadyForControl()) {
        const ack = await soloistClient.pauseWithAck();
        pausedSoloist = ack.ok;
      }
      if (!pausedSoloist && hasConnectedSpotifyAccount()) {
        await controlSpotifyPlaybackViaWebApi(
          undefined,
          'pause',
          settings.spotifyDeviceName
        ).catch(() => ({ ok: false }));
      }
    }
    return audioController.playStation(stationId, quality);
  };

  const executeVolumeChange = (
    volume?: number,
    muted?: boolean,
    syncExternal = true
  ): PlaybackState => {
    const next = audioController.setVolume(volume, muted);
    if (syncExternal && next.source === 'spotify') {
      const targetVolume = next.muted ? 0 : next.volume;
      const settings = store.getSettings();
      let sentViaSoloist = false;
      if (soloistClient.isReadyForControl()) {
        sentViaSoloist = soloistClient.setVolume(targetVolume);
      }
      if (hasConnectedSpotifyAccount()) {
        if (!sentViaSoloist || !soloistClient.getStatus().isActive) {
          void setSpotifyVolumeViaWebApi(
            undefined,
            targetVolume,
            settings.spotifyDeviceName
          ).catch(() => false);
        }
      }
    }
    return next;
  };

  const executeStopAllPlayback = async (): Promise<void> => {
    clearScheduledSpotifySyncs();
    const current = audioController.getState();
    if (current.source === 'spotify') {
      const settings = store.getSettings();
      let pausedSoloist = false;
      if (soloistClient.isReadyForControl()) {
        const ack = await soloistClient.pauseWithAck();
        pausedSoloist = ack.ok;
      }
      if (!pausedSoloist && hasConnectedSpotifyAccount()) {
        await controlSpotifyPlaybackViaWebApi(
          undefined,
          'pause',
          settings.spotifyDeviceName
        ).catch(() => ({ ok: false }));
      }
    }
    audioController.controlPlayback('stop');
  };

  const executeSpotifyPlaylistPiOnly = async (params: {
    uri: string;
    name?: string;
    coverUrl?: string;
    shuffle?: boolean;
  }): Promise<
    | { ok: true; via: 'soloist' | 'web_api' | 'preview'; deviceName: string; state: PlaybackState }
    | { ok: false; status: number; error: string }
  > => {
    const spotifyConnected = hasConnectedSpotifyAccount();
    const settings = store.getSettings();
    const current = audioController.getState();
    const safeCover = params.coverUrl?.startsWith('https://') ? params.coverUrl : undefined;

    if (current.source === 'radio') {
      audioController.controlPlayback('pause');
    }

    // 1. Primary path on Raspberry Pi: claim Pi ownership via Soloist transfer, then play playlist URI
    let soloistError: string | undefined;
    if (soloistClient.isReadyForControl()) {
      const transferAck = await soloistClient.transferWithAck();
      if (transferAck.ok) {
        await new Promise((r) => setTimeout(r, 300));
      }
      const playAck = await soloistClient.playPlaylistContextWithAck(params.uri);
      if (playAck.ok) {
        if (typeof params.shuffle === 'boolean') {
          setTimeout(() => {
            soloistClient.setShuffle(params.shuffle!);
          }, 300);
          if (spotifyConnected) {
            setTimeout(() => {
              void setSpotifyShuffleViaWebApi(
                undefined,
                params.shuffle!,
                settings.spotifyDeviceName
              ).catch(() => false);
            }, 600);
          }
        }
        const nextState = audioController.handleSpotifyEvent({
          event: 'playing',
          title: params.name || 'Spotify Playlist',
          artist: `Spotify Soloist · ${settings.spotifyDeviceName}`,
          album: params.uri,
          coverUrl: safeCover,
          shuffle: params.shuffle,
          contextUri: params.uri,
          contextName: params.name || undefined,
          resetQueue: true,
          queueSourceNote: 'Syncing playlist queue...',
        });
        scheduleSpotifySync([900, 2300, 4200]);
        return { ok: true, via: 'soloist', deviceName: settings.spotifyDeviceName, state: nextState };
      }
      soloistError = playAck.error;
    }

    // 2. Fallback path: Spotify Web API strictly targeting the Raspberry Pi BORIX receiver
    if (spotifyConnected) {
      try {
        const result = await playPlaylistViaSpotifyWebApi(
          undefined,
          params.uri,
          settings.spotifyDeviceName,
          {
            shuffle: params.shuffle,
            wakeUpReceiver: soloistClient.isReadyForControl()
              ? async () => {
                  const ack = await soloistClient.transferWithAck();
                  return ack.ok;
                }
              : undefined,
          }
        );
        const nextState = audioController.handleSpotifyEvent({
          event: 'playing',
          title: params.name || 'Spotify Playlist',
          artist: `Spotify · ${result.deviceName}`,
          album: params.uri,
          coverUrl: safeCover,
          shuffle: params.shuffle,
          contextUri: params.uri,
          contextName: params.name || undefined,
          resetQueue: true,
          queueSourceNote: 'Syncing playlist queue...',
        });
        scheduleSpotifySync([900, 2300, 4200]);
        return { ok: true, via: 'web_api', deviceName: result.deviceName, state: nextState };
      } catch (err) {
        const solStatus = soloistClient.getStatus();
        let detailedError: string;
        if (solStatus.connected && !solStatus.authenticated) {
          detailedError = `Spotify Soloist is running on your Raspberry Pi, but it is not paired to your Spotify account yet. Open the Spotify app on your phone or computer (on the same Wi-Fi) and select "${settings.spotifyDeviceName}" under Connect to a device once to pair it.`;
        } else if (!solStatus.connected) {
          detailedError = `Spotify Soloist is not connected (${solStatus.wsUrl}) and "${settings.spotifyDeviceName}" was not found in Spotify Connect. Check that the borix-soloist container is running on your Raspberry Pi.`;
        } else if (soloistError) {
          detailedError = `Spotify Soloist could not start playback (${soloistError}), and "${settings.spotifyDeviceName}" was not found in Spotify Connect.`;
        } else {
          detailedError =
            err instanceof Error
              ? err.message
              : `Could not start Spotify playback on Raspberry Pi "${settings.spotifyDeviceName}".`;
        }
        return { ok: false, status: 400, error: detailedError };
      }
    }

    // 3. Browser preview fallback when running without Pi ALSA/Soloist/OAuth
    if (current.driverMode === 'browser') {
      const nextState = audioController.handleSpotifyEvent({
        event: 'playing',
        title: params.name || 'Spotify Playlist',
        artist: `Preview · ${settings.spotifyDeviceName}`,
        album: params.uri,
        coverUrl: safeCover,
        shuffle: params.shuffle,
        contextUri: params.uri,
        contextName: params.name || undefined,
        positionMs: 0,
        durationMs: 220_000,
        syncedAt: Date.now(),
        resetQueue: true,
        queueSourceNote: 'Preview Spotify queue',
      });
      return { ok: true, via: 'preview', deviceName: settings.spotifyDeviceName, state: nextState };
    }

    const solStatus = soloistClient.getStatus();
    return {
      ok: false,
      status: 503,
      error:
        solStatus.connected && !solStatus.authenticated
          ? `Spotify Soloist is running on your Raspberry Pi, but it is not paired yet. Open Spotify on your phone or computer (same Wi-Fi) and select "${settings.spotifyDeviceName}" under Connect to a device once.`
          : soloistError ||
            `Spotify Soloist is not connected (${solStatus.wsUrl}). Check that the borix-soloist container is running on your Raspberry Pi.`,
    };
  };

  // Configure and start the scheduled automation engine
  scheduleEngine.configure({
    playStation: async (stationId) => {
      await executeStationSwitch(stationId);
    },
    playPlaylist: async (options) => {
      const result = await executeSpotifyPlaylistPiOnly(options);
      if (!result.ok) {
        throw new Error(result.error);
      }
    },
    stopAll: async () => {
      await executeStopAllPlayback();
    },
    setVolume: (volume, muted, syncExternal = true) => {
      executeVolumeChange(volume, muted, syncExternal);
    },
    getPlaybackState: () => audioController.getState(),
    broadcast: (eventName, payload) => {
      audioController.broadcast(eventName, payload);
    },
  });
  scheduleEngine.start();

  app.post('/api/playback/play', requirePlaybackPerm, async (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const stationId = sanitizeText(req.body?.stationId, 80);
    const qualityRaw = req.body?.quality;
    const quality: StreamQuality | undefined =
      qualityRaw === 'flac' || qualityRaw === 'aac' ? qualityRaw : undefined;

    if (!stationId) {
      res.status(400).json({ error: 'stationId is required.' });
      return;
    }

    try {
      const next = await executeStationSwitch(stationId, quality);
      res.json({ state: next });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Station not found.' });
    }
  });

  app.post('/api/playback/control', requirePlaybackPerm, async (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const action = req.body?.action;
    if (
      action !== 'pause' &&
      action !== 'resume' &&
      action !== 'stop' &&
      action !== 'next' &&
      action !== 'prev'
    ) {
      res.status(400).json({ error: 'Invalid playback control action.' });
      return;
    }

    const current = audioController.getState();
    const settings = store.getSettings();

    if (current.source === 'spotify') {
      const isBrowserPreviewOnly =
        current.driverMode === 'browser' &&
        !soloistClient.isReadyForControl() &&
        !hasConnectedSpotifyAccount();

      if (!isBrowserPreviewOnly) {
        let dispatched = false;
        let lastError: string | undefined;

        if (soloistClient.isReadyForControl()) {
          if (action === 'resume' && !soloistClient.getStatus().isActive) {
            await soloistClient.transferWithAck();
            await new Promise((r) => setTimeout(r, 200));
          }
          const ack =
            action === 'pause' || action === 'stop'
              ? await soloistClient.pauseWithAck()
              : action === 'resume'
                ? await soloistClient.resumeWithAck()
                : action === 'next'
                  ? await soloistClient.nextWithAck()
                  : await soloistClient.previousWithAck();
          if (ack.ok) {
            dispatched = true;
          } else {
            lastError = ack.error;
          }
        }

        if (
          (!dispatched || action === 'stop') &&
          hasConnectedSpotifyAccount() &&
          isTrustedRequestOrigin(req)
        ) {
          const webAction = action === 'stop' ? 'pause' : action;
          const webRes = await controlSpotifyPlaybackViaWebApi(
            undefined,
            webAction,
            settings.spotifyDeviceName
          ).catch((err) => ({
            ok: false,
            error: err instanceof Error ? err.message : 'Spotify Web API control failed.',
          }));
          if (webRes.ok) {
            dispatched = true;
          } else if (!dispatched) {
            lastError = webRes.error || lastError;
          }
        }

        if (!dispatched && action !== 'stop') {
          res.status(503).json({
            error:
              lastError ||
              `Could not control Spotify on Raspberry Pi "${settings.spotifyDeviceName}". Ensure Spotify Soloist is running and signed in on your Raspberry Pi.`,
          });
          return;
        }
      }

      if (action === 'stop') {
        clearScheduledSpotifySyncs();
      }
    }

    const next = audioController.controlPlayback(action);
    if (
      next.source === 'spotify' &&
      (action === 'next' || action === 'prev' || action === 'resume' || action === 'pause')
    ) {
      scheduleSpotifySync([750, 2000]);
    }
    res.json({ state: next });
  });

  app.post('/api/playback/volume', requireVolumePerm, (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const volume = typeof req.body?.volume === 'number' ? req.body.volume : undefined;
    const muted = typeof req.body?.muted === 'boolean' ? req.body.muted : undefined;
    if (volume === undefined && muted === undefined) {
      res.status(400).json({ error: 'Provide volume or muted flag.' });
      return;
    }
    const next = executeVolumeChange(volume, muted, isTrustedRequestOrigin(req));
    res.json({ state: next });
  });

  app.post('/api/playback/quality', requirePlaybackPerm, (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const quality = req.body?.quality;
    if (quality !== 'aac' && quality !== 'flac') {
      res.status(400).json({ error: 'Quality must be aac or flac.' });
      return;
    }
    const next = audioController.setQuality(quality);
    res.json({ state: next });
  });

  // ---------------------------------------------------------------------------
  // Spotify OAuth 2.0 (Admin Credential Overrides + Popup Flow)
  // ---------------------------------------------------------------------------
  app.get('/api/spotify/oauth/config', requireAdminAuth, (_req: Request, res: Response) => {
    res.json({
      config: getSpotifyOAuthConfigPublic(),
      spotifyOAuth: getSpotifyOAuthStatus(),
    });
  });

  app.put('/api/spotify/oauth/config', requireAdminAuth, (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const existing = store.getSpotifyOAuthConfig();
    const rawClientId = req.body?.clientId;
    const rawClientSecret = req.body?.clientSecret;
    const rawRedirectUrl = req.body?.redirectUrl;
    const clearClientSecret = req.body?.clearClientSecret === true;

    let nextClientId = existing?.clientId ?? '';
    if (typeof rawClientId === 'string') {
      const trimmedId = rawClientId.trim();
      if (trimmedId.length > 128) {
        res.status(400).json({ error: 'Spotify Client ID is too long (max 128 characters).' });
        return;
      }
      if (trimmedId.length > 0 && /[\s\u0000-\u001f]/.test(trimmedId)) {
        res.status(400).json({ error: 'Spotify Client ID cannot contain spaces or control characters.' });
        return;
      }
      nextClientId = trimmedId;
    }

    let nextClientSecretEnc = existing?.clientSecretEnc ?? null;
    if (clearClientSecret) {
      nextClientSecretEnc = null;
    } else if (typeof rawClientSecret === 'string') {
      const trimmedSecret = rawClientSecret.trim();
      if (trimmedSecret.length > 0) {
        if (trimmedSecret.length > 256) {
          res.status(400).json({ error: 'Spotify Client Secret is too long (max 256 characters).' });
          return;
        }
        if (/[\s\u0000-\u001f]/.test(trimmedSecret)) {
          res.status(400).json({
            error: 'Spotify Client Secret cannot contain spaces or control characters.',
          });
          return;
        }
        nextClientSecretEnc = encryptSecret(trimmedSecret);
      }
    }

    let nextRedirectUrl = existing?.redirectUrl ?? '';
    if (typeof rawRedirectUrl === 'string') {
      const validation = validateAndNormalizeRedirectUrl(rawRedirectUrl);
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }
      nextRedirectUrl = validation.redirectUrl;
    }

    store.setSpotifyOAuthConfig({
      clientId: nextClientId,
      clientSecretEnc: nextClientSecretEnc,
      redirectUrl: nextRedirectUrl,
      updatedAt: new Date().toISOString(),
    });

    const nextStatus = getSpotifyOAuthStatus();
    audioController.broadcast('spotifyOAuth', nextStatus);
    res.json({
      ok: true,
      config: getSpotifyOAuthConfigPublic(),
      spotifyOAuth: nextStatus,
    });
  });

  app.delete('/api/spotify/oauth/config', requireAdminAuth, (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    store.clearSpotifyOAuthConfig();
    const nextStatus = getSpotifyOAuthStatus();
    audioController.broadcast('spotifyOAuth', nextStatus);
    res.json({
      ok: true,
      config: getSpotifyOAuthConfigPublic(),
      spotifyOAuth: nextStatus,
    });
  });

  app.get('/api/spotify/oauth/url', requireAdminAuth, (_req: Request, res: Response) => {
    const creds = getEffectiveSpotifyCredentials('/auth/callback');
    if (!creds.clientId || !creds.clientSecret || !isSpotifyOAuthConfigured()) {
      res.status(400).json({
        error:
          'Spotify Client ID and Client Secret are not configured. Enter them in Back-Office > Spotify or in your server .env file.',
      });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: creds.redirectUri,
      response_type: 'code',
      scope: SPOTIFY_SCOPES,
      state,
      show_dialog: 'true',
    });

    res.json({ url: `${SPOTIFY_AUTHORIZE_URL}?${params.toString()}` });
  });

  // Register BOTH /auth/callback and /auth/callback/ per OAuth specification
  app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokenResp = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: getSpotifyBasicAuthHeader(),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      };

      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const profile = await fetchSpotifyProfile(tokenData.access_token);
      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSpotifySession(sessionId, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresInSeconds: tokenData.expires_in ?? 3600,
        displayName: profile.displayName,
        product: profile.product,
      });

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      audioController.broadcast('spotifyOAuth', getSpotifyOAuthStatus());
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('[BORIX] Spotify OAuth callback error:', err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'Spotify token exchange failed'));
    }
  });

  app.get('/api/spotify/oauth/status', requireListenerAuth, (_req: Request, res: Response) => {
    res.json(getSpotifyOAuthStatus());
  });

  app.post('/api/spotify/oauth/logout', requireAdminAuth, (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSpotifySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    const nextStatus = getSpotifyOAuthStatus();
    audioController.broadcast('spotifyOAuth', nextStatus);
    res.json({ ok: true, spotifyOAuth: nextStatus });
  });

  app.get('/api/spotify/oauth/playlists', requireListenerAuth, async (_req: Request, res: Response) => {
    try {
      const playlists = await fetchUserSpotifyPlaylists();
      res.json({ playlists });
    } catch (err) {
      if (!hasConnectedSpotifyAccount()) {
        audioController.broadcast('spotifyOAuth', getSpotifyOAuthStatus());
      }
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Unable to load Spotify playlists.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Spotify Soloist Status, Playlist Playback & Curated Presets
  // ---------------------------------------------------------------------------
  app.get('/api/spotify/soloist/status', requireListenerAuth, (_req: Request, res: Response) => {
    res.json({ soloist: soloistClient.getStatus() });
  });

  app.post('/api/spotify/playlists/play', requireSpotifyPerm, async (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const spotifyConnected = hasConnectedSpotifyAccount();
    if (spotifyConnected && !isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rawUri = sanitizeText(req.body?.uri, 256);
    const playlistName = sanitizeText(req.body?.name, 120);
    const coverUrl = sanitizeText(req.body?.coverUrl, 512);
    const requestedShuffle =
      typeof req.body?.shuffle === 'boolean' ? req.body.shuffle : undefined;
    const uriCheck = normalizeSpotifyUri(rawUri);
    if (!uriCheck.ok) {
      res.status(400).json({ error: uriCheck.error });
      return;
    }

    const callerSession = getValidSession(extractSessionToken(req));
    const isAdminCaller = callerSession?.role === 'admin';
    if (!isAdminCaller) {
      const isSavedOrPinned = store.getSpotifyPlaylists().some((p) => p.uri === uriCheck.uri);
      if (!isSavedOrPinned) {
        res.status(403).json({
          error: 'Sign in as Admin to play playlists outside Saved & Pinned Playlists.',
        });
        return;
      }
    }

    const result = await executeSpotifyPlaylistPiOnly({
      uri: uriCheck.uri,
      name: playlistName || undefined,
      coverUrl: coverUrl || undefined,
      shuffle: requestedShuffle,
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json(result);
  });

  app.post('/api/spotify/shuffle', requireSpotifyPerm, async (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const spotifyConnected = hasConnectedSpotifyAccount();
    if (spotifyConnected && !isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled boolean is required.' });
      return;
    }

    const enabled = req.body.enabled;
    const settings = store.getSettings();
    let dispatched = false;

    if (soloistClient.isReadyForControl()) {
      const ack = await soloistClient.setShuffleWithAck(enabled);
      if (ack.ok) dispatched = true;
    }

    if (spotifyConnected) {
      const webOk = await setSpotifyShuffleViaWebApi(
        undefined,
        enabled,
        settings.spotifyDeviceName
      ).catch(() => false);
      if (webOk) dispatched = true;
    }

    const next = audioController.setSpotifyShuffle(enabled);
    if (next.source === 'spotify') {
      scheduleSpotifySync([900, 2200]);
    }
    res.json({ ok: true, dispatched, state: next });
  });

  // Server-authoritative Spotify reshuffle quota auto-renewal timer
  let reshuffleResetTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReshuffleRenewalTimer = () => {
    if (reshuffleResetTimer) {
      clearTimeout(reshuffleResetTimer);
      reshuffleResetTimer = null;
    }
    const snapshot = store.getReshuffleQuotaSnapshot();
    if (snapshot.resetsAt === null) return;
    const delayMs = Math.max(250, snapshot.resetsAt - Date.now() + 100);
    reshuffleResetTimer = setTimeout(() => {
      reshuffleResetTimer = null;
      const fresh = store.getReshuffleQuotaSnapshot();
      audioController.broadcast('reshuffleQuota', fresh);
      if (fresh.resetsAt !== null) {
        scheduleReshuffleRenewalTimer();
      }
    }, Math.min(delayMs, 24 * 60 * 60 * 1000));
    reshuffleResetTimer.unref?.();
  };
  scheduleReshuffleRenewalTimer();

  app.post('/api/spotify/reshuffle', requireSpotifyPerm, async (req: Request, res: Response) => {
    if (!enforceScheduleUnlocked(req, res)) return;
    const spotifyConnected = hasConnectedSpotifyAccount();
    if (spotifyConnected && !isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const current = audioController.getState();
    if (current.source !== 'spotify') {
      res.status(400).json({ error: 'Start a Spotify playlist before reshuffling the queue.' });
      return;
    }

    const callerSession = getValidSession(extractSessionToken(req));
    const isAdmin = callerSession?.role === 'admin';

    const preQuota = store.getReshuffleQuotaSnapshot();
    if (!isAdmin && preQuota.remaining <= 0) {
      const waitMins = preQuota.resetsAt
        ? Math.max(1, Math.ceil((preQuota.resetsAt - Date.now()) / 60_000))
        : preQuota.windowMinutes;
      res.status(429).json({
        error: `Reshuffle limit reached. Reshuffles auto-renew in about ${waitMins} min.`,
        reshuffleQuota: preQuota,
      });
      return;
    }

    const settings = store.getSettings();
    let dispatched = false;
    let nextState = current;

    if (current.driverMode === 'browser' && !soloistClient.isReadyForControl() && !spotifyConnected) {
      nextState = audioController.shufflePreviewQueue();
      dispatched = true;
    } else {
      const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      if (soloistClient.isReadyForControl()) {
        const offAck = await soloistClient.setShuffleWithAck(false);
        await sleepMs(300);
        const onAck = await soloistClient.setShuffleWithAck(true);
        if (onAck.ok || offAck.ok) dispatched = true;
      }

      if (!dispatched && spotifyConnected) {
        await setSpotifyShuffleViaWebApi(undefined, false, settings.spotifyDeviceName).catch(
          () => false
        );
        await sleepMs(300);
        const webOn = await setSpotifyShuffleViaWebApi(
          undefined,
          true,
          settings.spotifyDeviceName
        ).catch(() => false);
        if (webOn) dispatched = true;
      }

      if (!dispatched) {
        res.status(503).json({
          error: `Could not reach Spotify receiver "${settings.spotifyDeviceName}" to reshuffle the queue.`,
          reshuffleQuota: store.getReshuffleQuotaSnapshot(),
        });
        return;
      }

      nextState = audioController.setSpotifyShuffle(true);
      scheduleSpotifySync([650, 1800, 3200]);
    }

    let finalQuota = store.getReshuffleQuotaSnapshot();
    if (!isAdmin) {
      const consumed = store.consumeReshuffleQuota();
      if (!consumed.allowed) {
        // Race safety if another listener grabbed the last slot concurrently
        res.status(429).json({
          error: 'Reshuffle limit reached while processing request.',
          reshuffleQuota: consumed.quota,
        });
        return;
      }
      finalQuota = consumed.quota;
      audioController.broadcast('reshuffleQuota', finalQuota);
      scheduleReshuffleRenewalTimer();
    }

    res.json({
      ok: true,
      dispatched,
      unlimited: isAdmin,
      state: nextState,
      reshuffleQuota: finalQuota,
    });
  });

  app.get('/api/spotify/queue', requireListenerAuth, async (_req: Request, res: Response) => {
    const current = audioController.getState();

    if (!hasConnectedSpotifyAccount()) {
      if (soloistClient.isReadyForControl()) {
        soloistClient.requestQueue();
      }
      res.json({
        connected: false,
        queue: current.queue,
        history: current.history,
        note:
          current.driverMode === 'browser' && current.queue.length > 0
            ? current.queueSourceNote || 'Preview Spotify queue'
            : 'Connect your Spotify account in Back-Office → Spotify to view the live playlist Up Next queue.',
        state: current,
      });
      return;
    }

    try {
      const data = await fetchSpotifyQueueViaWebApi(undefined, {
        expectedContextUri: current.spotify.contextUri,
      });

      // Avoid flashing songs from the previous playlist while Spotify finishes switching contexts
      if (data.contextMismatch) {
        res.json({
          connected: true,
          syncing: true,
          queue: current.queue,
          history: current.history,
          shuffle: current.spotify.shuffle,
          note: 'Syncing active playlist queue...',
          state: current,
        });
        return;
      }

      const next = audioController.setSpotifyQueue(data.queue, {
        shuffle: data.shuffle,
        note: data.filteredToPlaylist
          ? data.queue.length > 0
            ? 'Current playlist Up Next'
            : 'End of current playlist queue'
          : data.queue.length > 0
            ? 'Live Spotify queue'
            : 'Spotify queue is empty',
        currentTrack: data.currentlyPlaying,
        contextUri: data.contextUri,
        isPlaying: data.isPlaying,
        progress: data.progress,
      });
      res.json({
        connected: true,
        queue: next.queue,
        history: next.history,
        shuffle: next.spotify.shuffle,
        note: next.queueSourceNote,
        state: next,
      });
    } catch (err) {
      const stillConnected = hasConnectedSpotifyAccount();
      if (!stillConnected) {
        audioController.broadcast('spotifyOAuth', getSpotifyOAuthStatus());
      }
      res.status(200).json({
        connected: stillConnected,
        queue: current.queue,
        history: current.history,
        note:
          err instanceof Error
            ? err.message
            : 'Unable to refresh Spotify queue right now.',
        state: current,
      });
    }
  });

  app.post('/api/spotify/favorites/toggle', requireAdminAuth, (req: Request, res: Response) => {
    const rawUri = sanitizeText(req.body?.uri, 256);
    const name = sanitizeText(req.body?.name, 80);
    const description = sanitizeText(req.body?.description, 200);
    const rawCover = sanitizeText(req.body?.coverUrl, 512);
    const source =
      req.body?.source === 'backoffice' ? 'backoffice' : 'spotify_library';

    const uriCheck = normalizeSpotifyUri(rawUri);
    if (!uriCheck.ok) {
      res.status(400).json({ error: uriCheck.error });
      return;
    }

    let coverUrl: string | undefined;
    if (rawCover) {
      const coverCheck = validateExternalHttpUrl(rawCover);
      if (!coverCheck.ok) {
        res.status(400).json({ error: `Cover image URL: ${coverCheck.error}` });
        return;
      }
      coverUrl = coverCheck.url;
    }

    const result = store.toggleSpotifyPlaylistFavoriteByUri({
      id: `sp-${crypto.randomBytes(5).toString('hex')}`,
      uri: uriCheck.uri,
      name: name || 'Spotify Playlist',
      description,
      coverUrl,
      source,
    });

    audioController.broadcast('spotifyPlaylists', result.spotifyPlaylists);
    res.json(result);
  });

  app.post('/api/spotify/presets', requireAdminAuth, (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const description = sanitizeText(req.body?.description, 200);
    const rawUri = sanitizeText(req.body?.uri, 256);
    const rawCover = sanitizeText(req.body?.coverUrl, 512);
    const favorite = typeof req.body?.favorite === 'boolean' ? req.body.favorite : true;

    if (!name) {
      res.status(400).json({ error: 'Playlist name is required.' });
      return;
    }

    const uriCheck = normalizeSpotifyUri(rawUri);
    if (!uriCheck.ok) {
      res.status(400).json({ error: uriCheck.error });
      return;
    }

    let coverUrl: string | undefined;
    if (rawCover) {
      const coverCheck = validateExternalHttpUrl(rawCover);
      if (!coverCheck.ok) {
        res.status(400).json({ error: `Cover image URL: ${coverCheck.error}` });
        return;
      }
      coverUrl = coverCheck.url;
    }

    const created = store.addSpotifyPlaylist({
      id: `sp-${crypto.randomBytes(5).toString('hex')}`,
      name,
      uri: uriCheck.uri,
      description,
      coverUrl,
      favorite,
      source: 'backoffice',
    });

    const spotifyPlaylists = store.getSpotifyPlaylists();
    audioController.broadcast('spotifyPlaylists', spotifyPlaylists);
    res.status(201).json({ preset: created, spotifyPlaylists });
  });

  app.put('/api/spotify/presets/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const patch: Partial<{
      name: string;
      description: string;
      coverUrl: string | undefined;
      favorite: boolean;
    }> = {};

    if (typeof req.body?.favorite === 'boolean') {
      patch.favorite = req.body.favorite;
    }
    if (typeof req.body?.name === 'string') {
      const cleaned = sanitizeText(req.body.name, 80);
      if (!cleaned) {
        res.status(400).json({ error: 'Playlist name cannot be empty.' });
        return;
      }
      patch.name = cleaned;
    }
    if (typeof req.body?.description === 'string') {
      patch.description = sanitizeText(req.body.description, 200);
    }
    if (req.body?.coverUrl !== undefined) {
      const rawCover = sanitizeText(req.body.coverUrl, 512);
      if (rawCover) {
        const coverCheck = validateExternalHttpUrl(rawCover);
        if (!coverCheck.ok) {
          res.status(400).json({ error: `Cover image URL: ${coverCheck.error}` });
          return;
        }
        patch.coverUrl = coverCheck.url;
      } else {
        patch.coverUrl = undefined;
      }
    }

    const updated = store.updateSpotifyPlaylist(id, patch);
    if (!updated) {
      res.status(404).json({ error: 'Playlist preset not found.' });
      return;
    }

    const spotifyPlaylists = store.getSpotifyPlaylists();
    audioController.broadcast('spotifyPlaylists', spotifyPlaylists);
    res.json({ preset: updated, spotifyPlaylists });
  });

  app.delete('/api/spotify/presets/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const deleted = store.deleteSpotifyPlaylist(id);
    if (!deleted) {
      res.status(404).json({ error: 'Playlist preset not found.' });
      return;
    }
    const spotifyPlaylists = store.getSpotifyPlaylists();
    audioController.broadcast('spotifyPlaylists', spotifyPlaylists);
    res.json({ ok: true, spotifyPlaylists });
  });

  // ---------------------------------------------------------------------------
  // Spotify Connect Event Bridge (librespot --onevent hook)
  // ---------------------------------------------------------------------------
  app.post('/api/internal/spotify-event', (req: Request, res: Response) => {
    if (!validateSpotifyBridgeRequest(req)) {
      res.status(403).json({ error: 'Invalid Spotify bridge token.' });
      return;
    }

    const event = sanitizeText(req.body?.event, 48);
    if (!event) {
      res.status(400).json({ error: 'event field is required.' });
      return;
    }

    const next = audioController.handleSpotifyEvent({
      event,
      artist: sanitizeText(req.body?.artist, 180) || undefined,
      title: sanitizeText(req.body?.title, 180) || undefined,
      album: sanitizeText(req.body?.album, 180) || undefined,
      coverUrl: sanitizeText(req.body?.coverUrl, 512) || undefined,
      volume: typeof req.body?.volume === 'number' ? req.body.volume : undefined,
      shuffle: typeof req.body?.shuffle === 'boolean' ? req.body.shuffle : undefined,
    });

    res.json({ ok: true, state: next });
  });

  // Interactive Spotify takeover test route (only when running in browser preview without Pi ALSA)
  app.post('/api/spotify/preview-event', requireListenerAuth, (req: Request, res: Response) => {
    if (audioController.getState().driverMode !== 'browser') {
      res.status(403).json({ error: 'Preview handover testing is disabled on hardware ALSA devices.' });
      return;
    }
    const action = sanitizeText(req.body?.action, 32);
    if (action === 'connect') {
      const next = audioController.handleSpotifyEvent({
        event: 'playing',
        artist: 'Khruangbin',
        title: 'Time (You and I)',
        album: 'Mordechai',
        shuffle: true,
        positionMs: 48_000,
        durationMs: 342_000,
        syncedAt: Date.now(),
        queue: [
          {
            id: 'preview-sp-2',
            title: "So We Won't Forget",
            artist: 'Khruangbin',
            album: 'Mordechai',
          },
          {
            id: 'preview-sp-3',
            title: 'Feels Like We Only Go Backwards',
            artist: 'Tame Impala',
            album: 'Lonerism',
          },
          {
            id: 'preview-sp-4',
            title: 'Redbone',
            artist: 'Childish Gambino',
            album: 'Awaken, My Love!',
          },
          {
            id: 'preview-sp-5',
            title: 'White Ferrari',
            artist: 'Frank Ocean',
            album: 'Blonde',
          },
        ],
        queueSourceNote: 'Preview Spotify queue',
      });
      res.json({ state: next });
      return;
    }
    if (action === 'pause') {
      const next = audioController.handleSpotifyEvent({ event: 'paused' });
      res.json({ state: next });
      return;
    }
    if (action === 'disconnect') {
      const next = audioController.handleSpotifyEvent({ event: 'session_disconnected' });
      res.json({ state: next });
      return;
    }
    res.status(400).json({ error: 'Invalid preview action.' });
  });

  // ---------------------------------------------------------------------------
  // Admin & User PIN Authentication + Admin Account 2FA + Trusted Devices
  // ---------------------------------------------------------------------------
  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.json(getAuthStatus(req));
  });

  // Legacy PIN-only setup is retired in favor of mandatory Admin account + 2FA setup
  app.post('/api/auth/setup', (_req: Request, res: Response) => {
    res.status(410).json({
      error:
        'Create your Admin username, password, and 2FA authenticator setup via Admin Sign In.',
    });
  });

  // First-time Admin Account claim (works on ANY device, locks itself once claimed)
  app.post('/api/auth/admin/setup', (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rateKey = getClientRateKey(req, 'admin_setup');
    const rateCheck = checkAuthRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many setup attempts. Try again in ${rateCheck.retryAfterSec}s.`,
      });
      return;
    }

    if (store.getAdminAccount()) {
      res.status(409).json({
        error: 'An Admin account already exists. Use Admin Sign In instead.',
      });
      return;
    }

    // Protect existing installs that already had a legacy Admin PIN configured
    const envPin = getEnvAdminPin();
    const storedHash = store.getAdminPinHash();
    if (envPin || storedHash) {
      const legacyPin = sanitizeText(req.body?.legacyPin, 32);
      const pinMatches = envPin
        ? timingSafeEqualText(legacyPin, envPin)
        : storedHash
          ? verifyPinHash(legacyPin, storedHash)
          : false;
      if (!legacyPin || !pinMatches) {
        recordAuthFailure(rateKey);
        res.status(401).json({
          error: 'Enter the existing Admin PIN to verify ownership before creating your Admin account.',
        });
        return;
      }
    }

    const username = sanitizeText(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!isValidUsername(username)) {
      res.status(400).json({
        error: 'Username must be 3 to 32 characters (letters, numbers, ., _, -).',
      });
      return;
    }

    if (!isValidPassword(password)) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    clearAuthFailures(rateKey);
    const account = store.upsertAdminAccount(username, hashPin(password));
    // Mandatory 2FA: grant only a restricted pending_2fa session until TOTP setup is verified
    const created = createSession('pending_2fa', account.username, undefined, null);
    res.status(201).json({
      token: created.token,
      requiresTotpSetup: true,
      auth: getAuthStatus(req, {
        role: 'pending_2fa',
        userLabel: account.username,
        expiresAt: created.expiresAt,
      }),
    });
  });

  // Universal Admin Sign In on ANY device (Username + Password + 2FA, or mandatory 2FA enrollment)
  app.post('/api/auth/admin/login', (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rateKey = getClientRateKey(req, 'admin_login');
    const rateCheck = checkAuthRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many failed Admin sign-in attempts. Try again in ${rateCheck.retryAfterSec}s.`,
      });
      return;
    }

    const account = store.getAdminAccount();
    if (!account) {
      res.status(400).json({
        error: 'No Admin account configured yet. Complete first-time Admin setup.',
        code: 'ADMIN_SETUP_REQUIRED',
      });
      return;
    }

    const username = sanitizeText(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = sanitizeText(req.body?.code, 32);

    const usernameMatches = timingSafeEqualText(
      username.toLowerCase(),
      account.username.toLowerCase()
    );
    const passwordMatches = verifyPinHash(password, account.passwordHash);
    if (!usernameMatches || !passwordMatches) {
      recordAuthFailure(rateKey);
      res.status(401).json({ error: 'Invalid Admin username or password.' });
      return;
    }

    // Mandatory 2FA on first login when an Admin account exists without 2FA enabled yet
    if (!account.totpEnabled || !account.totpSecretEnc) {
      clearAuthFailures(rateKey);
      const pending = createSession('pending_2fa', account.username, undefined, null);
      res.json({
        token: pending.token,
        requiresTotpSetup: true,
        usedRecoveryCode: false,
        auth: getAuthStatus(req, {
          role: 'pending_2fa',
          userLabel: account.username,
          expiresAt: pending.expiresAt,
        }),
      });
      return;
    }

    if (!code) {
      res.status(401).json({
        error: 'Enter your 6-digit authenticator code (or a single-use recovery code).',
      });
      return;
    }

    const secret = decryptSecret(account.totpSecretEnc);
    let secondFactorOk = false;
    let usedRecoveryCode = false;

    if (secret) {
      const check = verifyTotpCode(secret, code, account.lastUsedTotpStep);
      if (check.valid && check.step !== undefined) {
        secondFactorOk = true;
        store.setLastUsedTotpStep(check.step);
      }
    }

    if (!secondFactorOk && code.length >= 6) {
      const normalized = normalizeRecoveryCode(code);
      const matchIdx = account.recoveryCodeHashes.findIndex((h) => verifyPinHash(normalized, h));
      if (matchIdx !== -1) {
        secondFactorOk = true;
        usedRecoveryCode = true;
        const remaining = account.recoveryCodeHashes.filter((_, idx) => idx !== matchIdx);
        store.setRecoveryCodeHashes(remaining);
      }
    }

    if (!secondFactorOk) {
      recordAuthFailure(rateKey);
      res.status(401).json({
        error: 'Invalid 6-digit authenticator code or recovery code.',
      });
      return;
    }

    clearAuthFailures(rateKey);
    const trustedDevice = resolveTrustedDevice(req);
    const session = createSession('admin', account.username, undefined, trustedDevice?.id ?? null);
    res.json({
      token: session.token,
      requiresTotpSetup: false,
      usedRecoveryCode,
      auth: getAuthStatus(req, {
        role: 'admin',
        userLabel: account.username,
        expiresAt: session.expiresAt,
      }),
    });
  });

  // Listener PIN Sign In — STRICTLY restricted to authorized devices
  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rateKey = getClientRateKey(req, 'pin_login');
    const rateCheck = checkAuthRateLimit(rateKey, 15, 15 * 60 * 1000);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many failed PIN attempts. Try again in ${rateCheck.retryAfterSec}s.`,
      });
      return;
    }

    const trustedDevice = resolveTrustedDevice(req);
    if (!trustedDevice) {
      res.status(403).json({
        error:
          'This device is not authorized for PIN login. An Admin must sign in and authorize this device first.',
      });
      return;
    }

    const pin = sanitizeText(req.body?.pin, 32);
    const userPins = store.getUserPinsWithHashes();
    if (userPins.length === 0) {
      res.status(400).json({
        error: 'No listener PINs are configured yet. Use Admin Sign In or add a User PIN in Back-Office.',
      });
      return;
    }

    const matchedUser = userPins.find((u) => verifyPinHash(pin, u.pinHash));
    if (matchedUser) {
      clearAuthFailures(rateKey);
      const session = createSession('user', matchedUser.label, matchedUser.id, trustedDevice.id);
      issueListenerSessionCookie(req, res, session.token, session.expiresAt);
      res.json({
        token: session.token,
        auth: getAuthStatus(req, {
          role: 'user',
          userId: matchedUser.id,
          userLabel: matchedUser.label,
          expiresAt: session.expiresAt,
        }),
      });
      return;
    }

    recordAuthFailure(rateKey);
    res.status(401).json({
      error: 'Incorrect listener PIN. Administrators must use Admin Sign In with username, password, and 2FA.',
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractSessionToken(req);
    revokeSessionToken(token);
    clearListenerSessionCookie(req, res);
    res.json({ ok: true, auth: getAuthStatus(req, null) });
  });

  app.post('/api/auth/change-pin', requireAdminAuth, (req: Request, res: Response) => {
    if (getEnvAdminPin()) {
      res.status(400).json({
        error: 'Admin PIN is managed by BORIX_ADMIN_PIN in your Docker environment.',
      });
      return;
    }

    const currentPin = sanitizeText(req.body?.currentPin, 16);
    const newPin = sanitizeText(req.body?.newPin, 16);
    const storedHash = store.getAdminPinHash();

    if (!storedHash || !verifyPinHash(currentPin, storedHash)) {
      res.status(401).json({ error: 'Current PIN is incorrect.' });
      return;
    }

    if (!isValidPinFormat(newPin)) {
      res.status(400).json({ error: 'New PIN must be 4 to 8 numeric digits.' });
      return;
    }

    const collidesWithUser = store
      .getUserPinsWithHashes()
      .some((u) => verifyPinHash(newPin, u.pinHash));
    if (collidesWithUser) {
      res.status(409).json({
        error: 'That PIN is already assigned to a listener User PIN. Choose a unique Admin PIN.',
      });
      return;
    }

    store.setAdminPinHash(hashPin(newPin));
    revokeSessionsByRole('admin');
    const trustedDevice = resolveTrustedDevice(req);
    const adminAccount = store.getAdminAccount();
    const freshSession = createSession(
      'admin',
      adminAccount?.username || 'Admin',
      undefined,
      trustedDevice?.id ?? null
    );
    res.json({ ok: true, token: freshSession.token });
  });

  // ---------------------------------------------------------------------------
  // Admin Account, Authenticator App TOTP 2FA & Trusted Device Enrollment
  // ---------------------------------------------------------------------------
  app.post('/api/auth/admin-account', requireAdminAuth, (req: Request, res: Response) => {
    const username = sanitizeText(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const currentPassword =
      typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

    if (!isValidUsername(username)) {
      res.status(400).json({
        error: 'Username must be 3 to 32 characters (letters, numbers, ., _, -).',
      });
      return;
    }

    if (!isValidPassword(password)) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    const existing = store.getAdminAccount();
    if (existing) {
      if (!verifyPinHash(currentPassword, existing.passwordHash)) {
        res.status(401).json({ error: 'Current Admin account password is incorrect.' });
        return;
      }
    }

    store.upsertAdminAccount(username, hashPin(password));
    res.json({
      ok: true,
      auth: getAuthStatus(req),
    });
  });

  app.post('/api/auth/2fa/enroll', requireAdminOrPending2fa, async (req: Request, res: Response) => {
    const account = store.getAdminAccount();
    if (!account) {
      res.status(400).json({
        error: 'Create your Admin account username and password first before enabling 2FA.',
      });
      return;
    }

    try {
      const secret = generateTotpSecret();
      store.setPendingTotpSecret(encryptSecret(secret));
      const otpauthUri = buildOtpAuthUri(account.username, secret, 'BORIX');
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 220,
        color: {
          dark: '#1C1917',
          light: '#FFFFFF',
        },
      });

      res.json({
        qrDataUrl,
        manualSecret: secret,
        otpauthUri,
      });
    } catch (err) {
      console.error('[BORIX] 2FA QR enrollment failed:', err);
      res.status(500).json({ error: 'Could not generate authenticator QR code. Please try again.' });
    }
  });

  app.post('/api/auth/2fa/verify-setup', requireAdminOrPending2fa, (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const account = store.getAdminAccount();
    if (!account || !account.pendingTotpSecretEnc) {
      res.status(400).json({ error: 'No pending 2FA enrollment found. Start 2FA setup first.' });
      return;
    }

    const secret = decryptSecret(account.pendingTotpSecretEnc);
    if (!secret) {
      res.status(500).json({ error: 'Could not read pending 2FA secret. Restart enrollment.' });
      return;
    }

    const code = sanitizeText(req.body?.code, 16);
    const authorizeDevice = req.body?.authorizeDevice !== false;
    const deviceLabel =
      sanitizeText(req.body?.deviceLabel, 60) ||
      parseDevicePlatform(req.headers['user-agent']);
    const verified = verifyTotpCode(secret, code, account.lastUsedTotpStep);
    if (!verified.valid || verified.step === undefined) {
      res.status(401).json({
        error: 'Invalid 6-digit authenticator code. Check your device clock and try again.',
      });
      return;
    }

    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = recoveryCodes.map((c) => hashPin(normalizeRecoveryCode(c)));
    store.activateTotp(account.pendingTotpSecretEnc, recoveryHashes, verified.step);

    // Optionally authorize the current browser right away
    let currentDevice = resolveTrustedDevice(req);
    let issuedDevice: ReturnType<typeof issueTrustedDeviceCookie> | null = null;
    if (authorizeDevice && !currentDevice) {
      issuedDevice = issueTrustedDeviceCookie(req, res, deviceLabel);
    }

    // Upgrade a pending_2fa session to a full Admin session
    const callerToken = extractSessionToken(req);
    const callerSession = getValidSession(callerToken);
    let upgradedToken: string | null = callerToken;
    let upgradedExpiresAt: number | null = callerSession?.expiresAt ?? null;
    if (!callerSession || callerSession.role === 'pending_2fa') {
      if (callerToken) revokeSessionToken(callerToken);
      const adminSession = createSession(
        'admin',
        account.username,
        undefined,
        issuedDevice?.id ?? currentDevice?.id ?? null
      );
      upgradedToken = adminSession.token;
      upgradedExpiresAt = adminSession.expiresAt;
    }

    const authStatus = getAuthStatus(req, {
      role: 'admin',
      userLabel: account.username,
      expiresAt: upgradedExpiresAt,
    });
    const effectiveTrusted = Boolean(issuedDevice || currentDevice);
    res.json({
      ok: true,
      token: upgradedToken,
      recoveryCodes,
      device: issuedDevice || currentDevice,
      auth: {
        ...authStatus,
        deviceTrusted: effectiveTrusted,
        deviceId: issuedDevice?.id ?? currentDevice?.id ?? authStatus.deviceId,
        deviceLabel: issuedDevice?.label ?? currentDevice?.label ?? authStatus.deviceLabel,
        trustedDeviceCount: store.getTrustedDeviceCount(),
      },
      devices: store.getTrustedDevices(issuedDevice?.id ?? currentDevice?.id ?? null),
    });
  });

  app.post('/api/auth/2fa/recovery-codes', requireAdminAuth, (req: Request, res: Response) => {
    const account = store.getAdminAccount();
    if (!account || !account.totpEnabled || !account.totpSecretEnc) {
      res.status(400).json({ error: 'Authenticator 2FA is not enabled.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const totpCode = sanitizeText(req.body?.totpCode, 16);
    if (!verifyPinHash(password, account.passwordHash)) {
      res.status(401).json({ error: 'Admin password is incorrect.' });
      return;
    }

    const secret = decryptSecret(account.totpSecretEnc);
    if (!secret) {
      res.status(500).json({ error: 'Stored 2FA secret is unreadable.' });
      return;
    }

    const check = verifyTotpCode(secret, totpCode, account.lastUsedTotpStep);
    if (!check.valid || check.step === undefined) {
      res.status(401).json({ error: 'Invalid 6-digit authenticator code.' });
      return;
    }

    store.setLastUsedTotpStep(check.step);
    const recoveryCodes = generateRecoveryCodes(8);
    store.setRecoveryCodeHashes(recoveryCodes.map((c) => hashPin(normalizeRecoveryCode(c))));
    res.json({
      ok: true,
      recoveryCodes,
      recoveryCodesRemaining: recoveryCodes.length,
    });
  });

  app.post('/api/auth/2fa/disable', requireAdminAuth, (req: Request, res: Response) => {
    const account = store.getAdminAccount();
    if (!account || !account.totpEnabled || !account.totpSecretEnc) {
      res.status(400).json({ error: 'Authenticator 2FA is already disabled.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = sanitizeText(req.body?.code, 32);

    if (!verifyPinHash(password, account.passwordHash)) {
      res.status(401).json({ error: 'Admin password is incorrect.' });
      return;
    }

    const secret = decryptSecret(account.totpSecretEnc);
    let secondFactorOk = false;
    if (secret) {
      const check = verifyTotpCode(secret, code, account.lastUsedTotpStep);
      if (check.valid) secondFactorOk = true;
    }
    if (!secondFactorOk) {
      const normalized = normalizeRecoveryCode(code);
      secondFactorOk = account.recoveryCodeHashes.some((h) => verifyPinHash(normalized, h));
    }

    if (!secondFactorOk) {
      res.status(401).json({ error: 'Invalid 2FA or recovery code.' });
      return;
    }

    store.disableTotp();
    res.json({ ok: true, auth: getAuthStatus(req) });
  });

  // Public (rate-limited) endpoint to authorize a new device via Admin Account + 2FA
  app.post('/api/auth/device/authorize', (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rateKey = getClientRateKey(req, 'device_auth');
    const rateCheck = checkAuthRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: `Too many failed authorization attempts. Try again in ${rateCheck.retryAfterSec}s.`,
      });
      return;
    }

    const account = store.getAdminAccount();
    if (!account || !account.totpEnabled || !account.totpSecretEnc) {
      res.status(400).json({
        error: 'Admin Account and Authenticator 2FA have not been configured yet.',
      });
      return;
    }

    const username = sanitizeText(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = sanitizeText(req.body?.code, 32);
    const deviceLabel =
      sanitizeText(req.body?.deviceLabel, 60) ||
      parseDevicePlatform(req.headers['user-agent']);
    const signInAsAdmin = Boolean(req.body?.signInAsAdmin);

    const usernameMatches = timingSafeEqualText(
      username.toLowerCase(),
      account.username.toLowerCase()
    );
    const passwordMatches = verifyPinHash(password, account.passwordHash);
    if (!usernameMatches || !passwordMatches) {
      recordAuthFailure(rateKey);
      res.status(401).json({ error: 'Invalid Admin username or password.' });
      return;
    }

    const secret = decryptSecret(account.totpSecretEnc);
    let secondFactorOk = false;
    let usedRecoveryCode = false;

    if (secret) {
      const check = verifyTotpCode(secret, code, account.lastUsedTotpStep);
      if (check.valid && check.step !== undefined) {
        secondFactorOk = true;
        store.setLastUsedTotpStep(check.step);
      }
    }

    if (!secondFactorOk && code.length >= 6) {
      const normalized = normalizeRecoveryCode(code);
      const matchIdx = account.recoveryCodeHashes.findIndex((h) => verifyPinHash(normalized, h));
      if (matchIdx !== -1) {
        secondFactorOk = true;
        usedRecoveryCode = true;
        const remaining = account.recoveryCodeHashes.filter((_, idx) => idx !== matchIdx);
        store.setRecoveryCodeHashes(remaining);
      }
    }

    if (!secondFactorOk) {
      recordAuthFailure(rateKey);
      res.status(401).json({
        error: 'Invalid 6-digit authenticator code or recovery code.',
      });
      return;
    }

    clearAuthFailures(rateKey);
    const device = issueTrustedDeviceCookie(req, res, deviceLabel);

    let token: string | null = null;
    let adminExpiresAt: number | null = null;
    if (signInAsAdmin) {
      const adminSession = createSession('admin', account.username, undefined, device.id);
      token = adminSession.token;
      adminExpiresAt = adminSession.expiresAt;
    }

    const baseAuth = getAuthStatus(
      req,
      signInAsAdmin
        ? { role: 'admin', userLabel: account.username, expiresAt: adminExpiresAt }
        : undefined
    );

    res.json({
      ok: true,
      device,
      token,
      usedRecoveryCode,
      auth: {
        ...baseAuth,
        deviceTrusted: true,
        deviceId: device.id,
        deviceLabel: device.label,
        trustedDeviceCount: store.getTrustedDeviceCount(),
      },
    });
  });

  app.get('/api/auth/devices', requireAdminAuth, (req: Request, res: Response) => {
    const currentDevice = resolveTrustedDevice(req);
    const account = store.getAdminAccount();
    res.json({
      devices: store.getTrustedDevices(currentDevice?.id ?? null),
      requireDeviceAuth: true,
      hasAdminAccount: Boolean(account),
      adminUsername: account?.username ?? null,
      totpEnabled: Boolean(account?.totpEnabled),
      recoveryCodesRemaining: account ? account.recoveryCodeHashes.length : 0,
      pinSessionPolicy: store.getPinSessionPolicy(),
    });
  });

  app.post('/api/auth/devices/trust-current', requireAdminAuth, (req: Request, res: Response) => {
    if (!isTrustedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const label =
      sanitizeText(req.body?.label, 60) || parseDevicePlatform(req.headers['user-agent']);
    const existing = resolveTrustedDevice(req);
    if (existing) {
      res.json({
        ok: true,
        device: existing,
        devices: store.getTrustedDevices(existing.id),
      });
      return;
    }

    const device = issueTrustedDeviceCookie(req, res, label);
    res.status(201).json({
      ok: true,
      device,
      devices: store.getTrustedDevices(device.id),
    });
  });

  app.delete('/api/auth/devices/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const currentDevice = resolveTrustedDevice(req);
    const revoked = store.revokeTrustedDevice(id);
    if (!revoked) {
      res.status(404).json({ error: 'Trusted device not found.' });
      return;
    }

    revokeSessionsForDevice(id);
    if (currentDevice?.id === id) {
      res.clearCookie(DEVICE_TRUST_COOKIE_NAME, getCookieOptions(req));
      res.clearCookie(DEVICE_TRUST_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    }

    audioController.broadcast('deviceRevoked', { deviceId: id });
    res.json({
      ok: true,
      devices: store.getTrustedDevices(currentDevice?.id === id ? null : currentDevice?.id ?? null),
    });
  });

  // ---------------------------------------------------------------------------
  // Admin-Only User PINs & Access Policy (Hide Back-Office for Listeners)
  // ---------------------------------------------------------------------------
  app.get('/api/users', requireAdminAuth, (_req: Request, res: Response) => {
    res.json({
      users: store.getUserPins(),
      requirePinForListeners: store.getRequirePinForListeners(),
    });
  });

  const parseIncomingRoleAndPermissions = (
    body: unknown
  ): { role: UserRolePreset; permissions: UserPermissions } => {
    const obj = (body && typeof body === 'object' ? body : {}) as {
      role?: unknown;
      permissions?: unknown;
    };
    const rawRole = obj.role;
    const validPreset =
      rawRole === 'listener' || rawRole === 'guest' || rawRole === 'household' ? rawRole : null;
    if (obj.permissions && typeof obj.permissions === 'object') {
      const normalized = normalizeUserPermissions(obj.permissions);
      return { role: inferRolePreset(normalized), permissions: normalized };
    }
    if (validPreset) {
      return { role: validPreset, permissions: { ...ROLE_PRESET_PERMISSIONS[validPreset] } };
    }
    return { role: 'listener', permissions: { ...ROLE_PRESET_PERMISSIONS.listener } };
  };

  app.post('/api/users', requireAdminAuth, (req: Request, res: Response) => {
    const label = sanitizeText(req.body?.label, 40);
    const pin = sanitizeText(req.body?.pin, 16);

    if (!label) {
      res.status(400).json({ error: 'Please enter a name for this User PIN (e.g. Family or Living Room).' });
      return;
    }

    if (!isValidPinFormat(pin)) {
      res.status(400).json({ error: 'User PIN must be 4 to 8 numeric digits.' });
      return;
    }

    // Ensure User PIN does not collide with Admin PIN
    const envPin = getEnvAdminPin();
    const adminHash = store.getAdminPinHash();
    const matchesAdmin = envPin
      ? timingSafeEqualText(pin, envPin)
      : Boolean(adminHash && verifyPinHash(pin, adminHash));

    if (matchesAdmin) {
      res.status(409).json({
        error: 'User PIN cannot match the Admin PIN. Choose a separate PIN for listeners.',
      });
      return;
    }

    // Ensure User PIN does not collide with another User PIN
    const existingUsers = store.getUserPinsWithHashes();
    if (existingUsers.some((u) => verifyPinHash(pin, u.pinHash))) {
      res.status(409).json({
        error: 'That PIN is already assigned to another listener profile.',
      });
      return;
    }

    const { role, permissions } = parseIncomingRoleAndPermissions(req.body);
    const wasEmpty = existingUsers.length === 0;
    const created = store.addUserPin(
      `usr-${crypto.randomBytes(5).toString('hex')}`,
      label,
      hashPin(pin),
      role,
      permissions
    );

    // Automatically enable listener PIN gate when the very first User PIN is created
    if (wasEmpty) {
      store.setRequirePinForListeners(true);
    }

    const users = store.getUserPins();
    res.status(201).json({
      user: created,
      users,
      requirePinForListeners: store.getRequirePinForListeners(),
    });
  });

  app.put('/api/users/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const existing = store.getUserPinById(id);
    if (!existing) {
      res.status(404).json({ error: 'User PIN not found.' });
      return;
    }

    const rawLabel = req.body?.label !== undefined ? sanitizeText(req.body.label, 40) : existing.label;
    if (!rawLabel) {
      res.status(400).json({ error: 'Please enter a name for this User PIN.' });
      return;
    }

    const rawPin = typeof req.body?.pin === 'string' ? sanitizeText(req.body.pin, 16) : '';
    const changingPin = rawPin.length > 0;
    let nextPinHash: string | undefined;

    if (changingPin) {
      if (!isValidPinFormat(rawPin)) {
        res.status(400).json({ error: 'New PIN must be 4 to 8 numeric digits.' });
        return;
      }

      const envPin = getEnvAdminPin();
      const adminHash = store.getAdminPinHash();
      const matchesAdmin = envPin
        ? timingSafeEqualText(rawPin, envPin)
        : Boolean(adminHash && verifyPinHash(rawPin, adminHash));

      if (matchesAdmin) {
        res.status(409).json({
          error: 'User PIN cannot match the Admin PIN. Choose a separate PIN for listeners.',
        });
        return;
      }

      const collidesWithOther = store
        .getUserPinsWithHashes()
        .some((u) => u.id !== id && verifyPinHash(rawPin, u.pinHash));
      if (collidesWithOther) {
        res.status(409).json({
          error: 'That PIN is already assigned to another listener profile.',
        });
        return;
      }
      nextPinHash = hashPin(rawPin);
    }

    const hasRoleOrPermUpdate =
      req.body?.role !== undefined || (req.body?.permissions && typeof req.body.permissions === 'object');
    const resolved = hasRoleOrPermUpdate
      ? parseIncomingRoleAndPermissions({
          role: req.body?.role,
          permissions: req.body?.permissions,
        })
      : { role: existing.role, permissions: existing.permissions };

    const updated = store.updateUserPin(id, {
      label: rawLabel,
      role: resolved.role,
      permissions: resolved.permissions,
      ...(nextPinHash ? { pinHash: nextPinHash } : {}),
    });
    if (!updated) {
      res.status(404).json({ error: 'User PIN not found.' });
      return;
    }

    if (changingPin) {
      // Changing a PIN immediately signs out all devices using that PIN
      revokeSessionsForUser(id);
      audioController.broadcast('userRevoked', { userId: id, reason: 'pin_changed' });
    } else {
      if (rawLabel !== existing.label) {
        updateListenerSessionLabel(id, rawLabel);
      }
      audioController.broadcast('authUpdated', { userId: id, user: updated });
    }

    res.json({
      user: updated,
      users: store.getUserPins(),
      signedOutSessions: changingPin,
      requirePinForListeners: store.getRequirePinForListeners(),
    });
  });

  app.delete('/api/users/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const deleted = store.deleteUserPin(id);
    if (!deleted) {
      res.status(404).json({ error: 'User PIN not found.' });
      return;
    }
    revokeSessionsForUser(id);
    audioController.broadcast('userRevoked', { userId: id, reason: 'revoked' });
    const users = store.getUserPins();
    res.json({
      ok: true,
      users,
      requirePinForListeners: store.getRequirePinForListeners(),
    });
  });

  app.put('/api/auth/policy', requireAdminAuth, (req: Request, res: Response) => {
    let nextPolicy = store.getPinSessionPolicy();
    if (req.body?.pinSessionPolicy && typeof req.body.pinSessionPolicy === 'object') {
      const raw = req.body.pinSessionPolicy as { mode?: unknown; durationMinutes?: unknown };
      const mode = raw.mode === 'never' ? 'never' : 'duration';
      const rawMinutes = Number(raw.durationMinutes);
      if (mode === 'duration' && (!Number.isFinite(rawMinutes) || rawMinutes < 1 || rawMinutes > 525600)) {
        res.status(400).json({
          error: 'PIN session timeout must be between 1 minute and 365 days (525,600 minutes).',
        });
        return;
      }
      nextPolicy = store.setPinSessionPolicy({
        mode,
        durationMinutes: mode === 'never' ? nextPolicy.durationMinutes : Math.round(rawMinutes),
      });
      applyPinSessionPolicyToActiveSessions(nextPolicy);
    }

    res.json({
      requirePinForListeners: true,
      requireDeviceAuth: true,
      pinSessionPolicy: nextPolicy,
      auth: getAuthStatus(req),
    });
  });

  // ---------------------------------------------------------------------------
  // Back-Office Protected Station CRUD
  // ---------------------------------------------------------------------------
  app.post('/api/stations', requireAdminAuth, (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const frequency = sanitizeText(req.body?.frequency, 12) || '104.5';
    const genre = sanitizeText(req.body?.genre, 60) || 'Internet Radio';
    const description = sanitizeText(req.body?.description, 240);
    const favorite = Boolean(req.body?.favorite);

    if (!name) {
      res.status(400).json({ error: 'Station name is required.' });
      return;
    }

    const streamCheck = validateExternalHttpUrl(req.body?.streamUrl);
    if (!streamCheck.ok) {
      res.status(400).json({ error: `Primary stream URL: ${streamCheck.error}` });
      return;
    }

    let flacStreamUrl: string | undefined;
    if (req.body?.flacStreamUrl && String(req.body.flacStreamUrl).trim().length > 0) {
      const flacCheck = validateExternalHttpUrl(req.body.flacStreamUrl);
      if (!flacCheck.ok) {
        res.status(400).json({ error: `FLAC stream URL: ${flacCheck.error}` });
        return;
      }
      flacStreamUrl = flacCheck.url;
    }

    let homepageUrl: string | undefined;
    if (req.body?.homepageUrl && String(req.body.homepageUrl).trim().length > 0) {
      const homeCheck = validateExternalHttpUrl(req.body.homepageUrl);
      if (!homeCheck.ok) {
        res.status(400).json({ error: `Homepage URL: ${homeCheck.error}` });
        return;
      }
      homepageUrl = homeCheck.url;
    }

    let thumbnailUrl: string | undefined;
    if (req.body?.thumbnailUrl && String(req.body.thumbnailUrl).trim().length > 0) {
      const thumbCheck = validateExternalHttpUrl(req.body.thumbnailUrl);
      if (!thumbCheck.ok) {
        res.status(400).json({ error: `Thumbnail URL: ${thumbCheck.error}` });
        return;
      }
      thumbnailUrl = thumbCheck.url;
    }

    const rpChannelRaw = req.body?.rpChannel;
    const rpChannel =
      typeof rpChannelRaw === 'number' && Number.isInteger(rpChannelRaw) && rpChannelRaw >= 0 && rpChannelRaw <= 5
        ? rpChannelRaw
        : null;

    const created = store.addStation({
      id: `st-${crypto.randomBytes(5).toString('hex')}`,
      name,
      frequency,
      streamUrl: streamCheck.url,
      flacStreamUrl,
      genre,
      description,
      homepageUrl,
      thumbnailUrl,
      rpChannel,
      favorite,
    });

    const stations = store.getStations();
    audioController.broadcast('stations', stations);
    res.status(201).json({ station: created, stations });
  });

  app.put('/api/stations/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const existing = store.getStationById(id);
    if (!existing) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }

    const name = sanitizeText(req.body?.name ?? existing.name, 80);
    const frequency = sanitizeText(req.body?.frequency ?? existing.frequency, 12) || existing.frequency;
    const genre = sanitizeText(req.body?.genre ?? existing.genre, 60) || 'Internet Radio';
    const description = sanitizeText(req.body?.description ?? existing.description, 240);
    const favorite =
      typeof req.body?.favorite === 'boolean' ? req.body.favorite : existing.favorite;

    if (!name) {
      res.status(400).json({ error: 'Station name is required.' });
      return;
    }

    const streamCheck = validateExternalHttpUrl(req.body?.streamUrl ?? existing.streamUrl);
    if (!streamCheck.ok) {
      res.status(400).json({ error: `Primary stream URL: ${streamCheck.error}` });
      return;
    }

    let flacStreamUrl: string | undefined;
    const rawFlac = req.body?.flacStreamUrl !== undefined ? req.body.flacStreamUrl : existing.flacStreamUrl;
    if (rawFlac && String(rawFlac).trim().length > 0) {
      const flacCheck = validateExternalHttpUrl(String(rawFlac));
      if (!flacCheck.ok) {
        res.status(400).json({ error: `FLAC stream URL: ${flacCheck.error}` });
        return;
      }
      flacStreamUrl = flacCheck.url;
    }

    let homepageUrl: string | undefined;
    const rawHome = req.body?.homepageUrl !== undefined ? req.body.homepageUrl : existing.homepageUrl;
    if (rawHome && String(rawHome).trim().length > 0) {
      const homeCheck = validateExternalHttpUrl(String(rawHome));
      if (!homeCheck.ok) {
        res.status(400).json({ error: `Homepage URL: ${homeCheck.error}` });
        return;
      }
      homepageUrl = homeCheck.url;
    }

    let thumbnailUrl: string | undefined;
    const rawThumb = req.body?.thumbnailUrl !== undefined ? req.body.thumbnailUrl : existing.thumbnailUrl;
    if (rawThumb && String(rawThumb).trim().length > 0) {
      const thumbCheck = validateExternalHttpUrl(String(rawThumb));
      if (!thumbCheck.ok) {
        res.status(400).json({ error: `Thumbnail URL: ${thumbCheck.error}` });
        return;
      }
      thumbnailUrl = thumbCheck.url;
    }

    const rpChannelRaw = req.body?.rpChannel !== undefined ? req.body.rpChannel : existing.rpChannel;
    const rpChannel =
      typeof rpChannelRaw === 'number' && Number.isInteger(rpChannelRaw) && rpChannelRaw >= 0 && rpChannelRaw <= 5
        ? rpChannelRaw
        : null;

    const updated = store.updateStation(id, {
      name,
      frequency,
      streamUrl: streamCheck.url,
      flacStreamUrl,
      genre,
      description,
      homepageUrl,
      thumbnailUrl,
      rpChannel,
      favorite,
    });

    const stations = store.getStations();
    audioController.broadcast('stations', stations);
    res.json({ station: updated, stations });
  });

  app.delete('/api/stations/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const deleted = store.deleteStation(id);
    if (!deleted) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }

    if (audioController.getState().stationId === id) {
      audioController.controlPlayback('stop');
    }

    const stations = store.getStations();
    audioController.broadcast('stations', stations);
    res.json({ ok: true, stations });
  });

  app.post('/api/stations/reorder', requireAdminAuth, (req: Request, res: Response) => {
    const orderedIds = Array.isArray(req.body?.orderedIds)
      ? req.body.orderedIds.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    if (orderedIds.length === 0) {
      res.status(400).json({ error: 'orderedIds array is required.' });
      return;
    }
    const stations = store.reorderStations(orderedIds);
    audioController.broadcast('stations', stations);
    res.json({ stations });
  });

  app.post('/api/stations/reset-defaults', requireAdminAuth, (_req: Request, res: Response) => {
    const stations = store.resetDefaultStations();
    audioController.broadcast('stations', stations);
    res.json({ stations });
  });

  // ---------------------------------------------------------------------------
  // Back-Office Protected Audio Hardware & Receiver Settings
  // ---------------------------------------------------------------------------
  app.get('/api/audio/devices', requireAdminAuth, (_req: Request, res: Response) => {
    const devices = audioController.listAlsaDevices();
    const state = audioController.getState();
    res.json({
      driverMode: state.driverMode,
      activeAlsaDevice: state.activeAlsaDevice,
      devices,
    });
  });

  app.put('/api/settings', requireAdminAuth, (req: Request, res: Response) => {
    const current = store.getSettings();
    const patch: Partial<AudioSettings> = {};

    if (req.body?.outputMode !== undefined) {
      const mode = req.body.outputMode as OutputMode;
      if (mode !== 'headphone_jack' && mode !== 'usb_dac' && mode !== 'custom') {
        res.status(400).json({ error: 'Invalid audio output mode.' });
        return;
      }
      patch.outputMode = mode;
    }

    if (req.body?.customAlsaDevice !== undefined) {
      const custom = sanitizeText(req.body.customAlsaDevice, 64);
      if (custom.length > 0 && !isValidAlsaDevice(custom)) {
        res.status(400).json({
          error: 'ALSA device name may only contain letters, numbers, :, _, -, ., and commas.',
        });
        return;
      }
      patch.customAlsaDevice = custom;
    }

    if (req.body?.spotifyDeviceName !== undefined) {
      const name = sanitizeText(req.body.spotifyDeviceName, 40);
      if (!name) {
        res.status(400).json({ error: 'Spotify Connect device name cannot be empty.' });
        return;
      }
      patch.spotifyDeviceName = name;
    }

    if (typeof req.body?.maxVolume === 'number' && Number.isFinite(req.body.maxVolume)) {
      patch.maxVolume = Math.max(20, Math.min(100, Math.round(req.body.maxVolume)));
    }

    if (typeof req.body?.defaultVolume === 'number' && Number.isFinite(req.body.defaultVolume)) {
      const maxVol = patch.maxVolume ?? current.maxVolume;
      patch.defaultVolume = Math.max(0, Math.min(maxVol, Math.round(req.body.defaultVolume)));
    }

    if (req.body?.preferredQuality !== undefined) {
      if (req.body.preferredQuality !== 'aac' && req.body.preferredQuality !== 'flac') {
        res.status(400).json({ error: 'Preferred quality must be aac or flac.' });
        return;
      }
      patch.preferredQuality = req.body.preferredQuality;
    }

    if (typeof req.body?.autoTakeoverSpotify === 'boolean') {
      patch.autoTakeoverSpotify = req.body.autoTakeoverSpotify;
    }

    if (
      typeof req.body?.spotifyCrossfadeSeconds === 'number' &&
      Number.isFinite(req.body.spotifyCrossfadeSeconds)
    ) {
      patch.spotifyCrossfadeSeconds = Math.max(
        0,
        Math.min(12, Math.round(req.body.spotifyCrossfadeSeconds))
      );
    }

    if (
      typeof req.body?.spotifyReshuffleLimit === 'number' &&
      Number.isFinite(req.body.spotifyReshuffleLimit)
    ) {
      patch.spotifyReshuffleLimit = Math.max(
        1,
        Math.min(50, Math.round(req.body.spotifyReshuffleLimit))
      );
    }

    if (
      typeof req.body?.spotifyReshuffleWindowMinutes === 'number' &&
      Number.isFinite(req.body.spotifyReshuffleWindowMinutes)
    ) {
      patch.spotifyReshuffleWindowMinutes = Math.max(
        5,
        Math.min(180, Math.round(req.body.spotifyReshuffleWindowMinutes))
      );
    }

    if (typeof req.body?.liveSpectrumEnabled === 'boolean') {
      patch.liveSpectrumEnabled = req.body.liveSpectrumEnabled;
    }

    const updated = store.updateSettings(patch);
    if (patch.spotifyCrossfadeSeconds !== undefined) {
      store.syncSoloistCrossfadePrefs(updated.spotifyCrossfadeSeconds);
    }
    if (patch.liveSpectrumEnabled !== undefined) {
      spectrumAnalyzer.setEnabled(updated.liveSpectrumEnabled);
    }
    audioController.syncSettings(updated);
    audioController.broadcast('settings', updated);
    if (
      patch.spotifyReshuffleLimit !== undefined ||
      patch.spotifyReshuffleWindowMinutes !== undefined
    ) {
      scheduleReshuffleRenewalTimer();
      audioController.broadcast('reshuffleQuota', store.getReshuffleQuotaSnapshot());
    }
    res.json({
      settings: updated,
      state: audioController.getState(),
      reshuffleQuota: store.getReshuffleQuotaSnapshot(),
    });
  });

  // ---------------------------------------------------------------------------
  // Back-Office Protected Schedules & Automated Power Controls
  // ---------------------------------------------------------------------------
  const isValidScheduleAction = (value: unknown): value is ScheduleActionType =>
    value === 'turn_on' ||
    value === 'turn_off' ||
    value === 'set_volume' ||
    value === 'play_station' ||
    value === 'play_playlist';

  const parseScheduleDays = (raw: unknown): number[] | null => {
    if (!Array.isArray(raw)) return null;
    const unique = Array.from(
      new Set(
        raw
          .map((d) => (typeof d === 'number' ? Math.round(d) : Number.NaN))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      )
    ).sort((a, b) => a - b);
    return unique.length > 0 ? unique : null;
  };

  const isValidScheduleTime = (raw: unknown): raw is string =>
    typeof raw === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());

  app.get('/api/schedules', requireSchedulesPerm, (req: Request, res: Response) => {
    const caller = getValidSession(extractSessionToken(req));
    const fullConfig = store.getScheduleConfig();
    res.json({
      rules: store.getScheduleRules(),
      config:
        caller?.role === 'admin'
          ? fullConfig
          : {
              timezone: fullConfig.timezone,
              defaultOnSource: { type: 'none' },
              powerOffLocked: fullConfig.powerOffLocked,
              lockedRuleName: fullConfig.lockedRuleName,
              lockedAt: fullConfig.lockedAt,
            },
      status: scheduleEngine.getStatus(),
    });
  });

  app.patch('/api/schedules/:id/toggle', requireSchedulesPerm, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const existing = store.getScheduleRuleById(id);
    if (!existing) {
      res.status(404).json({ error: 'Schedule rule not found.' });
      return;
    }
    const nextEnabled =
      typeof req.body?.enabled === 'boolean' ? req.body.enabled : !existing.enabled;
    const updated = store.updateScheduleRule(id, { enabled: nextEnabled });
    const rules = store.getScheduleRules();
    const status = scheduleEngine.getStatus();
    scheduleEngine.broadcastSchedules();
    scheduleEngine.broadcastStatus();
    res.json({ rule: updated, rules, status });
  });

  app.put('/api/schedules/config', requireAdminAuth, (req: Request, res: Response) => {
    const patch: Partial<{ timezone: string; defaultOnSource: ScheduleDefaultOnSource }> = {};

    if (req.body?.timezone !== undefined) {
      const tz = sanitizeText(req.body.timezone, 80);
      if (!isValidIanaTimezone(tz)) {
        res.status(400).json({ error: 'Please select a valid IANA timezone (e.g. Europe/Amsterdam).' });
        return;
      }
      patch.timezone = tz;
    }

    if (req.body?.defaultOnSource !== undefined) {
      const src = req.body.defaultOnSource;
      if (!src || typeof src !== 'object') {
        res.status(400).json({ error: 'Invalid defaultOnSource payload.' });
        return;
      }
      if (src.type === 'none') {
        patch.defaultOnSource = { type: 'none' };
      } else if (src.type === 'station') {
        const stationId = sanitizeText(src.stationId, 80);
        if (!stationId || !store.getStationById(stationId)) {
          res.status(400).json({ error: 'Selected default Turn-On station was not found.' });
          return;
        }
        patch.defaultOnSource = { type: 'station', stationId };
      } else if (src.type === 'playlist') {
        const uriCheck = normalizeSpotifyUri(sanitizeText(src.playlistUri, 256));
        if (!uriCheck.ok) {
          res.status(400).json({ error: uriCheck.error });
          return;
        }
        patch.defaultOnSource = {
          type: 'playlist',
          playlistUri: uriCheck.uri,
          playlistName: sanitizeText(src.playlistName, 120) || undefined,
          playlistCoverUrl:
            typeof src.playlistCoverUrl === 'string' && src.playlistCoverUrl.startsWith('https://')
              ? sanitizeText(src.playlistCoverUrl, 512)
              : undefined,
          shuffle: Boolean(src.shuffle),
        };
      } else {
        res.status(400).json({ error: 'defaultOnSource.type must be none, station, or playlist.' });
        return;
      }
    }

    const config = store.updateScheduleConfig(patch);
    const status = scheduleEngine.getStatus();
    scheduleEngine.broadcastStatus();
    res.json({ config, status });
  });

  app.post('/api/schedules/power', requireSchedulesPerm, async (req: Request, res: Response) => {
    const caller = getValidSession(extractSessionToken(req));
    const actorLabel = caller?.role === 'admin' ? 'Admin Override' : caller?.userLabel || 'Listener';
    const action = req.body?.action;
    if (action === 'turn_on') {
      const playDefault = Boolean(req.body?.playDefaultSource);
      await scheduleEngine.turnOnAndUnlock({
        label: actorLabel,
        playDefaultSource: playDefault,
      });
      res.json({ ok: true, status: scheduleEngine.getStatus(), state: audioController.getState() });
      return;
    }
    if (action === 'turn_off') {
      await scheduleEngine.startFadeOutAndLockOff(`Shutoff by ${actorLabel}`);
      res.json({ ok: true, status: scheduleEngine.getStatus(), state: audioController.getState() });
      return;
    }
    res.status(400).json({ error: 'action must be turn_on or turn_off.' });
  });

  app.post('/api/schedules', requireAdminAuth, (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const time = sanitizeText(req.body?.time, 8);
    const days = parseScheduleDays(req.body?.days);
    const action = req.body?.action;
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : true;

    if (!name) {
      res.status(400).json({ error: 'Schedule name is required.' });
      return;
    }
    if (!isValidScheduleTime(time)) {
      res.status(400).json({ error: 'Time must be in 24-hour HH:MM format.' });
      return;
    }
    if (!days) {
      res.status(400).json({ error: 'Select at least one day of the week.' });
      return;
    }
    if (!isValidScheduleAction(action)) {
      res.status(400).json({ error: 'Invalid schedule action.' });
      return;
    }

    const maxVolume = store.getSettings().maxVolume;
    let targetVolume: number | undefined;
    let stationId: string | undefined;
    let playlistUri: string | undefined;
    let playlistName: string | undefined;
    let playlistCoverUrl: string | undefined;
    let shuffle: boolean | undefined;
    let useDefaultOnSource: boolean | undefined;

    if (action === 'set_volume') {
      const rawVol = typeof req.body?.targetVolume === 'number' ? req.body.targetVolume : Number.NaN;
      if (!Number.isFinite(rawVol)) {
        res.status(400).json({ error: 'targetVolume is required for volume schedules.' });
        return;
      }
      targetVolume = Math.max(0, Math.min(maxVolume, Math.round(rawVol)));
    } else if (action === 'play_station') {
      stationId = sanitizeText(req.body?.stationId, 80);
      if (!stationId || !store.getStationById(stationId)) {
        res.status(400).json({ error: 'Please select a valid radio station.' });
        return;
      }
    } else if (action === 'play_playlist') {
      const uriCheck = normalizeSpotifyUri(sanitizeText(req.body?.playlistUri, 256));
      if (!uriCheck.ok) {
        res.status(400).json({ error: uriCheck.error });
        return;
      }
      playlistUri = uriCheck.uri;
      playlistName = sanitizeText(req.body?.playlistName, 120) || undefined;
      playlistCoverUrl =
        typeof req.body?.playlistCoverUrl === 'string' && req.body.playlistCoverUrl.startsWith('https://')
          ? sanitizeText(req.body.playlistCoverUrl, 512)
          : undefined;
      shuffle = Boolean(req.body?.shuffle);
    } else if (action === 'turn_on') {
      useDefaultOnSource = req.body?.useDefaultOnSource !== false;
      if (!useDefaultOnSource) {
        const candidateStation = sanitizeText(req.body?.stationId, 80);
        const candidateUri = sanitizeText(req.body?.playlistUri, 256);
        if (candidateStation && store.getStationById(candidateStation)) {
          stationId = candidateStation;
        } else if (candidateUri) {
          const uriCheck = normalizeSpotifyUri(candidateUri);
          if (!uriCheck.ok) {
            res.status(400).json({ error: uriCheck.error });
            return;
          }
          playlistUri = uriCheck.uri;
          playlistName = sanitizeText(req.body?.playlistName, 120) || undefined;
          playlistCoverUrl =
            typeof req.body?.playlistCoverUrl === 'string' &&
            req.body.playlistCoverUrl.startsWith('https://')
              ? sanitizeText(req.body.playlistCoverUrl, 512)
              : undefined;
          shuffle = Boolean(req.body?.shuffle);
        }
      }
    }

    const rule = store.addScheduleRule({
      id: `sch-${crypto.randomBytes(5).toString('hex')}`,
      name,
      enabled,
      days,
      time,
      action,
      targetVolume,
      stationId,
      playlistUri,
      playlistName,
      playlistCoverUrl,
      shuffle,
      useDefaultOnSource,
    });

    const rules = store.getScheduleRules();
    const status = scheduleEngine.getStatus();
    scheduleEngine.broadcastSchedules();
    scheduleEngine.broadcastStatus();
    res.status(201).json({ rule, rules, status });
  });

  app.put('/api/schedules/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const existing = store.getScheduleRuleById(id);
    if (!existing) {
      res.status(404).json({ error: 'Schedule rule not found.' });
      return;
    }

    const name = sanitizeText(req.body?.name ?? existing.name, 80);
    const time = sanitizeText(req.body?.time ?? existing.time, 8);
    const days = req.body?.days !== undefined ? parseScheduleDays(req.body.days) : existing.days;
    const action = req.body?.action !== undefined ? req.body.action : existing.action;
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : existing.enabled;

    if (!name) {
      res.status(400).json({ error: 'Schedule name is required.' });
      return;
    }
    if (!isValidScheduleTime(time)) {
      res.status(400).json({ error: 'Time must be in 24-hour HH:MM format.' });
      return;
    }
    if (!days || days.length === 0) {
      res.status(400).json({ error: 'Select at least one day of the week.' });
      return;
    }
    if (!isValidScheduleAction(action)) {
      res.status(400).json({ error: 'Invalid schedule action.' });
      return;
    }

    const maxVolume = store.getSettings().maxVolume;
    let targetVolume: number | undefined;
    let stationId: string | undefined;
    let playlistUri: string | undefined;
    let playlistName: string | undefined;
    let playlistCoverUrl: string | undefined;
    let shuffle: boolean | undefined;
    let useDefaultOnSource: boolean | undefined;

    if (action === 'set_volume') {
      const rawVol =
        typeof req.body?.targetVolume === 'number'
          ? req.body.targetVolume
          : existing.targetVolume ?? store.getSettings().defaultVolume;
      targetVolume = Math.max(0, Math.min(maxVolume, Math.round(rawVol)));
    } else if (action === 'play_station') {
      stationId = sanitizeText(req.body?.stationId ?? existing.stationId ?? '', 80);
      if (!stationId || !store.getStationById(stationId)) {
        res.status(400).json({ error: 'Please select a valid radio station.' });
        return;
      }
    } else if (action === 'play_playlist') {
      const uriCheck = normalizeSpotifyUri(
        sanitizeText(req.body?.playlistUri ?? existing.playlistUri ?? '', 256)
      );
      if (!uriCheck.ok) {
        res.status(400).json({ error: uriCheck.error });
        return;
      }
      playlistUri = uriCheck.uri;
      playlistName =
        sanitizeText(req.body?.playlistName ?? existing.playlistName ?? '', 120) || undefined;
      const rawCover =
        req.body?.playlistCoverUrl !== undefined
          ? sanitizeText(req.body.playlistCoverUrl, 512)
          : existing.playlistCoverUrl;
      playlistCoverUrl = rawCover && rawCover.startsWith('https://') ? rawCover : undefined;
      shuffle = typeof req.body?.shuffle === 'boolean' ? req.body.shuffle : Boolean(existing.shuffle);
    } else if (action === 'turn_on') {
      useDefaultOnSource =
        req.body?.useDefaultOnSource !== undefined
          ? req.body.useDefaultOnSource !== false
          : existing.useDefaultOnSource !== false;
      if (!useDefaultOnSource) {
        const candidateStation = sanitizeText(req.body?.stationId ?? existing.stationId ?? '', 80);
        const candidateUri = sanitizeText(req.body?.playlistUri ?? existing.playlistUri ?? '', 256);
        if (candidateStation && store.getStationById(candidateStation)) {
          stationId = candidateStation;
        } else if (candidateUri) {
          const uriCheck = normalizeSpotifyUri(candidateUri);
          if (!uriCheck.ok) {
            res.status(400).json({ error: uriCheck.error });
            return;
          }
          playlistUri = uriCheck.uri;
          playlistName =
            sanitizeText(req.body?.playlistName ?? existing.playlistName ?? '', 120) || undefined;
          const rawCover =
            req.body?.playlistCoverUrl !== undefined
              ? sanitizeText(req.body.playlistCoverUrl, 512)
              : existing.playlistCoverUrl;
          playlistCoverUrl = rawCover && rawCover.startsWith('https://') ? rawCover : undefined;
          shuffle =
            typeof req.body?.shuffle === 'boolean' ? req.body.shuffle : Boolean(existing.shuffle);
        }
      }
    }

    const updated = store.updateScheduleRule(id, {
      name,
      enabled,
      days,
      time,
      action,
      targetVolume,
      stationId,
      playlistUri,
      playlistName,
      playlistCoverUrl,
      shuffle,
      useDefaultOnSource,
      // Clear lastTriggeredKey if time/days changed so an edited rule can run again today
      ...(time !== existing.time || days.join(',') !== existing.days.join(',')
        ? { lastTriggeredKey: null }
        : {}),
    });

    const rules = store.getScheduleRules();
    const status = scheduleEngine.getStatus();
    scheduleEngine.broadcastSchedules();
    scheduleEngine.broadcastStatus();
    res.json({ rule: updated, rules, status });
  });

  app.delete('/api/schedules/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const deleted = store.deleteScheduleRule(id);
    if (!deleted) {
      res.status(404).json({ error: 'Schedule rule not found.' });
      return;
    }
    const rules = store.getScheduleRules();
    const status = scheduleEngine.getStatus();
    scheduleEngine.broadcastSchedules();
    scheduleEngine.broadcastStatus();
    res.json({ ok: true, rules, status });
  });

  app.post('/api/schedules/:id/run', requireAdminAuth, async (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const rule = store.getScheduleRuleById(id);
    if (!rule) {
      res.status(404).json({ error: 'Schedule rule not found.' });
      return;
    }
    const result = await scheduleEngine.executeRule(rule, { manualTest: true });
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Could not run schedule rule.' });
      return;
    }
    res.json({
      ok: true,
      status: scheduleEngine.getStatus(),
      state: audioController.getState(),
    });
  });

  const httpServer = http.createServer(app);
  const spectrumWss = new WebSocketServer({ noServer: true });

  spectrumAnalyzer.setEnabled(Boolean(store.getSettings().liveSpectrumEnabled));

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      const hostHeader = req.headers.host || 'localhost';
      pathname = new URL(req.url || '/', `http://${hostHeader}`).pathname;
    } catch {
      return;
    }
    if (pathname !== '/ws/spectrum') {
      // Leave other upgrade paths (e.g. Vite) untouched
      return;
    }

    // Validate same-origin for browser WebSocket upgrades
    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      const allowedOrigins = new Set<string>();
      const appUrl = process.env.APP_URL?.trim();
      if (appUrl) {
        try {
          allowedOrigins.add(new URL(appUrl).origin);
        } catch {
          // Ignore malformed APP_URL
        }
      }
      const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
        .toString()
        .split(',')[0]
        .trim();
      if (host) {
        allowedOrigins.add(`https://${host}`);
        allowedOrigins.add(`http://${host}`);
      }
      if (!allowedOrigins.has(originHeader)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    spectrumWss.handleUpgrade(req, socket, head, (ws) => {
      spectrumAnalyzer.addClient(ws);
    });
  });

  // ---------------------------------------------------------------------------
  // Frontend Mounting (Vite middleware in dev, static dist in production)
  // ---------------------------------------------------------------------------
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      plugins: [
        {
          name: 'borix-safe-vite-client',
          transform(code, id) {
            if (!id.includes('vite/dist/client/client.mjs') && !id.endsWith('/@vite/client')) {
              return null;
            }
            let patched = code.replace(
              'ws.send(JSON.stringify(data));',
              'if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));'
            );
            if (hmrDisabled) {
              patched = patched.replace(
                'await wsTransport.connect(handlers);',
                'return;'
              );
            }
            return patched === code ? null : { code: patched, map: null };
          },
        },
      ],
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: hmrDisabled ? false : true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[BORIX] Running on http://0.0.0.0:${PORT} (mode: ${IS_PROD ? 'production' : 'development'}, audio: ${audioController.getState().driverMode})`
    );
  });

  const gracefulExit = () => {
    scheduleEngine.stop();
    spectrumAnalyzer.shutdown();
    soloistClient.shutdown();
    audioController.shutdown();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}

void startServer();
