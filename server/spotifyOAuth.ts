import crypto from 'node:crypto';
import type { SpotifyOAuthStatus, SpotifyWebPlaylist } from '../src/shared/types.ts';
import { store } from './store.ts';
import { decryptSecret, encryptSecret } from './totp.ts';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;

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
  displayName?: string;
  product?: string;
  connectedAt: string;
}

const globalStore = globalThis as typeof globalThis & {
  __borixOauthPendingStates?: Map<string, PendingStateEntry>;
  __borixSpotifyAccountCache?: SpotifySessionEntry | null;
  __borixSpotifyRefreshInFlight?: Promise<string | null> | null;
};

const pendingStates = (globalStore.__borixOauthPendingStates ??= new Map());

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

function persistSpotifyEntry(entry: SpotifySessionEntry): void {
  const nowIso = new Date().toISOString();
  globalStore.__borixSpotifyAccountCache = { ...entry };
  store.setSpotifyAccount({
    accessTokenEnc: encryptSecret(entry.accessToken),
    refreshTokenEnc: entry.refreshToken ? encryptSecret(entry.refreshToken) : null,
    tokenExpiresAt: entry.tokenExpiresAt,
    displayName: entry.displayName,
    product: entry.product,
    connectedAt: entry.connectedAt || nowIso,
    updatedAt: nowIso,
  });
}

function hydrateSpotifyEntry(): SpotifySessionEntry | null {
  if (globalStore.__borixSpotifyAccountCache) {
    return globalStore.__borixSpotifyAccountCache;
  }

  const stored = store.getSpotifyAccount();
  if (!stored) return null;

  const accessToken = decryptSecret(stored.accessTokenEnc);
  const refreshToken = stored.refreshTokenEnc ? decryptSecret(stored.refreshTokenEnc) : null;

  if (!accessToken && !refreshToken) {
    return null;
  }

  const hydrated: SpotifySessionEntry = {
    accessToken: accessToken || '',
    refreshToken: refreshToken || undefined,
    tokenExpiresAt: accessToken ? stored.tokenExpiresAt : 0,
    displayName: stored.displayName,
    product: stored.product,
    connectedAt: stored.connectedAt,
  };
  globalStore.__borixSpotifyAccountCache = hydrated;
  return hydrated;
}

export function saveSpotifySession(
  _sessionId: string,
  data: {
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
    displayName?: string;
    product?: string;
  }
): void {
  const now = Date.now();
  const existing = hydrateSpotifyEntry();
  const entry: SpotifySessionEntry = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken || existing?.refreshToken,
    tokenExpiresAt: now + Math.max(60, data.expiresInSeconds - 60) * 1000,
    displayName: data.displayName ?? existing?.displayName,
    product: data.product ?? existing?.product,
    connectedAt: existing?.connectedAt || new Date(now).toISOString(),
  };
  persistSpotifyEntry(entry);
}

export function getSpotifySession(_sessionId?: string): SpotifySessionEntry | null {
  return hydrateSpotifyEntry();
}

export function hasConnectedSpotifyAccount(): boolean {
  return Boolean(hydrateSpotifyEntry());
}

export function deleteSpotifySession(_sessionId?: string): void {
  globalStore.__borixSpotifyAccountCache = null;
  globalStore.__borixSpotifyRefreshInFlight = null;
  store.clearSpotifyAccount();
}

