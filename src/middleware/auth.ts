import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  FirebaseAdminConfigError,
  verifyFirebaseIdToken,
} from '../lib/firebase-admin.ts';
import {
  EmailAccountConflictError,
  findUserById,
  getOrCreateUser,
  recordFirebaseLoginIfNew,
} from '../db/users.ts';
import {
  verifySessionToken,
  type AuthSession,
  type SessionUser,
} from '../../lib/auth.ts';

export const SESSION_COOKIE_NAME = 'tv_session';
export const CSRF_CLIENT_HEADER = 'x-trustvault-client';
export const FIREBASE_LOGIN_MAX_AGE_SECONDS = 300;

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  session?: AuthSession;
}

export type SyncedFirebaseUser =
  | SessionUser
  | { user: SessionUser; isNewUser: boolean };

export interface AuthMiddlewareDeps {
  findUserById?: (id: string) => Promise<SessionUser | null>;
  verifyFirebaseToken?: (token: string) => Promise<DecodedIdToken>;
  syncFirebaseUser?: (
    uid: string,
    email: string,
    name: string | null,
    emailVerified: boolean,
    authTime?: number,
  ) => Promise<SyncedFirebaseUser>;
  recordFirebaseLogin?: (input: {
    userId: string;
    authTime: number;
    signInProvider?: string | null;
  }) => Promise<boolean>;
  nowSeconds?: () => number;
}

export function parseCookieValue(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key !== cookieName) continue;
    const rawValue = pair.slice(eqIndex + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }

  return null;
}

function hasFirebaseJwtHeader(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0]) {
    return false;
  }
  try {
    const header = JSON.parse(
      Buffer.from(parts[0], 'base64url').toString('utf8'),
    ) as { alg?: unknown; kid?: unknown };
    return (
      header.alg === 'RS256' &&
      typeof header.kid === 'string' &&
      header.kid.length > 0
    );
  } catch {
    return false;
  }
}

function getAllowedOriginHosts(req: Request): Set<string> {
  const hosts = new Set<string>();
  const directHost = req.get('host');
  if (directHost) hosts.add(directHost.toLowerCase());

  const forwardedHost = req.get('x-forwarded-host');
  if (forwardedHost) {
    for (const part of forwardedHost.split(',')) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed) hosts.add(trimmed);
    }
  }

  // Allow configured frontend origins (plus the Vercel production proxy domain)
  const configured =
    process.env['ALLOWED_ORIGINS'] ?? 'https://trustvault-azure.vercel.app';
  for (const raw of configured.split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      hosts.add(new URL(trimmed).host.toLowerCase());
    } catch {
      hosts.add(trimmed.toLowerCase());
    }
  }

  return hosts;
}

export function validateCookieCsrf(req: Request): boolean {
  if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
    return true;
  }

  if (req.headers[CSRF_CLIENT_HEADER] !== '1') {
    return false;
  }

  const allowedHosts = getAllowedOriginHosts(req);
  const origin = req.get('origin');
  if (origin) {
    try {
      return allowedHosts.has(new URL(origin).host.toLowerCase());
    } catch {
      return false;
    }
  }

  const referer = req.get('referer');
  if (referer) {
    try {
      return allowedHosts.has(new URL(referer).host.toLowerCase());
    } catch {
      return false;
    }
  }

  return true;
}

function normalizeSyncedResult(synced: SyncedFirebaseUser): {
  user: SessionUser;
  isNewUser: boolean;
} {
  if ('user' in synced) {
    return synced;
  }
  return { user: synced, isNewUser: false };
}

/**
 * Verifies that a Firebase ID token was freshly issued for a new interactive
 * sign-in rather than an automatic 1-hour token refresh or stale cached token.
 */
export function isFreshFirebaseSignIn(
  decoded: DecodedIdToken,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): decoded is DecodedIdToken & { auth_time: number } {
  if (typeof decoded.auth_time !== 'number' || !Number.isFinite(decoded.auth_time)) {
    return false;
  }
  if (
    decoded.auth_time < nowSeconds - FIREBASE_LOGIN_MAX_AGE_SECONDS ||
    decoded.auth_time > nowSeconds + 60
  ) {
    return false;
  }
  if (typeof decoded.iat === 'number' && Number.isFinite(decoded.iat)) {
    const iatOffset = decoded.iat - decoded.auth_time;
    if (iatOffset < 0 || iatOffset > FIREBASE_LOGIN_MAX_AGE_SECONDS) {
      return false;
    }
  }
  return true;
}

/**
 * Factory creating the `requireAuth` middleware.
 *
 * Authentication channels (fail-closed):
 * 1. `Authorization: Bearer <token>` — accepts either a TrustVault HS256
 *    credentials JWT or a Firebase Auth RS256 ID token verified via
 *    Firebase Admin `verifyIdToken()`.
 * 2. `HttpOnly` `tv_session` cookie — accepts a TrustVault HS256 credentials
 *    JWT and enforces CSRF protection on state-changing requests.
 *
 * Always hydrates live `req.session.user` (`{ id, email, name, role }`) from
 * PostgreSQL and never trusts client-supplied user IDs, emails, or roles.
 */
