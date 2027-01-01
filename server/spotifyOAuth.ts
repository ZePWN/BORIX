import crypto from 'node:crypto';
import type {
  SpotifyCredentialSource,
  SpotifyOAuthConfigPublic,
  SpotifyOAuthStatus,
  SpotifyRedirectSource,
  SpotifyWebPlaylist,
} from '../src/shared/types.ts';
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

export function validateAndNormalizeRedirectUrl(
  raw: string
): { ok: true; redirectUrl: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, redirectUrl: '' };
  }
  if (trimmed.length > 512) {
    return { ok: false, error: 'Redirect URL is too long (max 512 characters).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Enter a valid http:// or https:// Redirect URL (e.g. https://borix.local/auth/callback).',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Redirect URL must start with http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Redirect URL cannot contain embedded credentials.' };
  }
  if (parsed.hash) {
    return { ok: false, error: 'Redirect URL cannot contain a URL fragment (#).' };
  }
  if (parsed.search) {
    return { ok: false, error: 'Redirect URL cannot contain query parameters.' };
  }
  if (parsed.pathname === '/' || parsed.pathname === '') {
    parsed.pathname = '/auth/callback';
  } else {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }
  return { ok: true, redirectUrl: parsed.toString() };
}

export interface EffectiveSpotifyCredentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fallbackRedirectUri: string;
  backofficeClientId: string;
  hasBackofficeClientSecret: boolean;
  backofficeRedirectUrl: string;
  clientIdSource: SpotifyCredentialSource;
  clientSecretSource: SpotifyCredentialSource;
  redirectUrlSource: SpotifyRedirectSource;
  updatedAt?: string;
}

export function getEffectiveSpotifyCredentials(
  callbackPath = '/auth/callback'
): EffectiveSpotifyCredentials {
  const stored = store.getSpotifyOAuthConfig();
  const envClientId = process.env['SPOTIFY_CLIENT_ID']?.trim() || '';
  const envClientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim() || '';
  const envAppUrl = process.env['APP_URL']?.trim() || '';
  const fallbackRedirectUri = `${getAppUrl()}${callbackPath}`;

  const backofficeClientId = stored?.clientId?.trim() || '';
  const decryptedStoredSecret = stored?.clientSecretEnc
    ? decryptSecret(stored.clientSecretEnc)?.trim() || ''
    : '';
  const hasBackofficeClientSecret = Boolean(decryptedStoredSecret);

  let backofficeRedirectUrl = '';
  if (stored?.redirectUrl?.trim()) {
    const validated = validateAndNormalizeRedirectUrl(stored.redirectUrl);
    if (validated.ok && validated.redirectUrl) {
      backofficeRedirectUrl = validated.redirectUrl;
    }
  }

  const clientId = backofficeClientId || envClientId;
  const clientSecret = decryptedStoredSecret || envClientSecret;
  const redirectUri =
    callbackPath === '/auth/callback' && backofficeRedirectUrl
      ? backofficeRedirectUrl
      : fallbackRedirectUri;

  const clientIdSource: SpotifyCredentialSource = backofficeClientId
    ? 'backoffice'
    : envClientId
      ? 'env'
      : 'none';
  const clientSecretSource: SpotifyCredentialSource = hasBackofficeClientSecret
    ? 'backoffice'
    : envClientSecret
      ? 'env'
      : 'none';
  const redirectUrlSource: SpotifyRedirectSource = backofficeRedirectUrl
    ? 'backoffice'
    : envAppUrl
      ? 'env'
      : 'default';

  return {
    clientId,
    clientSecret,
    redirectUri,
    fallbackRedirectUri,
    backofficeClientId,
    hasBackofficeClientSecret,
    backofficeRedirectUrl,
    clientIdSource,
    clientSecretSource,
    redirectUrlSource,
    updatedAt: stored?.updatedAt,
  };
}