export function getSpotifyOAuthStatus(_sessionId?: string): SpotifyOAuthStatus {
  const session = hydrateSpotifyEntry();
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

export async function getValidSpotifyAccessToken(
  _sessionId?: string,
  options?: { forceRefresh?: boolean }
): Promise<string | null> {
  const session = hydrateSpotifyEntry();
  if (!session) return null;

  if (!options?.forceRefresh && session.accessToken && Date.now() < session.tokenExpiresAt) {
    return session.accessToken;
  }

  if (!session.refreshToken || !isSpotifyOAuthConfigured()) {
    return options?.forceRefresh ? null : session.accessToken || null;
  }

  // Deduplicate concurrent token refreshes across multiple devices
  if (globalStore.__borixSpotifyRefreshInFlight) {
    return globalStore.__borixSpotifyRefreshInFlight;
  }

  const refreshPromise = (async (): Promise<string | null> => {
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
          refresh_token: session.refreshToken!,
        }),
      });

      if (refreshResp.status === 400 || refreshResp.status === 401) {
        const errBody = (await refreshResp.json().catch(() => ({}))) as { error?: string };
        if (errBody.error === 'invalid_grant') {
          // User revoked access in Spotify — clear stored credentials cleanly
          deleteSpotifySession();
        }
        return null;
      }

      if (!refreshResp.ok) {
        // Transient Spotify outage — keep stored refresh token intact
        return null;
      }

      const data = (await refreshResp.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };

      if (!data.access_token) return null;

      const updated: SpotifySessionEntry = {
        ...session,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || session.refreshToken,
        tokenExpiresAt: Date.now() + Math.max(60, (data.expires_in ?? 3600) - 60) * 1000,
      };
      persistSpotifyEntry(updated);
      return updated.accessToken;
    } catch {
      // Transient network error — keep stored refresh token intact
      return null;
    } finally {
      globalStore.__borixSpotifyRefreshInFlight = null;
    }
  })();

  globalStore.__borixSpotifyRefreshInFlight = refreshPromise;
  return refreshPromise;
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
  sessionId?: string
): Promise<SpotifyWebPlaylist[]> {
  let token = await getValidSpotifyAccessToken(sessionId);
  if (!token) {
    throw new Error('Spotify account is not connected.');
  }

  let resp = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });

  if (resp.status === 401) {
    const refreshed = await getValidSpotifyAccessToken(sessionId, { forceRefresh: true });
    if (refreshed) {
      token = refreshed;
      resp = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });
    }
  }

  if (resp.status === 401) {
    if (!hasConnectedSpotifyAccount()) {
      throw new Error('Spotify access was revoked. Please reconnect your Spotify account.');
    }
    throw new Error('Spotify authorization needs to be refreshed. Try again or reconnect Spotify.');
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

async function resolveSpotifyDeviceId(
  token: string,
  preferredDeviceName: string
): Promise<{ deviceId?: string; deviceName: string }> {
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

  return { deviceId: targetDeviceId, deviceName: matchedDeviceName };
}

export async function setSpotifyShuffleViaWebApi(
  sessionId: string | undefined,
  enabled: boolean,
  preferredDeviceName: string
): Promise<boolean> {
  const token = await getValidSpotifyAccessToken(sessionId);
  if (!token) return false;

  const { deviceId } = await resolveSpotifyDeviceId(token, preferredDeviceName);
  const params = new URLSearchParams({ state: enabled ? 'true' : 'false' });
  if (deviceId) params.set('device_id', deviceId);

  const resp = await fetch(`https://api.spotify.com/v1/me/player/shuffle?${params.toString()}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  return resp.ok || resp.status === 204;
}

export async function controlSpotifyPlaybackViaWebApi(
  sessionId: string | undefined,
  action: 'pause' | 'resume' | 'next' | 'prev',
  preferredDeviceName: string
): Promise<boolean> {
  const token = await getValidSpotifyAccessToken(sessionId);
  if (!token) return false;

  const { deviceId } = await resolveSpotifyDeviceId(token, preferredDeviceName);
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';

  let url = '';
  let method: 'PUT' | 'POST' = 'PUT';
  if (action === 'pause') {
    url = `https://api.spotify.com/v1/me/player/pause${query}`;
    method = 'PUT';
  } else if (action === 'resume') {
    url = `https://api.spotify.com/v1/me/player/play${query}`;
    method = 'PUT';
  } else if (action === 'next') {
    url = `https://api.spotify.com/v1/me/player/next${query}`;
    method = 'POST';
  } else if (action === 'prev') {
    url = `https://api.spotify.com/v1/me/player/previous${query}`;
    method = 'POST';
  }

  const resp = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  return resp.ok || resp.status === 204;
}

export async function fetchSpotifyQueueViaWebApi(sessionId?: string): Promise<{
  currentlyPlaying?: {
    id: string;
    title: string;
    artist: string;
    album?: string;
    coverUrl?: string;
    uri?: string;
  };
  queue: Array<{
    id: string;
    title: string;
    artist: string;
    album?: string;
    coverUrl?: string;
    uri?: string;
  }>;
  shuffle?: boolean;
}> {
  let token = await getValidSpotifyAccessToken(sessionId);
  if (!token) {
    throw new Error('Connect your Spotify account to view the live Up Next queue.');
  }

  const fetchPair = (accessToken: string) =>
    Promise.all([
      fetch('https://api.spotify.com/v1/me/player/queue', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      }),
      fetch('https://api.spotify.com/v1/me/player', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      }).catch(() => null),
    ]);

  let [queueResp, playerResp] = await fetchPair(token);

  if (queueResp.status === 401) {
    const refreshed = await getValidSpotifyAccessToken(sessionId, { forceRefresh: true });
    if (refreshed) {
      token = refreshed;
      [queueResp, playerResp] = await fetchPair(token);
    }
  }

  if (queueResp.status === 401) {
    if (!hasConnectedSpotifyAccount()) {
      throw new Error('Spotify access was revoked. Please reconnect your Spotify account.');
    }
    throw new Error('Spotify authorization needs to be refreshed. Try again or reconnect Spotify.');
  }

  if (!queueResp.ok) {
    throw new Error(`Spotify queue unavailable (${queueResp.status}).`);
  }

  interface SpotifyTrackItem {
    id?: string;
    name?: string;
    uri?: string;
    artists?: Array<{ name?: string }>;
    album?: { name?: string; images?: Array<{ url?: string }> };
    show?: { name?: string; images?: Array<{ url?: string }> };
    images?: Array<{ url?: string }>;
  }

  const mapItem = (item: SpotifyTrackItem, index: number) => {
    const coverCandidate =
      item.album?.images?.[1]?.url ||
      item.album?.images?.[0]?.url ||
      item.images?.[0]?.url ||
      item.show?.images?.[0]?.url;
    return {
      id: `${item.id || item.uri || 'sp'}-${index}`,
      title: item.name || 'Unknown Track',
      artist:
        (item.artists || [])
          .map((a) => a.name || '')
          .filter(Boolean)
          .join(', ') ||
        item.show?.name ||
        'Spotify',
      album: item.album?.name || undefined,
      coverUrl:
        coverCandidate && coverCandidate.startsWith('https://') ? coverCandidate : undefined,
      uri: item.uri || undefined,
    };
  };

  const data = (await queueResp.json()) as {
    currently_playing?: SpotifyTrackItem | null;
    queue?: SpotifyTrackItem[];
  };

  let shuffle: boolean | undefined;
  if (playerResp && playerResp.ok && playerResp.status !== 204) {
    try {
      const playerJson = (await playerResp.json()) as { shuffle_state?: boolean };
      if (typeof playerJson.shuffle_state === 'boolean') {
        shuffle = playerJson.shuffle_state;
      }
    } catch {
      // Ignore optional player state parse error
    }
  }

  const queue = (data.queue || [])
    .filter((item) => Boolean(item && item.name))
    .slice(0, 18)
    .map((item, idx) => mapItem(item, idx));

  const currentlyPlaying =
    data.currently_playing && data.currently_playing.name
      ? mapItem(data.currently_playing, 0)
      : undefined;

  return { currentlyPlaying, queue, shuffle };
}