export function createRequireAuth(deps: AuthMiddlewareDeps = {}): RequestHandler {
  const lookupUserById = deps.findUserById ?? findUserById;
  const hasCustomFirebaseVerifier = Boolean(deps.verifyFirebaseToken);
  const verifyFirebase = deps.verifyFirebaseToken ?? verifyFirebaseIdToken;
  const syncFirebase =
    deps.syncFirebaseUser ??
    ((
      uid: string,
      email: string,
      name: string | null,
      emailVerified: boolean,
      authTime?: number,
    ) => getOrCreateUser(uid, email, name, emailVerified, authTime));
  const recordFirebaseLogin =
    deps.recordFirebaseLogin ??
    (deps.syncFirebaseUser ? undefined : recordFirebaseLoginIfNew);
  const getNowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  return async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authHeader = req.headers.authorization;
    let bearerToken: string | null = null;
    let cookieToken: string | null = null;

    if (authHeader !== undefined) {
      if (!authHeader.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Unauthorized: Missing token' });
        return;
      }
      bearerToken = authHeader.slice('Bearer '.length).trim();
      if (!bearerToken) {
        res.status(401).json({ error: 'Unauthorized: Empty token' });
        return;
      }
    } else {
      cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
      if (!cookieToken) {
        res.status(401).json({ error: 'Unauthorized: Missing token' });
        return;
      }
      if (!validateCookieCsrf(req)) {
        res.status(403).json({ error: 'Forbidden: CSRF check failed' });
        return;
      }
    }

    const token = bearerToken ?? cookieToken!;

    // 1. Check TrustVault credentials session token (HS256, constant-time HMAC)
    const credentialPayload = verifySessionToken(token);
    if (credentialPayload) {
      try {
        const dbUser = await lookupUserById(credentialPayload.sub);
        if (!dbUser) {
          res.status(401).json({ error: 'Unauthorized: User not found' });
          return;
        }
        req.session = {
          user: {
            id: dbUser.id,
            email: dbUser.email,
            name: dbUser.name,
            role: dbUser.role,
          },
        };
        next();
        return;
      } catch (error) {
        console.error('Error hydrating credentials session:', error);
        res.status(500).json({ error: 'Authentication service error' });
        return;
      }
    }

    // Cookies only ever carry TrustVault HS256 session tokens
    if (!bearerToken) {
      res.status(401).json({ error: 'Unauthorized: Invalid session' });
      return;
    }

    // Reject tokens that are neither valid HS256 session tokens nor Firebase RS256 ID tokens
    if (!hasCustomFirebaseVerifier && !hasFirebaseJwtHeader(bearerToken)) {
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }

    // 2. Verify Firebase Auth ID token via Firebase Admin SDK
    let decoded: DecodedIdToken;
    try {
      decoded = await verifyFirebase(bearerToken);
      req.user = decoded;
    } catch (error) {
      if (error instanceof FirebaseAdminConfigError) {
        console.error('Firebase Admin SDK configuration error:', error.message);
        res.status(503).json({ error: error.message });
        return;
      }
      console.error('Error verifying authentication token:', error);
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }

    if (!decoded.email) {
      res.status(401).json({ error: 'Unauthorized: Account email is required' });
      return;
    }

    // 3. Synchronize PostgreSQL user and record at most one USER_LOGIN per new sign-in
    try {
      const authTime =
        typeof decoded.auth_time === 'number' && Number.isFinite(decoded.auth_time)
          ? decoded.auth_time
          : undefined;
      const synced = await syncFirebase(
        decoded.uid,
        decoded.email,
        decoded.name ?? null,
        decoded.email_verified === true,
        authTime,
      );
      const { user: dbUser, isNewUser } = normalizeSyncedResult(synced);

      const fullPath = `${req.baseUrl}${req.path}`;
      const isSessionCheck =
        req.method.toUpperCase() === 'GET' &&
        fullPath === '/api/auth/session';

      if (
        isSessionCheck &&
        !isNewUser &&
        recordFirebaseLogin &&
        isFreshFirebaseSignIn(decoded, getNowSeconds())
      ) {
        const signInProvider =
          typeof decoded.firebase?.sign_in_provider === 'string'
            ? decoded.firebase.sign_in_provider
            : null;
        await recordFirebaseLogin({
          userId: dbUser.id,
          authTime: decoded.auth_time,
          signInProvider,
        });
      }

      req.session = {
        user: {
          id: dbUser.id,
          email: dbUser.email,
          name: dbUser.name,
          role: dbUser.role,
        },
      };
      next();
      return;
    } catch (error) {
      if (error instanceof EmailAccountConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      console.error('Error synchronizing authenticated user:', error);
      res.status(500).json({ error: 'Authentication service error' });
      return;
    }
  };
}

export const requireAuth = createRequireAuth();

/**
 * Restricts a route to authenticated users with the `ADMIN` role.
 * Must be placed after `requireAuth`.
 */
export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.session?.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (req.session.user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Forbidden: Admin role required' });
    return;
  }
  next();
};
