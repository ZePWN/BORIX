import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import type { AdminAuthStatus, AudioSettings, OutputMode, StreamQuality } from './src/shared/types.ts';
import { audioController } from './server/audioController.ts';
import {
  createListenerAuthMiddleware,
  createSession,
  extractBearerToken,
  getEnvAdminPin,
  getValidSession,
  hashPin,
  isValidAlsaDevice,
  isValidPinFormat,
  requireAdminAuth,
  revokeSessionsByRole,
  revokeSessionsForUser,
  revokeSessionToken,
  timingSafeEqualText,
  validateExternalHttpUrl,
  validateSpotifyBridgeRequest,
  verifyPinHash,
} from './server/security.ts';
import { soloistClient } from './server/soloistClient.ts';
import {
  SESSION_COOKIE_NAME,
  SPOTIFY_AUTHORIZE_URL,
  SPOTIFY_SCOPES,
  SPOTIFY_TOKEN_URL,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSpotifySession,
  fetchSpotifyProfile,
  fetchUserSpotifyPlaylists,
  getRedirectUri,
  getSpotifyBasicAuthHeader,
  getSpotifyOAuthStatus,
  isAllowedRequestOrigin,
  isSpotifyOAuthConfigured,
  normalizeSpotifyUri,
  playPlaylistViaSpotifyWebApi,
  renderOAuthCallbackHtml,
  saveSpotifySession,
} from './server/spotifyOAuth.ts';
import { store } from './server/store.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function getAuthStatus(req: Request): AdminAuthStatus {
  const envPin = getEnvAdminPin();
  const storedHash = store.getAdminPinHash();
  const session = getValidSession(extractBearerToken(req));
  const needsSetup = !envPin && !storedHash;
  const userPins = store.getUserPins();
  return {
    needsSetup,
    envManaged: Boolean(envPin),
    authenticated: Boolean(session),
    role: session ? session.role : null,
    userLabel: session ? session.userLabel : null,
    requirePinForListeners: !needsSetup && store.getRequirePinForListeners(),
    hasUserPins: userPins.length > 0,
  };
}

