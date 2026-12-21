import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

const DATA_DIR = path.resolve(
  process.env.BORIX_DATA_DIR?.trim() || path.join(process.cwd(), 'data')
);
const LOCAL_KEY_FILE = path.resolve(DATA_DIR, '.borix-key');

if (!LOCAL_KEY_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Resolved key path escaped data directory.');
}

let cachedEncryptionKey: Buffer | null = null;

function getEncryptionKey(): Buffer {
  if (cachedEncryptionKey) return cachedEncryptionKey;

  const envKey = process.env.BORIX_AUTH_ENCRYPTION_KEY?.trim();
  if (envKey && envKey.length >= 16) {
    cachedEncryptionKey = crypto.createHash('sha256').update(envKey, 'utf8').digest();
    return cachedEncryptionKey;
  }

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (fs.existsSync(LOCAL_KEY_FILE)) {
    const rawHex = fs.readFileSync(LOCAL_KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(rawHex)) {
      cachedEncryptionKey = Buffer.from(rawHex, 'hex');
      return cachedEncryptionKey;
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(LOCAL_KEY_FILE, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  cachedEncryptionKey = generated;
  return cachedEncryptionKey;
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string | null {
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function decodeBase32(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function buildOtpAuthUri(username: string, secret: string, issuer = 'BORIX'): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(username)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function computeHotp(secretBytes: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', secretBytes).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  lastUsedStep?: number | null
): { valid: boolean; step?: number } {
  const code = rawCode.replace(/\s+/g, '');
  if (!/^[0-9]{6}$/.test(code)) {
    return { valid: false };
  }

  const secretBytes = decodeBase32(secretBase32);
  if (secretBytes.length < 10) {
    return { valid: false };
  }

  const currentStep = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
  const codeBuf = Buffer.from(code, 'utf8');

  for (let offset = -1; offset <= 1; offset += 1) {
    const candidateStep = currentStep + offset;
    if (typeof lastUsedStep === 'number' && candidateStep <= lastUsedStep) {
      continue;
    }
    const expected = computeHotp(secretBytes, candidateStep);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      expectedBuf.length === codeBuf.length &&
      crypto.timingSafeEqual(expectedBuf, codeBuf)
    ) {
      return { valid: true, step: candidateStep };
    }
  }

  return { valid: false };
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j += 1) {
      raw += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function parseDevicePlatform(userAgent: string | undefined): string {
  const ua = (userAgent || '').toLowerCase();
  let os = 'Unknown OS';
  if (ua.includes('iphone')) os = 'iPhone';
  else if (ua.includes('ipad')) os = 'iPad';
  else if (ua.includes('android')) os = 'Android';
  else if (ua.includes('mac os') || ua.includes('macintosh')) os = 'macOS';
  else if (ua.includes('windows')) os = 'Windows';
  else if (ua.includes('linux')) os = 'Linux';

  let browser = 'Browser';
  if (ua.includes('edg/')) browser = 'Edge';
  else if (ua.includes('firefox/')) browser = 'Firefox';
  else if (ua.includes('crios/') || ua.includes('chrome/')) browser = 'Chrome';
  else if (ua.includes('safari/')) browser = 'Safari';

  return `${browser} · ${os}`;
}
