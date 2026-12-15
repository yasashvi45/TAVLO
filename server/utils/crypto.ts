import crypto from 'crypto';
import {promisify} from 'util';
import {envConfig, hasPersistentPickupCodeSecret} from '../config/env.ts';

const scryptAsync = promisify(crypto.scrypt);
const PICKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class PickupSecretNotConfiguredError extends Error {
  constructor() {
    super('PICKUP_CODE_SECRET must be configured in server environment secrets before pickup-code operations can run.');
    this.name = 'PickupSecretNotConfiguredError';
  }
}

function requirePickupCodeSecret(): string {
  if (!hasPersistentPickupCodeSecret()) {
    throw new PickupSecretNotConfiguredError();
  }
  return envConfig.pickupCodeSecret;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = (await scryptAsync(password, salt, expectedBuf.length)) as Buffer;
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function normalizePickupCode(code: string): string {
  return code.trim().toUpperCase();
}

export function generatePickupCode(): string {
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += PICKUP_ALPHABET[bytes[i] % PICKUP_ALPHABET.length];
  }
  return `TVL-${suffix}`;
}

export function hashPickupCode(businessId: string, rawCode: string): string {
  const secret = requirePickupCodeSecret();
  const normalized = normalizePickupCode(rawCode);
  return crypto
    .createHmac('sha256', secret)
    .update(`${businessId}:${normalized}`)
    .digest('hex');
}

function getEncryptionKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptPickupCode(rawCode: string): string {
  const secret = requirePickupCodeSecret();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(secret), iv);
  const encrypted = Buffer.concat([
    cipher.update(normalizePickupCode(rawCode), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPickupCode(ciphertext: string): string | null {
  if (!hasPersistentPickupCodeSecret()) {
    return null;
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    return null;
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(envConfig.pickupCodeSecret),
      Buffer.from(ivHex, 'hex'),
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

export function timingSafeEqualText(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

// ---------------------------------------------------------------------------
// DEMO-ONLY PICKUP CODE CRYPTO HELPERS (strictly for is_demo = TRUE records)
// ---------------------------------------------------------------------------
function getDemoPickupSecret(): string {
  return (
    (hasPersistentPickupCodeSecret() ? envConfig.pickupCodeSecret : '') ||
    process.env.DEMO_SESSION_SECRET?.trim() ||
    'tavlo-demo-sandbox-pickup-key-v1'
  );
}

export function hashDemoPickupCode(businessId: string, rawCode: string): string {
  const normalized = normalizePickupCode(rawCode);
  return crypto
    .createHmac('sha256', getDemoPickupSecret())
    .update(`demo:${businessId}:${normalized}`)
    .digest('hex');
}

export function encryptDemoPickupCode(rawCode: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(getDemoPickupSecret()), iv);
  const encrypted = Buffer.concat([
    cipher.update(normalizePickupCode(rawCode), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptDemoPickupCode(ciphertext: string): string | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    return decryptPickupCode(ciphertext);
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(getDemoPickupSecret()),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return decryptPickupCode(ciphertext);
  }
}