export function getSpotifyOAuthConfigPublic(): SpotifyOAuthConfigPublic {
  const creds = getEffectiveSpotifyCredentials('/auth/callback');
  return {
    clientId: creds.clientId,
    backofficeClientId: creds.backofficeClientId,
    clientIdSource: creds.clientIdSource,
    hasClientSecret: Boolean(creds.clientSecret),
    hasBackofficeClientSecret: creds.hasBackofficeClientSecret,
    clientSecretSource: creds.clientSecretSource,
    redirectUrl: creds.backofficeRedirectUrl,
    effectiveRedirectUri: creds.redirectUri,
    fallbackRedirectUri: creds.fallbackRedirectUri,
    redirectUrlSource: creds.redirectUrlSource,
    configured: Boolean(creds.clientId && creds.clientSecret),
    hasBackofficeOverrides: Boolean(
      creds.backofficeClientId || creds.hasBackofficeClientSecret || creds.backofficeRedirectUrl
    ),
    updatedAt: creds.updatedAt,
  };
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    if (originHeader === getExpectedOrigin()) return true;
    const creds = getEffectiveSpotifyCredentials('/auth/callback');
    if (creds.backofficeRedirectUrl) {
      return originHeader === new URL(creds.backofficeRedirectUrl).origin;
    }
    return false;
  } catch {
    return false;
  }
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return getEffectiveSpotifyCredentials(callbackPath).redirectUri;
}

export function isSpotifyOAuthConfigured(): boolean {
  const creds = getEffectiveSpotifyCredentials('/auth/callback');
  return Boolean(creds.clientId && creds.clientSecret);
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
  const { clientId, clientSecret } = getEffectiveSpotifyCredentials('/auth/callback');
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

interface SpotifyTrackBrief {
  id: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  uri?: string;
}

interface PlaylistTracksCacheEntry {
  uriSet: Set<string>;
  orderedTracks: SpotifyTrackBrief[];
  fetchedAt: number;
}

const PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000;

function getPlaylistTrackCache(): Map<string, PlaylistTracksCacheEntry> {
  const g = globalThis as typeof globalThis & {
    __borixSpotifyPlaylistTrackCache?: Map<string, PlaylistTracksCacheEntry>;
  };
  return (g.__borixSpotifyPlaylistTrackCache ??= new Map());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractPlaylistIdFromUri(uri?: string | null): string | null {
  if (!uri) return null;
  const match = uri.trim().match(/^spotify:playlist:([a-zA-Z0-9]{10,40})$/);
  return match ? match[1] : null;
}

async function spotifyApiFetch(
  url: string,
  init: RequestInit = {},
  sessionId?: string
): Promise<{ resp: globalThis.Response; token: string } | null> {
  let token = await getValidSpotifyAccessToken(sessionId);
  if (!token) return null;

  const buildHeaders = (accessToken: string): Record<string, string> => ({
    Accept: 'application/json',
    ...((init.headers as Record<string, string> | undefined) || {}),
    Authorization: `Bearer ${accessToken}`,
  });

  let resp = await fetch(url, {
    ...init,
    headers: buildHeaders(token),
  });

  if (resp.status === 401) {
    const refreshed = await getValidSpotifyAccessToken(sessionId, { forceRefresh: true });
    if (refreshed) {
      token = refreshed;
      resp = await fetch(url, {
        ...init,
        headers: buildHeaders(token),
      });
    }
  }

  return { resp, token };
}

interface ResolvedPiDevice {
  deviceId: string;
  deviceName: string;
  isActive: boolean;
}

/**
 * Strictly resolves ONLY the Raspberry Pi (BORIX) Spotify Connect receiver.
 * Never falls back to a phone, desktop, or last-used third-party device.
 */
async function resolveRaspberryPiDevice(
  sessionId: string | undefined,
  preferredDeviceName: string
): Promise<{ device: ResolvedPiDevice | null; availableNames: string[] }> {
  const result = await spotifyApiFetch(
    'https://api.spotify.com/v1/me/player/devices',
    { method: 'GET' },
    sessionId
  );
  if (!result || !result.resp.ok) {
    return { device: null, availableNames: [] };
  }

  const devData = (await result.resp.json().catch(() => ({}))) as {
    devices?: Array<{ id?: string; name?: string; is_active?: boolean; type?: string }>;
  };
  const devices = (devData.devices || []).filter((d) => Boolean(d?.id && d?.name));
  const availableNames = devices.map((d) => d.name!).filter(Boolean);

  const preferredLower = preferredDeviceName.trim().toLowerCase();

  // 1. Exact case-insensitive match for configured device name (e.g. "BORIX")
  const exactMatch = devices.find((d) => d.name!.trim().toLowerCase() === preferredLower);
  // 2. Partial match containing "borix" or configured device name (>= 3 chars)
  const partialMatch = devices.find((d) => {
    const lower = d.name!.trim().toLowerCase();
    if (lower.includes('borix')) return true;
    return preferredLower.length >= 3 && lower.includes(preferredLower);
  });

  const chosen = exactMatch || partialMatch;
  if (!chosen?.id) {
    return { device: null, availableNames };
  }

  return {
    device: {
      deviceId: chosen.id,
      deviceName: chosen.name || preferredDeviceName,
      isActive: Boolean(chosen.is_active),
    },
    availableNames,
  };
}

function buildPiOfflineError(preferredDeviceName: string, availableNames: string[]): string {
  const seenSuffix =
    availableNames.length > 0
      ? ` (Spotify currently sees: ${availableNames.slice(0, 3).join(', ')})`
      : '';
  return `Raspberry Pi receiver "${preferredDeviceName}" is offline or not signed in to Spotify Connect${seenSuffix}. Start or sign in to Spotify Soloist on your Raspberry Pi first.`;
}

async function transferPlaybackToDevice(
  sessionId: string | undefined,
  deviceId: string,
  play: boolean
): Promise<boolean> {
  const result = await spotifyApiFetch(
    'https://api.spotify.com/v1/me/player',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_ids: [deviceId], play }),
    },
    sessionId
  );
  return Boolean(result && (result.resp.ok || result.resp.status === 204));
}

