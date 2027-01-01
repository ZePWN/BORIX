import crypto from 'node:crypto';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';
import {
  FULL_ADMIN_PERMISSIONS,
  NO_PERMISSIONS,
  ROLE_PRESET_PERMISSIONS,
} from '../src/shared/types.ts';
import type { PinSessionPolicy, UserPermissions, UserRolePreset } from '../src/shared/types.ts';
import { store } from './store.ts';

export const DEVICE_TRUST_COOKIE_NAME = 'borix_device_trust';
export const SESSION_AUTH_COOKIE_NAME = 'borix_session';

export interface SessionRecord {
  expiresAt: number | null; // null = never expire (listener PIN sessions only)
  role: 'admin' | 'user' | 'pending_2fa';
  userId?: string;
  deviceId?: string | null;
  userLabel: string;
}

export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const PENDING_2FA_SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const sessions = new Map<string, SessionRecord>();

// Simple sliding-window rate limiter for authentication & 2FA endpoints
const authRateMap = new Map<string, number[]>();

const ALSA_DEVICE_PATTERN = /^[a-zA-Z0-9_:,.-]{1,64}$/;
const PIN_PATTERN = /^[0-9]{4,8}$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;

export function isValidPinFormat(pin: string): boolean {
  return typeof pin === 'string' && PIN_PATTERN.test(pin.trim());
}

export function isValidUsername(username: string): boolean {
  return typeof username === 'string' && USERNAME_PATTERN.test(username.trim());
}

