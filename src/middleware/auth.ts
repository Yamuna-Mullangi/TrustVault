import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { findUserById, getOrCreateUser } from '../db/users.ts';
import {
  verifySessionToken,
  type AuthSession,
  type SessionUser,
} from '../../lib/auth.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  session?: AuthSession;
}

export interface AuthMiddlewareDeps {
  findUserById?: (id: string) => Promise<SessionUser | null>;
  verifyFirebaseToken?: (token: string) => Promise<DecodedIdToken>;
  syncFirebaseUser?: (
    uid: string,
    email: string,
    name: string | null,
    emailVerified: boolean,
  ) => Promise<SessionUser>;
}

/**
 * Factory creating the `requireAuth` middleware. Verifies either a TrustVault
 * credentials Bearer token (HS256) or a Firebase ID token and hydrates live
 * `req.session.user` (`{ id, email, name, role }`) from PostgreSQL on every request.
 */
export function createRequireAuth(deps: AuthMiddlewareDeps = {}): RequestHandler {
  const lookupUserById = deps.findUserById ?? findUserById;
  const verifyFirebase =
    deps.verifyFirebaseToken ?? ((token: string) => adminAuth.verifyIdToken(token));
  const syncFirebase =
    deps.syncFirebaseUser ??
    ((uid: string, email: string, name: string | null, emailVerified: boolean) =>
      getOrCreateUser(uid, email, name, emailVerified));

  return async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing token' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Unauthorized: Empty token' });
      return;
    }

    // 1. Check TrustVault credentials session token first (HS256, fast local HMAC verification)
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

    // 2. Fallback to Firebase Auth ID token verification (RS256 against Google public certs)
    try {
      const decoded = await verifyFirebase(token);
      req.user = decoded;

      if (!decoded.email) {
        res.status(401).json({ error: 'Unauthorized: Account email is required' });
        return;
      }

      const dbUser = await syncFirebase(
        decoded.uid,
        decoded.email,
        decoded.name ?? null,
        decoded.email_verified === true,
      );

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
      console.error('Error verifying authentication token:', error);
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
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