export async function playPlaylistViaSpotifyWebApi(
  sessionId: string | undefined,
  contextUri: string,
  preferredDeviceName: string,
  options?: { shuffle?: boolean }
): Promise<{ deviceName: string; shuffleApplied: boolean }> {
  const token = await getValidSpotifyAccessToken(sessionId);
  if (!token) {
    throw new Error('Spotify account is not connected.');
  }

  const { deviceId: targetDeviceId, deviceName: matchedDeviceName } = await resolveSpotifyDeviceId(
    token,
    preferredDeviceName
  );

  const query = targetDeviceId ? `?device_id=${encodeURIComponent(targetDeviceId)}` : '';
  let shuffleApplied = false;

  if (typeof options?.shuffle === 'boolean') {
    const shuffleParams = new URLSearchParams({ state: options.shuffle ? 'true' : 'false' });
    if (targetDeviceId) shuffleParams.set('device_id', targetDeviceId);
    const shufResp = await fetch(
      `https://api.spotify.com/v1/me/player/shuffle?${shuffleParams.toString()}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      }
    ).catch(() => null);
    shuffleApplied = Boolean(shufResp && (shufResp.ok || shufResp.status === 204));
  }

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

  // Some Spotify Connect devices only accept shuffle after playback starts; ensure it's applied
  if (typeof options?.shuffle === 'boolean' && !shuffleApplied) {
    const shuffleParams = new URLSearchParams({ state: options.shuffle ? 'true' : 'false' });
    if (targetDeviceId) shuffleParams.set('device_id', targetDeviceId);
    const retryResp = await fetch(
      `https://api.spotify.com/v1/me/player/shuffle?${shuffleParams.toString()}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      }
    ).catch(() => null);
    shuffleApplied = Boolean(retryResp && (retryResp.ok || retryResp.status === 204));
  }

  return { deviceName: matchedDeviceName, shuffleApplied };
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
