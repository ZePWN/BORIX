import crypto from 'node:crypto';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';

export interface SessionRecord {
  expiresAt: number;
  role: 'admin' | 'user';
  userId?: string;
  userLabel: string;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const sessions = new Map<string, SessionRecord>();

const ALSA_DEVICE_PATTERN = /^[a-zA-Z0-9_:,.-]{1,64}$/;
const PIN_PATTERN = /^[0-9]{4,8}$/;

export function isValidPinFormat(pin: string): boolean {
  return typeof pin === 'string' && PIN_PATTERN.test(pin.trim());
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actualBuf = crypto.scryptSync(pin, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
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

export function createSession(
  role: 'admin' | 'user',
  userLabel: string,
  userId?: string
): string {
  purgeExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    expiresAt: Date.now() + SESSION_TTL_MS,
    role,
    userId,
    userLabel,
  });
  return token;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function getValidSession(token: string | null): SessionRecord | null {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return session;
}

export function revokeSessionToken(token: string | null): void {
  if (token) {
    sessions.delete(token);
  }
}

export function revokeSessionsByRole(role: 'admin' | 'user'): void {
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
}

function purgeExpiredSessions(): void {
  const now = Date.now();
  for (const [key, value] of sessions.entries()) {
    if (now > value.expiresAt) {
      sessions.delete(key);
    }
  }
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const session = getValidSession(extractBearerToken(req));
  if (!session) {
    res.status(401).json({ error: 'Admin PIN authentication required.' });
    return;
  }
  if (session.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required for Back-Office actions.' });
    return;
  }
  next();
}

export function createListenerAuthMiddleware(isPinRequired: () => boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isPinRequired()) {
      next();
      return;
    }
    const session = getValidSession(extractBearerToken(req));
    if (!session) {
      res.status(401).json({ error: 'PIN authentication required to access BORIX.' });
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
