import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import express, { type Express } from 'express';
import { db } from './db/index.ts';
import { users } from './db/schema.ts';
import {
  createRequireAuth,
  parseCookieValue,
  SESSION_COOKIE_NAME,
  validateCookieCsrf,
  type AuthMiddlewareDeps,
  type AuthRequest,
} from './middleware/auth.ts';
import {
  authenticateCredentials,
  type CredentialsAuthResult,
  DEFAULT_SESSION_TTL_SECONDS,
  hashPassword,
  normalizeEmail,
  signSessionToken,
  validatePasswordInput,
  type SessionUser,
} from '../lib/auth.ts';
import {
  drizzleAuditRepository,
  writeAuditLog,
  type AuditRepository,
} from '../lib/audit.ts';
import { isValidUuid, type AuthzRepository } from '../lib/authz.ts';
import { listOwnedGrants } from '../lib/access-review.ts';
import type { DocumentsRepository } from '../lib/documents.ts';
import { createDocumentsRouter } from './routes/documents.ts';

export interface CredentialsAuthRepository {
  authenticate(email: string, password: string): Promise<CredentialsAuthResult>;
  recordLoginAudit(
    actorId: string,
    action: 'USER_LOGIN' | 'USER_LOGIN_FAILED',
    metadata: Record<string, unknown>,
  ): Promise<void>;
}

const drizzleCredentialsAuthRepo: CredentialsAuthRepository = {
  authenticate: authenticateCredentials,
  async recordLoginAudit(actorId, action, metadata) {
    await db.transaction(async (tx) => {
      await writeAuditLog(tx, actorId, action, null, metadata);
    });
  },
};

export interface AppDeps {
  authMiddlewareDeps?: AuthMiddlewareDeps;
  authzRepo?: AuthzRepository;
  documentsRepo?: DocumentsRepository;
  auditRepo?: AuditRepository;
  readOwnedGrants?: typeof listOwnedGrants;
  credentialsAuthRepo?: CredentialsAuthRepository;
}

function getSessionCookieOptions(req: express.Request) {
  const isSecure =
    process.env['NODE_ENV'] === 'production' ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https';

  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isSecure,
    path: '/',
    maxAge: DEFAULT_SESSION_TTL_SECONDS * 1000,
  };
}