export function isValidPassword(password: string): boolean {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

export function hashPin(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(secret: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actualBuf = crypto.scryptSync(secret, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashTokenSha256(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function timingSafeEqualText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getEnvAdminPin(): string | null {
  const raw = process.env.BORIX_ADMIN_PIN?.trim();
  return raw && raw.length > 0 ? raw : null;
}

export function getClientRateKey(req: Request, bucket: string): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `${bucket}:${ip}`;
}

export function checkAuthRateLimit(
  key: string,
  maxAttempts = 12,
  windowMs = 15 * 60 * 1000
): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const entries = (authRateMap.get(key) || []).filter((ts) => ts > cutoff);
  if (entries.length === 0) {
    authRateMap.delete(key);
  } else {
    authRateMap.set(key, entries);
  }

  if (entries.length >= maxAttempts) {
    const oldest = entries[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

export function recordAuthFailure(key: string): void {
  const entries = authRateMap.get(key) || [];
  entries.push(Date.now());
  authRateMap.set(key, entries);
}

export function clearAuthFailures(key: string): void {
  authRateMap.delete(key);
}

export function isTrustedRequestOrigin(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader || typeof originHeader !== 'string') {
    // Allow non-browser or same-origin requests that do not send Origin only if custom header present
    return req.headers['x-requested-with'] === 'BORIX';
  }

  const allowedOrigins = new Set<string>();
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowedOrigins.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const customRedirectUrl = store.getSpotifyOAuthConfig()?.redirectUrl?.trim();
  if (customRedirectUrl) {
    try {
      allowedOrigins.add(new URL(customRedirectUrl).origin);
    } catch {
      // Ignore malformed stored redirectUrl
    }
  }

  const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
    .toString()
    .split(',')[0]
    .trim();
  if (host) {
    const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .toString()
      .split(',')[0]
      .trim();
    allowedOrigins.add(`${proto}://${host}`);
    allowedOrigins.add(`https://${host}`);
    allowedOrigins.add(`http://${host}`);
  }

  return allowedOrigins.has(originHeader);
}

export function createSession(
  role: 'admin' | 'user' | 'pending_2fa',
  userLabel: string,
  userId?: string,
  deviceId?: string | null,
  policyOverride?: PinSessionPolicy
): { token: string; expiresAt: number | null } {
  purgeExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  let expiresAt: number | null;

  if (role === 'admin') {
    expiresAt = now + ADMIN_SESSION_TTL_MS;
  } else if (role === 'pending_2fa') {
    expiresAt = now + PENDING_2FA_SESSION_TTL_MS;
  } else {
    const policy = policyOverride ?? store.getPinSessionPolicy();
    expiresAt = policy.mode === 'never' ? null : now + policy.durationMinutes * 60 * 1000;
  }

  const record: SessionRecord = {
    expiresAt,
    role,
    userId,
    deviceId: deviceId ?? null,
    userLabel,
  };
  sessions.set(token, record);

  if (role === 'user') {
    store.saveListenerSession({
      id: `sess-${crypto.randomBytes(6).toString('hex')}`,
      tokenHash: hashTokenSha256(token),
      role: 'user',
      userId,
      userLabel,
      deviceId: deviceId ?? null,
      createdAt: now,
      expiresAt,
    });
  }

  return { token, expiresAt };
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function extractSessionToken(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const cookieVal = req.cookies?.[SESSION_AUTH_COOKIE_NAME];
  if (typeof cookieVal === 'string' && cookieVal.trim().length >= 32) {
    return cookieVal.trim();
  }
  return null;
}

export function isCookieAuthenticatedRequest(req: Request): boolean {
  return !extractBearerToken(req) && typeof req.cookies?.[SESSION_AUTH_COOKIE_NAME] === 'string';
}

export function getValidSession(token: string | null): SessionRecord | null {
  if (!token) return null;
  const mem = sessions.get(token);
  if (mem) {
    if (mem.expiresAt !== null && Date.now() > mem.expiresAt) {
      sessions.delete(token);
      if (mem.role === 'user') {
        store.deleteListenerSessionByTokenHash(hashTokenSha256(token));
      }
      return null;
    }
    return mem;
  }

  // Fallback to persisted listener PIN session store (survives container restarts)
  const tokenHash = hashTokenSha256(token);
  const persisted = store.getListenerSessions().find((s) => s.tokenHash === tokenHash);
  if (!persisted) return null;
  if (persisted.expiresAt !== null && Date.now() > persisted.expiresAt) {
    store.deleteListenerSessionByTokenHash(tokenHash);
    return null;
  }
  const hydrated: SessionRecord = {
    expiresAt: persisted.expiresAt,
    role: 'user',
    userId: persisted.userId,
    deviceId: persisted.deviceId,
    userLabel: persisted.userLabel,
  };
  sessions.set(token, hydrated);
  return hydrated;
}

export function revokeSessionToken(token: string | null): void {
  if (!token) return;
  sessions.delete(token);
  store.deleteListenerSessionByTokenHash(hashTokenSha256(token));
}

export function revokeSessionsByRole(role: 'admin' | 'user' | 'pending_2fa'): void {
  for (const [key, value] of sessions.entries()) {
    if (value.role === role) {
      sessions.delete(key);
    }
  }
}

export function revokeSessionsForUser(userId: string): void {
  for (const [key, value] of sessions.entries()) {
    if (value.userId === userId) {
      sessions.delete(key);
    }
  }
  store.deleteListenerSessionsForUser(userId);
}

export function updateListenerSessionLabel(userId: string, newLabel: string): void {
  for (const [key, value] of sessions.entries()) {
    if (value.userId === userId && value.role === 'user') {
      sessions.set(key, { ...value, userLabel: newLabel });
    }
  }
}

export function getEffectiveUserProfile(session: {
  role: 'admin' | 'user' | 'pending_2fa';
  userId?: string;
} | null): { userRole: UserRolePreset | null; permissions: UserPermissions } {
  if (!session || session.role === 'pending_2fa') {
    return { userRole: null, permissions: { ...NO_PERMISSIONS } };
  }
  if (session.role === 'admin') {
    return { userRole: null, permissions: { ...FULL_ADMIN_PERMISSIONS } };
  }
  if (session.userId) {
    const userRecord = store.getUserPinById(session.userId);
    if (userRecord) {
      return {
        userRole: userRecord.role,
        permissions: { ...userRecord.permissions },
      };
    }
  }
  return {
    userRole: 'listener',
    permissions: { ...ROLE_PRESET_PERMISSIONS.listener },
  };
}

export function revokeSessionsForDevice(deviceId: string): void {
  for (const [key, value] of sessions.entries()) {
    if (value.deviceId === deviceId) {
      sessions.delete(key);
    }
  }
  store.deleteListenerSessionsForDevice(deviceId);
}

export function applyPinSessionPolicyToActiveSessions(policy: PinSessionPolicy): void {
  store.clampListenerSessionsToPolicy(policy);
  if (policy.mode === 'never') return;
  const maxExpiry = Date.now() + policy.durationMinutes * 60 * 1000;
  for (const [key, value] of sessions.entries()) {
    if (value.role === 'user' && (value.expiresAt === null || value.expiresAt > maxExpiry)) {
      sessions.set(key, { ...value, expiresAt: maxExpiry });
    }
  }
}

function purgeExpiredSessions(): void {
  const now = Date.now();
  for (const [key, value] of sessions.entries()) {
    if (value.expiresAt !== null && now > value.expiresAt) {
      sessions.delete(key);
    }
  }
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (isCookieAuthenticatedRequest(req) && !isTrustedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin.' });
    return;
  }
  const session = getValidSession(extractSessionToken(req));
  if (!session) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  if (session.role === 'pending_2fa') {
    res.status(403).json({ error: 'Complete mandatory 2FA setup before accessing Back-Office.' });
    return;
  }
  if (session.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required for Back-Office actions.' });
    return;
  }
  next();
}

export function requireAdminOrPending2fa(req: Request, res: Response, next: NextFunction): void {
  if (isCookieAuthenticatedRequest(req) && !isTrustedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin.' });
    return;
  }
  const session = getValidSession(extractSessionToken(req));
  if (!session) {
    res.status(401).json({ error: 'Admin sign-in required to configure 2FA.' });
    return;
  }
  if (session.role !== 'admin' && session.role !== 'pending_2fa') {
    res.status(403).json({ error: 'Admin privileges required.' });
    return;
  }
  next();
}

export function createListenerAuthMiddleware(options: {
  isDeviceTrusted: (req: Request) => boolean;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      isCookieAuthenticatedRequest(req) &&
      !isTrustedRequestOrigin(req)
    ) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const session = getValidSession(extractSessionToken(req));
    if (!session) {
      res.status(401).json({ error: 'Sign in to control BORIX.' });
      return;
    }

    if (session.role === 'pending_2fa') {
      res.status(403).json({ error: 'Complete mandatory 2FA setup before controlling BORIX.' });
      return;
    }

    // Admin sessions (Username + Password + 2FA) work on any device, including untrusted ones
    if (session.role === 'admin') {
      next();
      return;
    }

    // Listener PIN sessions are strictly limited to authorized devices
    if (!options.isDeviceTrusted(req)) {
      res.status(403).json({
        error: 'This device is not authorized for PIN access. An Admin must authorize it first.',
      });
      return;
    }

    next();
  };
}

export function createPermissionMiddleware(
  permission: keyof UserPermissions,
  options: { isDeviceTrusted: (req: Request) => boolean }
) {
  const friendlyLabels: Record<keyof UserPermissions, string> = {
    playback: 'playback and station controls',
    spotify: 'Spotify playlists and reshuffle',
    volume: 'volume and mute controls',
    schedules: 'sleep and wake schedules',
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      isCookieAuthenticatedRequest(req) &&
      !isTrustedRequestOrigin(req)
    ) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const session = getValidSession(extractSessionToken(req));
    if (!session) {
      res.status(401).json({ error: 'Sign in to control BORIX.' });
      return;
    }
    if (session.role === 'pending_2fa') {
      res.status(403).json({ error: 'Complete mandatory 2FA setup before controlling BORIX.' });
      return;
    }
    if (session.role === 'admin') {
      next();
      return;
    }
    if (!options.isDeviceTrusted(req)) {
      res.status(403).json({
        error: 'This device is not authorized for PIN access. An Admin must authorize it first.',
      });
      return;
    }

    const { permissions } = getEffectiveUserProfile(session);
    if (!permissions[permission]) {
      res.status(403).json({
        error: `Your PIN does not have permission for ${friendlyLabels[permission]}.`,
      });
      return;
    }
    next();
  };
}

export function isValidAlsaDevice(device: string): boolean {
  if (typeof device !== 'string') return false;
  const trimmed = device.trim();
  return trimmed.length > 0 && ALSA_DEVICE_PATTERN.test(trimmed);
}

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const octets = lower.split('.').map(Number);
    const [a, b] = octets;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipType === 6) {
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      lower.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
  }

  return false;
}

export function validateExternalHttpUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { ok: false, error: 'URL is required.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 512) {
    return { ok: false, error: 'URL is too long.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Please enter a valid http:// or https:// URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded URL credentials are not permitted.' };
  }

  if (!parsed.hostname || isBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, or local-only hostnames are not permitted.' };
  }

  return { ok: true, url: parsed.toString() };
}

export function validateSpotifyBridgeRequest(req: Request): boolean {
  const configuredToken = process.env.BORIX_INTERNAL_TOKEN?.trim();
  const provided = typeof req.headers['x-borix-token'] === 'string'
    ? req.headers['x-borix-token'].trim()
    : '';

  if (configuredToken && configuredToken.length > 0) {
    return provided.length > 0 && timingSafeEqualText(provided, configuredToken);
  }

  // Fallback when BORIX_INTERNAL_TOKEN is unset: only allow loopback requests
  const remote = req.socket.remoteAddress || '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}