const requireListenerAuth = createListenerAuthMiddleware(() => {
  const envPin = getEnvAdminPin();
  const storedHash = store.getAdminPinHash();
  if (!envPin && !storedHash) return false;
  return store.getRequirePinForListeners();
});

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  // CRITICAL: Trust upstream TLS proxy so Secure + SameSite=None cookies work inside iframe preview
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
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const spotifyOAuth = getSpotifyOAuthStatus(sid);
    const soloist = soloistClient.getStatus();

    if (auth.requirePinForListeners && !auth.authenticated) {
      res.json({
        state: {
          ...audioController.getState(),
          streamUrl: null,
          track: null,
        },
        stations: [],
        spotifyPlaylists: [],
        settings: store.getSettings(),
        auth,
        soloist,
        spotifyOAuth,
      });
      return;
    }
    res.json({
      state: audioController.getState(),
      stations: store.getStations(),
      spotifyPlaylists: store.getSpotifyPlaylists(),
      settings: store.getSettings(),
      auth,
      soloist,
      spotifyOAuth,
    });
  });

  app.get('/api/state', requireListenerAuth, (_req: Request, res: Response) => {
    res.json(audioController.getState());
  });

  app.get('/api/stations', requireListenerAuth, (_req: Request, res: Response) => {
    res.json({ stations: store.getStations() });
  });

  // ---------------------------------------------------------------------------
  // Real-time Server-Sent Events (SSE) for multi-client LAN sync
  // ---------------------------------------------------------------------------
  app.get('/api/events', requireListenerAuth, (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('state', audioController.getState());
    sendEvent('stations', store.getStations());
    sendEvent('spotifyPlaylists', store.getSpotifyPlaylists());
    sendEvent('settings', store.getSettings());
    sendEvent('soloist', soloistClient.getStatus());

    const unsubscribe = audioController.subscribe((eventName, payload) => {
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
  app.post('/api/playback/play', requireListenerAuth, (req: Request, res: Response) => {
    const stationId = sanitizeText(req.body?.stationId, 80);
    const qualityRaw = req.body?.quality;
    const quality: StreamQuality | undefined =
      qualityRaw === 'flac' || qualityRaw === 'aac' ? qualityRaw : undefined;

    if (!stationId) {
      res.status(400).json({ error: 'stationId is required.' });
      return;
    }

    try {
      // Pause Spotify Soloist if active so Raspberry Pi 3.5mm aux/DAC releases cleanly for radio
      if (audioController.getState().source === 'spotify' && soloistClient.getStatus().connected) {
        soloistClient.pause();
      }
      const next = audioController.playStation(stationId, quality);
      res.json({ state: next });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Station not found.' });
    }
  });

  app.post('/api/playback/control', requireListenerAuth, (req: Request, res: Response) => {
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
    if (current.source === 'spotify' && soloistClient.getStatus().connected) {
      if (action === 'pause' || action === 'stop') soloistClient.pause();
      else if (action === 'resume') soloistClient.resume();
      else if (action === 'next') soloistClient.next();
      else if (action === 'prev') soloistClient.previous();
    }

    const next = audioController.controlPlayback(action);
    res.json({ state: next });
  });

  app.post('/api/playback/volume', requireListenerAuth, (req: Request, res: Response) => {
    const volume = typeof req.body?.volume === 'number' ? req.body.volume : undefined;
    const muted = typeof req.body?.muted === 'boolean' ? req.body.muted : undefined;
    if (volume === undefined && muted === undefined) {
      res.status(400).json({ error: 'Provide volume or muted flag.' });
      return;
    }
    const next = audioController.setVolume(volume, muted);
    if (next.source === 'spotify' && soloistClient.getStatus().connected) {
      soloistClient.setVolume(next.muted ? 0 : next.volume);
    }
    res.json({ state: next });
  });

  app.post('/api/playback/quality', requireListenerAuth, (req: Request, res: Response) => {
    const quality = req.body?.quality;
    if (quality !== 'aac' && quality !== 'flac') {
      res.status(400).json({ error: 'Quality must be aac or flac.' });
      return;
    }
    const next = audioController.setQuality(quality);
    res.json({ state: next });
  });

  // ---------------------------------------------------------------------------
  // Spotify OAuth 2.0 (Popup Flow for Browsing & Playing User Playlists)
  // ---------------------------------------------------------------------------
  app.get('/api/spotify/oauth/url', (_req: Request, res: Response) => {
    const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
    if (!clientId || !isSpotifyOAuthConfigured()) {
      res.status(500).json({
        error: 'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are not configured in Settings > Secrets.',
      });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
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
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('[BORIX] Spotify OAuth callback error:', err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'Spotify token exchange failed'));
    }
  });

  app.get('/api/spotify/oauth/status', (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    res.json(getSpotifyOAuthStatus(sid));
  });

  app.post('/api/spotify/oauth/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSpotifySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    res.json({ ok: true, spotifyOAuth: getSpotifyOAuthStatus(undefined) });
  });

  app.get('/api/spotify/oauth/playlists', requireListenerAuth, async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    try {
      const playlists = await fetchUserSpotifyPlaylists(sid);
      res.json({ playlists });
    } catch (err) {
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

  app.post('/api/spotify/playlists/play', requireListenerAuth, async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (sid && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const rawUri = sanitizeText(req.body?.uri, 256);
    const playlistName = sanitizeText(req.body?.name, 120);
    const coverUrl = sanitizeText(req.body?.coverUrl, 512);
    const uriCheck = normalizeSpotifyUri(rawUri);
    if (!uriCheck.ok) {
      res.status(400).json({ error: uriCheck.error });
      return;
    }

    const settings = store.getSettings();
    const soloistStatus = soloistClient.getStatus();

    // Always pause internet radio first so Raspberry Pi 3.5mm aux / USB DAC is free for Spotify
    if (audioController.getState().source === 'radio') {
      audioController.controlPlayback('pause');
    }

    // 1. Primary path on Raspberry Pi: dispatch directly to Spotify Soloist local WebSocket
    if (soloistStatus.connected) {
      const sent = soloistClient.playPlaylistContext(uriCheck.uri);
      if (sent) {
        const nextState = audioController.handleSpotifyEvent({
          event: 'playing',
          title: playlistName || 'Spotify Playlist',
          artist: `Spotify Soloist · ${settings.spotifyDeviceName}`,
          album: uriCheck.uri,
          coverUrl: coverUrl.startsWith('https://') ? coverUrl : undefined,
        });
        res.json({
          ok: true,
          via: 'soloist',
          state: nextState,
        });
        return;
      }
    }

    // 2. Fallback path: dispatch via Spotify Web API targeting the BORIX Connect receiver
    if (sid) {
      try {
        const result = await playPlaylistViaSpotifyWebApi(
          sid,
          uriCheck.uri,
          settings.spotifyDeviceName
        );
        const nextState = audioController.handleSpotifyEvent({
          event: 'playing',
          title: playlistName || 'Spotify Playlist',
          artist: `Spotify · ${result.deviceName}`,
          album: uriCheck.uri,
          coverUrl: coverUrl.startsWith('https://') ? coverUrl : undefined,
        });
        res.json({
          ok: true,
          via: 'web_api',
          deviceName: result.deviceName,
          state: nextState,
        });
        return;
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Could not start Spotify playback on your Raspberry Pi.',
        });
        return;
      }
    }

    res.status(503).json({
      error:
        'Spotify Soloist is not connected on this host and no Spotify OAuth session is linked. Start Soloist on your Raspberry Pi or connect your Spotify account.',
    });
  });

  app.post('/api/spotify/presets', requireAdminAuth, (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const description = sanitizeText(req.body?.description, 200);
    const rawUri = sanitizeText(req.body?.uri, 256);
    const rawCover = sanitizeText(req.body?.coverUrl, 512);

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
    });

    const spotifyPlaylists = store.getSpotifyPlaylists();
    audioController.broadcast('spotifyPlaylists', spotifyPlaylists);
    res.status(201).json({ preset: created, spotifyPlaylists });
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
  // Admin & User PIN Authentication
  // ---------------------------------------------------------------------------
  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.json(getAuthStatus(req));
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    const envPin = getEnvAdminPin();
    if (envPin || store.getAdminPinHash()) {
      res.status(409).json({ error: 'Admin PIN is already configured.' });
      return;
    }

    const pin = sanitizeText(req.body?.pin, 16);
    if (!isValidPinFormat(pin)) {
      res.status(400).json({ error: 'PIN must be 4 to 8 numeric digits.' });
      return;
    }

    store.setAdminPinHash(hashPin(pin));
    const token = createSession('admin', 'Admin');
    res.status(201).json({
      token,
      auth: {
        needsSetup: false,
        envManaged: false,
        authenticated: true,
        role: 'admin',
        userLabel: 'Admin',
        requirePinForListeners: store.getRequirePinForListeners(),
        hasUserPins: store.getUserPins().length > 0,
      },
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const pin = sanitizeText(req.body?.pin, 32);
    const envPin = getEnvAdminPin();
    const storedHash = store.getAdminPinHash();

    if (!envPin && !storedHash) {
      res.status(400).json({ error: 'No Admin PIN configured yet. Complete first-run setup first.' });
      return;
    }

    let isAdminMatch = false;
    if (envPin) {
      isAdminMatch = timingSafeEqualText(pin, envPin);
    } else if (storedHash) {
      isAdminMatch = verifyPinHash(pin, storedHash);
    }

    if (isAdminMatch) {
      const token = createSession('admin', 'Admin');
      res.json({
        token,
        auth: {
          needsSetup: false,
          envManaged: Boolean(envPin),
          authenticated: true,
          role: 'admin',
          userLabel: 'Admin',
          requirePinForListeners: store.getRequirePinForListeners(),
          hasUserPins: store.getUserPins().length > 0,
        },
      });
      return;
    }

    // Check configured listener User PINs (hide Back-Office)
    const userPins = store.getUserPinsWithHashes();
    const matchedUser = userPins.find((u) => verifyPinHash(pin, u.pinHash));
    if (matchedUser) {
      const token = createSession('user', matchedUser.label, matchedUser.id);
      res.json({
        token,
        auth: {
          needsSetup: false,
          envManaged: Boolean(envPin),
          authenticated: true,
          role: 'user',
          userLabel: matchedUser.label,
          requirePinForListeners: store.getRequirePinForListeners(),
          hasUserPins: userPins.length > 0,
        },
      });
      return;
    }

    res.status(401).json({ error: 'Incorrect PIN.' });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    revokeSessionToken(extractBearerToken(req));
    res.json({ ok: true, auth: getAuthStatus(req) });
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
    const freshToken = createSession('admin', 'Admin');
    res.json({ ok: true, token: freshToken });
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

    const wasEmpty = existingUsers.length === 0;
    const created = store.addUserPin(
      `usr-${crypto.randomBytes(5).toString('hex')}`,
      label,
      hashPin(pin)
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

  app.delete('/api/users/:id', requireAdminAuth, (req: Request, res: Response) => {
    const id = sanitizeText(req.params.id, 80);
    const deleted = store.deleteUserPin(id);
    if (!deleted) {
      res.status(404).json({ error: 'User PIN not found.' });
      return;
    }
    revokeSessionsForUser(id);
    const users = store.getUserPins();
    res.json({
      ok: true,
      users,
      requirePinForListeners: store.getRequirePinForListeners(),
    });
  });

  app.put('/api/auth/policy', requireAdminAuth, (req: Request, res: Response) => {
    if (typeof req.body?.requirePinForListeners !== 'boolean') {
      res.status(400).json({ error: 'requirePinForListeners boolean is required.' });
      return;
    }
    const nextVal = store.setRequirePinForListeners(req.body.requirePinForListeners);
    res.json({ requirePinForListeners: nextVal });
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

    const updated = store.updateSettings(patch);
    audioController.syncSettings(updated);
    audioController.broadcast('settings', updated);
    res.json({ settings: updated, state: audioController.getState() });
  });

  // ---------------------------------------------------------------------------
  // Frontend Mounting (Vite middleware in dev, static dist in production)
  // ---------------------------------------------------------------------------
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[BORIX] Running on http://0.0.0.0:${PORT} (mode: ${IS_PROD ? 'production' : 'development'}, audio: ${audioController.getState().driverMode})`
    );
  });

  const gracefulExit = () => {
    soloistClient.shutdown();
    audioController.shutdown();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}

void startServer();
