import crypto from 'node:crypto';
import type { SpotifyOAuthStatus, SpotifyWebPlaylist } from '../src/shared/types.ts';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 2000;

export const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
export const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-private',
].join(' ');

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

interface SpotifySessionEntry {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt: number;
  sessionExpiresAt: number;
  displayName?: string;
  product?: string;
}

const globalStore = globalThis as typeof globalThis & {
  __borixOauthPendingStates?: Map<string, PendingStateEntry>;
  __borixSpotifySessions?: Map<string, SpotifySessionEntry>;
};

const pendingStates = (globalStore.__borixOauthPendingStates ??= new Map());
const spotifySessions = (globalStore.__borixSpotifySessions ??= new Map());

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return originHeader === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isSpotifyOAuthConfigured(): boolean {
  return Boolean(
    process.env['SPOTIFY_CLIENT_ID']?.trim() && process.env['SPOTIFY_CLIENT_SECRET']?.trim()
  );
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveSpotifySession(
  sessionId: string,
  data: {
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
    displayName?: string;
    product?: string;
  }
): void {
  const now = Date.now();
  for (const [key, entry] of spotifySessions.entries()) {
    if (entry.sessionExpiresAt <= now) spotifySessions.delete(key);
  }
  while (spotifySessions.size >= MAX_SESSIONS) {
    const oldestKey = spotifySessions.keys().next().value;
    if (!oldestKey) break;
    spotifySessions.delete(oldestKey);
  }
  spotifySessions.set(sessionId, {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    tokenExpiresAt: now + Math.max(60, data.expiresInSeconds - 60) * 1000,
    sessionExpiresAt: now + SESSION_TTL_MS,
    displayName: data.displayName,
    product: data.product,
  });
}

export function getSpotifySession(sessionId: string | undefined): SpotifySessionEntry | null {
  if (!sessionId) return null;
  const entry = spotifySessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAt <= Date.now()) {
    spotifySessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteSpotifySession(sessionId: string | undefined): void {
  if (sessionId) spotifySessions.delete(sessionId);
}

export function getSpotifyOAuthStatus(sessionId: string | undefined): SpotifyOAuthStatus {
  const session = getSpotifySession(sessionId);
  return {
    configured: isSpotifyOAuthConfigured(),
    connected: Boolean(session),
    displayName: session?.displayName,
    product: session?.product,
  };
}

export function getSpotifyBasicAuthHeader(): string {
  const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim() || '';
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim() || '';
  const encoded = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

export async function getValidSpotifyAccessToken(sessionId: string | undefined): Promise<string | null> {
  const session = getSpotifySession(sessionId);
  if (!session) return null;

  if (Date.now() < session.tokenExpiresAt) {
    return session.accessToken;
  }

  if (!session.refreshToken || !isSpotifyOAuthConfigured()) {
    return session.accessToken;
  }

  try {
    const refreshResp = await fetch(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: getSpotifyBasicAuthHeader(),
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken,
      }),
    });

    if (!refreshResp.ok) {
      return null;
    }

    const data = (await refreshResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };

    if (!data.access_token) return null;

    session.accessToken = data.access_token;
    if (data.refresh_token) session.refreshToken = data.refresh_token;
    session.tokenExpiresAt = Date.now() + Math.max(60, (data.expires_in ?? 3600) - 60) * 1000;
    return session.accessToken;
  } catch {
    return null;
  }
}

export async function fetchSpotifyProfile(accessToken: string): Promise<{
  displayName?: string;
  product?: string;
}> {
  try {
    const resp = await fetch('https://api.spotify.com/v1/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return {};
    const json = (await resp.json()) as { display_name?: string; product?: string };
    return {
      displayName: json.display_name || undefined,
      product: json.product || undefined,
    };
  } catch {
    return {};
  }
}

export async function fetchUserSpotifyPlaylists(
  sessionId: string | undefined
): Promise<SpotifyWebPlaylist[]> {
  const token = await getValidSpotifyAccessToken(sessionId);
  if (!token) {
    throw new Error('Spotify account is not connected.');
  }

  const resp = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });

  if (resp.status === 401) {
    deleteSpotifySession(sessionId);
    throw new Error('Spotify session expired. Please reconnect your Spotify account.');
  }

  if (!resp.ok) {
    throw new Error(`Spotify API returned status ${resp.status}.`);
  }

  const data = (await resp.json()) as {
    items?: Array<{
      id?: string;
      name?: string;
      uri?: string;
      description?: string;
      owner?: { display_name?: string };
      tracks?: { total?: number };
      images?: Array<{ url?: string }>;
    }>;
  };

  return (data.items || [])
    .filter((item) => Boolean(item?.id && item?.uri && item?.name))
    .map((item) => ({
      id: item.id!,
      name: item.name!,
      uri: item.uri!,
      description: (item.description || '').replace(/<[^>]*>/g, '').slice(0, 180),
      ownerName: item.owner?.display_name || 'Spotify',
      trackCount: typeof item.tracks?.total === 'number' ? item.tracks.total : 0,
      coverUrl:
        item.images?.[0]?.url && item.images[0].url.startsWith('https://')
          ? item.images[0].url
          : undefined,
    }));
}