export async function setSpotifyShuffleViaWebApi(
  sessionId: string | undefined,
  enabled: boolean,
  preferredDeviceName: string
): Promise<boolean> {
  const { device } = await resolveRaspberryPiDevice(sessionId, preferredDeviceName);
  if (!device) return false;

  const params = new URLSearchParams({
    state: enabled ? 'true' : 'false',
    device_id: device.deviceId,
  });

  const result = await spotifyApiFetch(
    `https://api.spotify.com/v1/me/player/shuffle?${params.toString()}`,
    { method: 'PUT' },
    sessionId
  );

  return Boolean(result && (result.resp.ok || result.resp.status === 204));
}

export async function setSpotifyVolumeViaWebApi(
  sessionId: string | undefined,
  volumePercent: number,
  preferredDeviceName: string
): Promise<boolean> {
  const { device } = await resolveRaspberryPiDevice(sessionId, preferredDeviceName);
  if (!device) return false;

  const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
  const params = new URLSearchParams({
    volume_percent: String(clamped),
    device_id: device.deviceId,
  });

  const result = await spotifyApiFetch(
    `https://api.spotify.com/v1/me/player/volume?${params.toString()}`,
    { method: 'PUT' },
    sessionId
  );

  return Boolean(result && (result.resp.ok || result.resp.status === 204));
}