export function createApp(deps: AppDeps = {}): Express {
  const app = express();
  app.set('trust proxy', 1);
  const requireAuth = createRequireAuth(deps.authMiddlewareDeps);
  const auditRepo = deps.auditRepo ?? drizzleAuditRepository;
  const credentialsAuthRepo =
    deps.credentialsAuthRepo ?? drizzleCredentialsAuthRepo;

  app.use(express.json({ limit: '1mb' }));

  /**
   * GET /api/health
   * Verifies backend availability and PostgreSQL connectivity without exposing secrets.
   */
  app.get('/api/health', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({ ok: true, db: 'connected' });
    } catch {
      res.status(503).json({ ok: false, db: 'unavailable' });
    }
  });

  /**
   * POST /api/auth/register
   * Creates a standard USER account with bcrypt password hashing and records
   * the registration event inside a single database transaction.
   */
  app.post('/api/auth/register', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'A valid email address is required.' });
      return;
    }

    const passwordError = validatePasswordInput(req.body?.password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    const rawName = req.body?.name;
    const name =
      typeof rawName === 'string' && rawName.trim().length > 0
        ? rawName.trim().slice(0, 120)
        : null;

    try {
      const passwordHash = await hashPassword(req.body.password);

      const createdUser = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(users)
          .values({
            uid: `cred:${crypto.randomUUID()}`,
            email,
            name,
            passwordHash,
            role: 'USER',
          })
          .returning({
            id: users.id,
            email: users.email,
            name: users.name,
            role: users.role,
          });

        const user = inserted[0];
        await writeAuditLog(tx, user.id, 'USER_REGISTERED', null, {
          authProvider: 'credentials',
          email: user.email,
        });

        return user;
      });

      const sessionUser: SessionUser = {
        id: createdUser.id,
        email: createdUser.email,
        name: createdUser.name,
        role: createdUser.role,
      };
      const token = signSessionToken(sessionUser);
      res.cookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));

      res.status(201).json({
        token,
        session: { user: sessionUser },
      });
    } catch (error: unknown) {
      const pgCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: string }).code
          : typeof error === 'object' &&
              error !== null &&
              'cause' in error &&
              typeof (error as { cause?: unknown }).cause === 'object' &&
              (error as { cause?: { code?: string } }).cause !== null
            ? (error as { cause?: { code?: string } }).cause?.code
            : undefined;

      if (pgCode === '23505') {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      console.error('Registration failed:', error);
      res.status(500).json({ error: 'Registration failed. Please try again later.' });
    }
  });

  /**
   * POST /api/auth/login
   * Authenticates email/password credentials via bcrypt, writes the login audit
   * event transactionally, and issues a Bearer session token containing user.id & user.role.
   */
  app.post('/api/auth/login', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;

    if (!email || typeof password !== 'string' || password.length === 0) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    try {
      const { user, existingUserId } = await credentialsAuthRepo.authenticate(
        email,
        password,
      );

      if (!user) {
        if (existingUserId) {
          await credentialsAuthRepo.recordLoginAudit(
            existingUserId,
            'USER_LOGIN_FAILED',
            {
              authProvider: 'credentials',
              reason: 'INVALID_PASSWORD',
            },
          );
        }
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      await credentialsAuthRepo.recordLoginAudit(user.id, 'USER_LOGIN', {
        authProvider: 'credentials',
      });

      const token = signSessionToken(user);
      res.cookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
      res.status(200).json({
        token,
        session: { user },
      });
    } catch (error) {
      console.error('Login failed:', error);
      res.status(500).json({ error: 'Login failed. Please try again later.' });
    }
  });

  /**
   * POST /api/auth/logout
   * Clears the HttpOnly session cookie (enforcing CSRF check if a cookie is present).
   */
  app.post('/api/auth/logout', (req, res) => {
    const hasCookie = Boolean(parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME));
    if (hasCookie && !validateCookieCsrf(req)) {
      res.status(403).json({ error: 'Forbidden: CSRF check failed' });
      return;
    }
    const { maxAge: _ignored, ...clearOptions } = getSessionCookieOptions(req);
    res.clearCookie(SESSION_COOKIE_NAME, clearOptions);
    res.status(200).json({ ok: true });
  });

  /**
   * GET /api/auth/session
   * Returns the authenticated session including `user.id` and `user.role`.
   */
  app.get('/api/auth/session', requireAuth, (req: AuthRequest, res) => {
    res.json({ session: req.session });
  });

  app.get('/api/access/review', requireAuth, async (req: AuthRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const readOwnedGrants = deps.readOwnedGrants ?? listOwnedGrants;
      res.json({ grants: await readOwnedGrants(user.id) });
    } catch (error) {
      console.error('Failed to list owned access grants:', error);
      res.status(500).json({ error: 'Failed to load access grants.' });
    }
  });

  /**
   * GET /api/audit
   * Returns role-scoped audit log entries:
   * - ADMIN sees all vault audit entries.
   * - Owners see audit entries for documents they own plus their own auth events.
   */
  app.get('/api/audit', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const documentId = req.query['documentId'];
    if (documentId !== undefined && !isValidUuid(documentId)) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }

    res.setHeader('Cache-Control', 'private, no-store');
    const rawLimit = Number(req.query['limit'] ?? 150);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 150;

    try {
      const entries = await auditRepo.listAuditLogsForUser(
        user.id,
        user.role === 'ADMIN',
        limit,
        documentId,
      );
      res.status(200).json({
        entries,
        scope: user.role === 'ADMIN' ? 'ALL' : 'OWNED',
      });
    } catch (error) {
      console.error('GET /api/audit failed:', error);
      res.status(500).json({ error: 'Failed to load audit trail.' });
    }
  });

  /**
   * GET /api/audit/verify
   * Walks the entire tamper-evident SHA-256 hash chain in `audit_logs`
   * and returns `{ valid: true, ... }` or `{ valid: false, brokenAtIndex, ... }`.
   */
  app.get('/api/audit/verify', requireAuth, async (req: AuthRequest, res) => {
    const user = req.session?.user;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await auditRepo.verifyChain();
      if (!result.valid && user.role !== 'ADMIN') {
        res.status(200).json({
          valid: false,
          brokenAtIndex: result.brokenAtIndex,
          reason: result.reason,
          totalEntries: result.totalEntries,
        });
        return;
      }
      res.status(200).json(result);
    } catch (error) {
      console.error('Audit verification route error:', error);
      res.status(500).json({ error: 'Audit verification failed. Please try again later.' });
    }
  });

  /**
   * Explicit HTTP immutability guard: reject any attempt to POST, PUT, PATCH,
   * or DELETE audit log entries via the API.
   */
  const rejectAuditMutation = (_req: express.Request, res: express.Response) => {
    res.setHeader('Allow', 'GET');
    res.status(405).json({
      error: 'Audit logs are append-only and cannot be created, modified, or deleted directly.',
    });
  };
  app.post('/api/audit', requireAuth, rejectAuditMutation);
  app.put('/api/audit', requireAuth, rejectAuditMutation);
  app.patch('/api/audit', requireAuth, rejectAuditMutation);
  app.delete('/api/audit', requireAuth, rejectAuditMutation);
  app.post('/api/audit/:id', requireAuth, rejectAuditMutation);
  app.put('/api/audit/:id', requireAuth, rejectAuditMutation);
  app.patch('/api/audit/:id', requireAuth, rejectAuditMutation);
  app.delete('/api/audit/:id', requireAuth, rejectAuditMutation);

  /**
   * Document endpoints (Upload, List, Metadata, Content Streaming, Share, Revoke, Soft-Delete)
   */
  app.use(
    '/api/documents',
    createDocumentsRouter({
      requireAuth,
      authzRepo: deps.authzRepo,
      documentsRepo: deps.documentsRepo,
    }),
  );

  return app;
}