export async function playPlaylistViaSpotifyWebApi(
  sessionId: string | undefined,
  contextUri: string,
  preferredDeviceName: string
): Promise<{ deviceName: string }> {
  const token = await getValidSpotifyAccessToken(sessionId);
  if (!token) {
    throw new Error('Spotify account is not connected.');
  }

  const devResp = await fetch('https://api.spotify.com/v1/me/player/devices', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });

  let targetDeviceId: string | undefined;
  let matchedDeviceName = preferredDeviceName;

  if (devResp.ok) {
    const devData = (await devResp.json()) as {
      devices?: Array<{ id?: string; name?: string; is_active?: boolean }>;
    };
    const devices = devData.devices || [];
    const exactMatch = devices.find(
      (d) => d.name && d.name.toLowerCase() === preferredDeviceName.toLowerCase()
    );
    const partialMatch = devices.find(
      (d) => d.name && d.name.toLowerCase().includes('borix')
    );
    const activeDevice = devices.find((d) => d.is_active);
    const chosen = exactMatch || partialMatch || activeDevice || devices[0];
    if (chosen?.id) {
      targetDeviceId = chosen.id;
      matchedDeviceName = chosen.name || preferredDeviceName;
    }
  }

  const query = targetDeviceId ? `?device_id=${encodeURIComponent(targetDeviceId)}` : '';
  const playResp = await fetch(`https://api.spotify.com/v1/me/player/play${query}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ context_uri: contextUri }),
  });

  if (playResp.status === 404) {
    throw new Error(
      `No active Spotify Connect device named "${preferredDeviceName}" was found. Ensure Spotify Soloist is running on your Raspberry Pi.`
    );
  }
  if (playResp.status === 403) {
    throw new Error('Spotify Premium or an active Soloist session is required to trigger remote playback.');
  }
  if (!playResp.ok && playResp.status !== 204) {
    const errText = await playResp.text().catch(() => '');
    throw new Error(`Spotify playback failed (${playResp.status}): ${errText.slice(0, 120)}`);
  }

  return { deviceName: matchedDeviceName };
}

export function normalizeSpotifyUri(input: string): { ok: true; uri: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Spotify playlist URL or URI is required.' };
  }

  // Accept spotify:playlist:<id>, spotify:album:<id>, spotify:artist:<id>, spotify:track:<id>
  const uriMatch = trimmed.match(/^spotify:(playlist|album|artist|track):([a-zA-Z0-9]{10,40})$/);
  if (uriMatch) {
    return { ok: true, uri: `spotify:${uriMatch[1]}:${uriMatch[2]}` };
  }

  // Accept https://open.spotify.com/playlist/<id>?...
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      (parsed.hostname === 'open.spotify.com' || parsed.hostname === 'play.spotify.com')
    ) {
      const pathMatch = parsed.pathname.match(
        /^\/(?:intl-[a-z]{2}\/)?(playlist|album|artist|track)\/([a-zA-Z0-9]{10,40})/
      );
      if (pathMatch) {
        return { ok: true, uri: `spotify:${pathMatch[1]}:${pathMatch[2]}` };
      }
    }
  } catch {
    // Invalid URL format
  }

  return {
    ok: false,
    error: 'Enter a valid Spotify playlist link (https://open.spotify.com/playlist/...) or URI (spotify:playlist:...).',
  };
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Spotify connected to BORIX. This window will close automatically.'
    : 'Spotify authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>BORIX — Spotify Authorization</title></head>
  <body style="font-family: system-ui, sans-serif; background: #141210; color: #f5f1ea; padding: 2rem;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