export async function controlSpotifyPlaybackViaWebApi(
  sessionId: string | undefined,
  action: 'pause' | 'resume' | 'next' | 'prev',
  preferredDeviceName: string
): Promise<{ ok: boolean; error?: string; deviceName?: string }> {
  const { device, availableNames } = await resolveRaspberryPiDevice(
    sessionId,
    preferredDeviceName
  );
  if (!device) {
    return {
      ok: false,
      error: buildPiOfflineError(preferredDeviceName, availableNames),
    };
  }

  const query = `?device_id=${encodeURIComponent(device.deviceId)}`;

  // If resuming while the Raspberry Pi is not yet the active Spotify Connect device,
  // explicitly transfer playback to the Pi with play: true so audio never resumes on a phone/laptop.
  if (action === 'resume' && !device.isActive) {
    const transferred = await transferPlaybackToDevice(sessionId, device.deviceId, true);
    if (transferred) {
      return { ok: true, deviceName: device.deviceName };
    }
  }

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

  const attempt = await spotifyApiFetch(url, { method }, sessionId);
  if (!attempt) {
    return { ok: false, error: 'Spotify account is not connected.' };
  }

  if (attempt.resp.ok || attempt.resp.status === 204) {
    return { ok: true, deviceName: device.deviceName };
  }

  // If the Pi wasn't active yet when next/prev/resume was clicked, transfer to Pi and retry once
  if (
    (attempt.resp.status === 404 || attempt.resp.status === 403) &&
    action !== 'pause' &&
    !device.isActive
  ) {
    const transferred = await transferPlaybackToDevice(sessionId, device.deviceId, false);
    if (transferred) {
      await sleep(350);
      const retry = await spotifyApiFetch(url, { method }, sessionId);
      if (retry && (retry.resp.ok || retry.resp.status === 204)) {
        return { ok: true, deviceName: device.deviceName };
      }
    }
  }

  // Pausing an already-paused Spotify Connect receiver returns 403 Restriction violated — treat gracefully
  if (action === 'pause' && attempt.resp.status === 403) {
    const errText = await attempt.resp.text().catch(() => '');
    if (errText.toLowerCase().includes('restriction')) {
      return { ok: true, deviceName: device.deviceName };
    }
  }

  const errBody = await attempt.resp.text().catch(() => '');
  return {
    ok: false,
    error: `Spotify ${action} failed (${attempt.resp.status})${
      errBody ? `: ${errBody.slice(0, 120)}` : ''
    }`,
  };
}

interface SpotifyApiTrackItem {
  id?: string;
  name?: string;
  uri?: string;
  duration_ms?: number;
  artists?: Array<{ name?: string }>;
  album?: { name?: string; images?: Array<{ url?: string }> };
  show?: { name?: string; images?: Array<{ url?: string }> };
  images?: Array<{ url?: string }>;
}

function mapSpotifyTrackItem(item: SpotifyApiTrackItem, index: number): SpotifyTrackBrief {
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
}

