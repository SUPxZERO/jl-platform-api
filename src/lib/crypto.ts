import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import * as OTPAuth from 'otpauth';
import { env } from '../config/env.js';

const scryptAsync = promisify(scrypt);
const SCRYPT_KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, SCRYPT_KEY_LEN)) as Buffer;
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = (await scryptAsync(password, salt, expectedBuf.length)) as Buffer;
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function signPendingTwoFactorToken(payload: {
  userId: string;
  companyId: string;
  exp: number;
}): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', env.AUTH_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyPendingTwoFactorToken(
  token: string,
): { userId: string; companyId: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const encoded = parts[0];
  const sig = parts[1];
  if (!encoded || !sig) {
    return null;
  }
  const expectedSig = createHmac('sha256', env.AUTH_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      userId?: unknown;
      companyId?: unknown;
      exp?: unknown;
    };
    if (
      typeof parsed.userId !== 'string' ||
      typeof parsed.companyId !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return {
      userId: parsed.userId,
      companyId: parsed.companyId,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function generateTotpCode(secretBase32: string, label: string): string {
  const totp = new OTPAuth.TOTP({
    issuer: env.TOTP_ISSUER,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  return totp.generate();
}

export function verifyTotpCode(secretBase32: string, code: string, label: string): boolean {
  const totp = new OTPAuth.TOTP({
    issuer: env.TOTP_ISSUER,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  const delta = totp.validate({ token: code.trim(), window: 1 });
  return delta !== null;
}

export interface IcsFeedTokenPayload {
  companyId: string;
  userId: string;
  version: number;
  dept?: string;
}

export function signIcsFeedToken(payload: IcsFeedTokenPayload): string {
  const compact = {
    cid: payload.companyId,
    uid: payload.userId,
    ver: payload.version,
    ...(payload.dept ? { dept: payload.dept } : {}),
  };
  const encoded = Buffer.from(JSON.stringify(compact), 'utf8').toString('base64url');
  const sig = createHmac('sha256', env.AUTH_SECRET).update(`ics:${encoded}`).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyIcsFeedToken(token: string): IcsFeedTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const encoded = parts[0];
  const sig = parts[1];
  if (!encoded || !sig) {
    return null;
  }
  const expectedSig = createHmac('sha256', env.AUTH_SECRET)
    .update(`ics:${encoded}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      cid?: unknown;
      uid?: unknown;
      ver?: unknown;
      dept?: unknown;
    };
    if (
      typeof parsed.cid !== 'string' ||
      typeof parsed.uid !== 'string' ||
      typeof parsed.ver !== 'number' ||
      !Number.isInteger(parsed.ver)
    ) {
      return null;
    }
    return {
      companyId: parsed.cid,
      userId: parsed.uid,
      version: parsed.ver,
      ...(typeof parsed.dept === 'string' && parsed.dept.length > 0 ? { dept: parsed.dept } : {}),
    };
  } catch {
    return null;
  }
}
