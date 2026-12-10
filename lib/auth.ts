import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { users, type UserRole } from '../src/db/schema.ts';

export const BCRYPT_SALT_ROUNDS = 12;
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
}

export interface AuthSession {
  user: SessionUser;
}

export interface SessionTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat: number;
  exp: number;
}

/**
 * In-memory ephemeral signing secret fallback when AUTH_SESSION_SECRET is not set.
 */
let fallbackSessionSecret: Buffer | null = null;

function getSessionSigningSecret(): Buffer {
  const configured = process.env['AUTH_SESSION_SECRET'];
  if (configured && configured.length >= 32) {
    return Buffer.from(configured, 'utf8');
  }
  if (!fallbackSessionSecret) {
    fallbackSessionSecret = crypto.randomBytes(32);
  }
  return fallbackSessionSecret;
}

/**
 * Precomputed dummy bcrypt hash used when an email is not found so login timing
 * remains consistent and does not leak account existence.
 */
const DUMMY_BCRYPT_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6p/6y2U1Q5m4w8K8e4W7b9k0r1p2q3u';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: unknown): string | null {
  if (typeof email !== 'string') {
    return null;
  }
  const normalized = email.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

export function validatePasswordInput(password: unknown): string | null {
  if (typeof password !== 'string') {
    return 'Password is required.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return 'Password must not exceed 72 bytes.';
  }
  return null;
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return bcrypt.hash(plainPassword, BCRYPT_SALT_ROUNDS);
}

export async function verifyPassword(
  plainPassword: string,
  passwordHash: string,
): Promise<boolean> {
  if (!plainPassword || !passwordHash) {
    return false;
  }
  return bcrypt.compare(plainPassword, passwordHash);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

/**
 * Signs a compact HS256 session JWT embedding `user.id` (`sub`) and `user.role`.
 */
export function signSessionToken(
  user: SessionUser,
  ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: SessionTokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

/**
 * Verifies an HS256 session JWT using constant-time HMAC comparison and expiration checks.
 */
export function verifySessionToken(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionTokenPayload | null {
  if (typeof token !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    return null;
  }

  try {
    const header = JSON.parse(base64UrlDecode(encodedHeader)) as {
      alg?: unknown;
      typ?: unknown;
    };
    if (header.alg !== 'HS256' || header.typ !== 'JWT') {
      return null;
    }

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSigningSecret())
      .update(signingInput)
      .digest();
    const providedSig = Buffer.from(encodedSignature, 'base64url');

    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      return null;
    }

    const payload = JSON.parse(base64UrlDecode(encodedPayload)) as Partial<SessionTokenPayload>;
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      (payload.role !== 'USER' && payload.role !== 'ADMIN') ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    if (payload.exp <= nowSeconds) {
      return null;
    }

    return payload as SessionTokenPayload;
  } catch {
    return null;
  }
}

export interface CredentialsAuthResult {
  user: SessionUser | null;
  existingUserId: string | null;
}

/**
 * Authenticates a user by email + password against PostgreSQL using bcrypt.
 */
export async function authenticateCredentials(
  email: string,
  password: string,
): Promise<CredentialsAuthResult> {
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const record = rows[0];
    if (!record || !record.passwordHash) {
      // Constant-work bcrypt comparison to prevent timing-based account enumeration
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return { user: null, existingUserId: record?.id ?? null };
    }

    const passwordMatches = await verifyPassword(password, record.passwordHash);
    if (!passwordMatches) {
      return { user: null, existingUserId: record.id };
    }

    return {
      user: {
        id: record.id,
        email: record.email,
        name: record.name,
        role: record.role,
      },
      existingUserId: record.id,
    };
  } catch (error) {
    console.error('Credentials authentication query failed:', error);
    throw new Error('Authentication failed. Please try again later.', {
      cause: error,
    });
  }
}