async function fetchPlaylistTrackFilter(
  playlistUri: string,
  sessionId?: string
): Promise<PlaylistTracksCacheEntry | null> {
  const playlistId = extractPlaylistIdFromUri(playlistUri);
  if (!playlistId) return null;

  const cache = getPlaylistTrackCache();
  const existing = cache.get(playlistId);
  if (existing && Date.now() - existing.fetchedAt < PLAYLIST_CACHE_TTL_MS) {
    return existing;
  }

  const uriSet = new Set<string>();
  const orderedTracks: SpotifyTrackBrief[] = [];
  let nextUrl: string | null =
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(
      playlistId
    )}/tracks?limit=100&fields=items(track(id,uri,name,artists(name),album(name,images))),next`;
  let pages = 0;

  try {
    while (nextUrl && pages < 5) {
      pages += 1;
      const res = await spotifyApiFetch(nextUrl, { method: 'GET' }, sessionId);
      if (!res || !res.resp.ok) break;
      const json = (await res.resp.json().catch(() => ({}))) as {
        items?: Array<{ track?: SpotifyApiTrackItem | null }>;
        next?: string | null;
      };
      for (const entry of json.items || []) {
        const track = entry?.track;
        if (!track?.uri || !track.name) continue;
        uriSet.add(track.uri);
        orderedTracks.push(mapSpotifyTrackItem(track, orderedTracks.length));
      }
      nextUrl =
        typeof json.next === 'string' && json.next.startsWith('https://api.spotify.com/')
          ? json.next
          : null;
    }
  } catch {
    // Ignore transient playlist fetch errors
  }

  if (uriSet.size === 0) return null;

  // Cap cache size to avoid unbounded memory usage on Raspberry Pi
  if (cache.size > 30) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }

  const entry: PlaylistTracksCacheEntry = {
    uriSet,
    orderedTracks,
    fetchedAt: Date.now(),
  };
  cache.set(playlistId, entry);
  return entry;
}

export async function fetchSpotifyQueueViaWebApi(
  sessionId?: string,
  options?: { expectedContextUri?: string }
): Promise<{
  currentlyPlaying?: SpotifyTrackBrief;
  queue: SpotifyTrackBrief[];
  shuffle?: boolean;
  contextUri?: string;
  isPlaying?: boolean;
  deviceName?: string;
  progress?: { positionMs: number; durationMs: number; syncedAt: number };
  contextMismatch?: boolean;
  filteredToPlaylist?: boolean;
}> {
  const [queueCall, playerCall] = await Promise.all([
    spotifyApiFetch('https://api.spotify.com/v1/me/player/queue', { method: 'GET' }, sessionId),
    spotifyApiFetch('https://api.spotify.com/v1/me/player', { method: 'GET' }, sessionId).catch(
      () => null
    ),
  ]);

  if (!queueCall) {
    throw new Error('Connect your Spotify account to view the live Up Next queue.');
  }

  const queueResp = queueCall.resp;
  const playerResp = playerCall?.resp ?? null;

  if (queueResp.status === 401) {
    if (!hasConnectedSpotifyAccount()) {
      throw new Error('Spotify access was revoked. Please reconnect your Spotify account.');
    }
    throw new Error('Spotify authorization needs to be refreshed. Try again or reconnect Spotify.');
  }

  if (!queueResp.ok) {
    throw new Error(`Spotify queue unavailable (${queueResp.status}).`);
  }

  const data = (await queueResp.json()) as {
    currently_playing?: SpotifyApiTrackItem | null;
    queue?: SpotifyApiTrackItem[];
  };

  let shuffle: boolean | undefined;
  let playerContextUri: string | undefined;
  let isPlaying: boolean | undefined;
  let deviceName: string | undefined;
  let playerProgressMs: number | undefined;
  let playerDurationMs: number | undefined;

  if (playerResp && playerResp.ok && playerResp.status !== 204) {
    try {
      const playerJson = (await playerResp.json()) as {
        shuffle_state?: boolean;
        is_playing?: boolean;
        progress_ms?: number | null;
        context?: { uri?: string } | null;
        device?: { name?: string } | null;
        item?: { duration_ms?: number } | null;
      };
      if (typeof playerJson.shuffle_state === 'boolean') {
        shuffle = playerJson.shuffle_state;
      }
      if (typeof playerJson.is_playing === 'boolean') {
        isPlaying = playerJson.is_playing;
      }
      if (typeof playerJson.progress_ms === 'number' && Number.isFinite(playerJson.progress_ms)) {
        playerProgressMs = Math.max(0, Math.round(playerJson.progress_ms));
      }
      if (
        typeof playerJson.item?.duration_ms === 'number' &&
        Number.isFinite(playerJson.item.duration_ms) &&
        playerJson.item.duration_ms > 0
      ) {
        playerDurationMs = Math.round(playerJson.item.duration_ms);
      }
      if (typeof playerJson.context?.uri === 'string' && playerJson.context.uri.trim()) {
        playerContextUri = playerJson.context.uri.trim();
      }
      if (typeof playerJson.device?.name === 'string' && playerJson.device.name.trim()) {
        deviceName = playerJson.device.name.trim();
      }
    } catch {
      // Ignore optional player state parse error
    }
  }

  const fallbackQueueDur =
    typeof data.currently_playing?.duration_ms === 'number' &&
    Number.isFinite(data.currently_playing.duration_ms) &&
    data.currently_playing.duration_ms > 0
      ? Math.round(data.currently_playing.duration_ms)
      : undefined;
  const resolvedDurationMs = playerDurationMs ?? fallbackQueueDur;
  const progress =
    resolvedDurationMs && resolvedDurationMs > 0 && playerProgressMs !== undefined
      ? {
          positionMs: Math.min(resolvedDurationMs, playerProgressMs),
          durationMs: resolvedDurationMs,
          syncedAt: Date.now(),
        }
      : undefined;

  const expectedPlaylistUri = extractPlaylistIdFromUri(options?.expectedContextUri)
    ? options?.expectedContextUri?.trim()
    : undefined;

  // If BORIX just launched a specific playlist and Spotify's /me/player still reports
  // a different context (propagation lag), do NOT leak tracks from the previous playlist!
  if (expectedPlaylistUri && playerContextUri && playerContextUri !== expectedPlaylistUri) {
    return {
      currentlyPlaying: undefined,
      queue: [],
      shuffle,
      contextUri: playerContextUri,
      isPlaying,
      deviceName,
      contextMismatch: true,
      filteredToPlaylist: true,
    };
  }

  const currentlyPlaying =
    data.currently_playing && data.currently_playing.name
      ? mapSpotifyTrackItem(data.currently_playing, 0)
      : undefined;

  const activePlaylistUri = extractPlaylistIdFromUri(playerContextUri)
    ? playerContextUri
    : expectedPlaylistUri;

  const rawQueue = (data.queue || [])
    .filter((item) => Boolean(item && item.name))
    .map((item, idx) => mapSpotifyTrackItem(item, idx));

  const dedupeQueue = (items: SpotifyTrackBrief[], current?: SpotifyTrackBrief): SpotifyTrackBrief[] => {
    const seen = new Set<string>();
    const out: SpotifyTrackBrief[] = [];
    for (const track of items) {
      if (current?.uri && track.uri && track.uri === current.uri) continue;
      if (
        current &&
        track.title.toLowerCase() === current.title.toLowerCase() &&
        track.artist.toLowerCase() === current.artist.toLowerCase()
      ) {
        continue;
      }
      const key = track.uri || `${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(track);
      if (out.length >= 18) break;
    }
    return out;
  };

  if (activePlaylistUri) {
    const playlistFilter = await fetchPlaylistTrackFilter(activePlaylistUri, sessionId);
    if (playlistFilter) {
      // If Spotify hasn't reported playerContextUri yet AND currentlyPlaying isn't in the
      // newly selected playlist, treat as propagation lag rather than showing wrong songs.
      if (
        expectedPlaylistUri &&
        !playerContextUri &&
        currentlyPlaying?.uri &&
        !playlistFilter.uriSet.has(currentlyPlaying.uri)
      ) {
        return {
          currentlyPlaying: undefined,
          queue: [],
          shuffle,
          contextUri: playerContextUri,
          isPlaying,
          deviceName,
          contextMismatch: true,
          filteredToPlaylist: true,
        };
      }

      const strictlyInPlaylist = dedupeQueue(
        rawQueue.filter((item) => Boolean(item.uri && playlistFilter.uriSet.has(item.uri))),
        currentlyPlaying
      );

      // If Spotify's queue endpoint returned empty while playing sequentially (shuffle off),
      // derive the exact upcoming tracks from the playlist order after the current track.
      let finalQueue = strictlyInPlaylist;
      if (finalQueue.length === 0 && shuffle === false && currentlyPlaying?.uri) {
        const curIdx = playlistFilter.orderedTracks.findIndex(
          (t) => t.uri === currentlyPlaying.uri
        );
        if (curIdx !== -1) {
          finalQueue = playlistFilter.orderedTracks.slice(curIdx + 1, curIdx + 19);
        }
      }

      return {
        currentlyPlaying,
        queue: finalQueue,
        shuffle,
        contextUri: playerContextUri || activePlaylistUri,
        isPlaying,
        deviceName,
        progress,
        contextMismatch: false,
        filteredToPlaylist: true,
      };
    }
  }

  return {
    currentlyPlaying,
    queue: dedupeQueue(rawQueue, currentlyPlaying),
    shuffle,
    contextUri: playerContextUri,
    isPlaying,
    deviceName,
    progress,
    contextMismatch: false,
    filteredToPlaylist: false,
  };
}

export async function playPlaylistViaSpotifyWebApi(
  sessionId: string | undefined,
  contextUri: string,
  preferredDeviceName: string,
  options?: { shuffle?: boolean; wakeUpReceiver?: () => Promise<boolean> }
): Promise<{ deviceName: string; deviceId: string; shuffleApplied: boolean }> {
  let { device, availableNames } = await resolveRaspberryPiDevice(
    sessionId,
    preferredDeviceName
  );

  // If Soloist is idle on the Raspberry Pi, Spotify's cloud device list may omit it
  // until Soloist wakes up via local transfer — attempt one wake-up and re-check.
  if (!device && options?.wakeUpReceiver) {
    const woke = await options.wakeUpReceiver().catch(() => false);
    if (woke) {
      await sleep(1100);
      const retryLookup = await resolveRaspberryPiDevice(sessionId, preferredDeviceName);
      device = retryLookup.device;
      availableNames = retryLookup.availableNames;
    }
  }

  if (!device) {
    throw new Error(buildPiOfflineError(preferredDeviceName, availableNames));
  }

  // Always transfer Spotify Connect playback onto the Raspberry Pi FIRST so audio
  // starts on BORIX instead of resuming on whatever phone/laptop was last used.
  const transferred = await transferPlaybackToDevice(sessionId, device.deviceId, false);
  if (transferred) {
    await sleep(350);
  }

  const query = `?device_id=${encodeURIComponent(device.deviceId)}`;
  let shuffleApplied = false;

  if (typeof options?.shuffle === 'boolean') {
    const shuffleParams = new URLSearchParams({
      state: options.shuffle ? 'true' : 'false',
      device_id: device.deviceId,
    });
    const shufRes = await spotifyApiFetch(
      `https://api.spotify.com/v1/me/player/shuffle?${shuffleParams.toString()}`,
      { method: 'PUT' },
      sessionId
    ).catch(() => null);
    shuffleApplied = Boolean(shufRes && (shufRes.resp.ok || shufRes.resp.status === 204));
  }

  const playCall = await spotifyApiFetch(
    `https://api.spotify.com/v1/me/player/play${query}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context_uri: contextUri }),
    },
    sessionId
  );

  if (!playCall) {
    throw new Error('Spotify account is not connected.');
  }

  const playResp = playCall.resp;

  if (playResp.status === 404) {
    throw new Error(buildPiOfflineError(preferredDeviceName, availableNames));
  }
  if (playResp.status === 403) {
    throw new Error(
      'Spotify Premium or an active Soloist session on your Raspberry Pi is required to trigger remote playback.'
    );
  }
  if (!playResp.ok && playResp.status !== 204) {
    const errText = await playResp.text().catch(() => '');
    throw new Error(`Spotify playback failed (${playResp.status}): ${errText.slice(0, 120)}`);
  }

  // Some Spotify Connect devices only accept shuffle after playback starts; ensure it's applied
  if (typeof options?.shuffle === 'boolean' && !shuffleApplied) {
    const shuffleParams = new URLSearchParams({
      state: options.shuffle ? 'true' : 'false',
      device_id: device.deviceId,
    });
    const retryRes = await spotifyApiFetch(
      `https://api.spotify.com/v1/me/player/shuffle?${shuffleParams.toString()}`,
      { method: 'PUT' },
      sessionId
    ).catch(() => null);
    shuffleApplied = Boolean(retryRes && (retryRes.resp.ok || retryRes.resp.status === 204));
  }

  return { deviceName: device.deviceName, deviceId: device.deviceId, shuffleApplied };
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
