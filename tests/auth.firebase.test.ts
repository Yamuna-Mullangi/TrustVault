import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApp, type CredentialsAuthRepository } from '../src/app.ts';
import { hashPassword, signSessionToken, verifyPassword, type SessionUser } from '../lib/auth.ts';
import {
  computeAuditHash,
  verifyAuditChain,
  type AuditChainEntry,
} from '../lib/audit.ts';
import type {
  AuthzRepository,
  DocumentAuthRecord,
  ShareAuthRecord,
} from '../lib/authz.ts';
import type {
  CreateDocumentInput,
  DocumentContentRecord,
  DocumentListItem,
  DocumentListResult,
  DocumentMetadata,
  DocumentShareRecord,
  DocumentsRepository,
  ShareRecipientUser,
  SoftDeletedDocumentRecord,
  UpsertShareResult,
} from '../lib/documents.ts';
import type { SharePermission } from '../src/db/schema.ts';
import {
  FirebaseAdminConfigError,
  parseFirebaseServiceAccountJson,
} from '../src/lib/firebase-admin.ts';
import { SESSION_COOKIE_NAME } from '../src/middleware/auth.ts';

interface StoredDocument extends DocumentContentRecord {
  deletedAt: Date | null;
}

interface StoredShare {
  id: string;
  documentId: string;
  userId: string;
  permission: SharePermission;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function createFirebaseTestHarness() {
  const alice: SessionUser = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    email: 'alice@trustvault.test',
    name: 'Alice Owner',
    role: 'USER',
  };

  const bob: SessionUser = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    email: 'bob@trustvault.test',
    name: 'Bob Recipient',
    role: 'USER',
  };

  const usersByUid = new Map<string, SessionUser>([
    ['fb-uid-alice', alice],
    ['fb-uid-bob', bob],
  ]);

  const usersById = new Map<string, SessionUser>([
    [alice.id, alice],
    [bob.id, bob],
  ]);

  const docs: StoredDocument[] = [];
  const shares: StoredShare[] = [];
  const auditEntries: AuditChainEntry[] = [];

  function appendAudit(
    actorId: string | null,
    action: string,
    documentId: string | null,
    metadata: Record<string, unknown> | null,
  ) {
    const prevHash =
      auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].hash : null;
    const createdAt = new Date();
    const hash = computeAuditHash({
      prevHash,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
    });
    auditEntries.push({
      id: crypto.randomUUID(),
      seq: auditEntries.length + 1,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
      hash,
      prevHash,
    });
  }

  const authzRepo: AuthzRepository = {
    async findDocumentById(docId: string): Promise<DocumentAuthRecord | null> {
      const found = docs.find((d) => d.id === docId);
      if (!found) return null;
      return {
        id: found.id,
        ownerId: found.ownerId,
        filename: found.filename,
        deletedAt: found.deletedAt,
      };
    },
    async findActiveShare(docId: string, userId: string): Promise<ShareAuthRecord | null> {
      const found = shares.find(
        (s) => s.documentId === docId && s.userId === userId && s.revokedAt === null,
      );
      if (!found) return null;
      return {
        id: found.id,
        permission: found.permission,
        revokedAt: found.revokedAt,
      };
    },
  };

  const documentsRepo: DocumentsRepository = {
    async createDocumentWithAudit(input: CreateDocumentInput): Promise<DocumentMetadata> {
      const now = new Date();
      const created: StoredDocument = {
        id: crypto.randomUUID(),
        ownerId: input.ownerId,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.fileBytes.length,
        fileBytes: Buffer.from(input.fileBytes),
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      docs.push(created);
      appendAudit(input.ownerId, 'UPLOAD', created.id, {
        filename: created.filename,
        mimeType: created.mimeType,
        sizeBytes: created.sizeBytes,
      });
      const { fileBytes: _b, deletedAt: _d, ...meta } = created;
      return meta;
    },

    async listAccessibleDocuments(userId: string): Promise<DocumentListResult> {
      const owned: DocumentListItem[] = docs
        .filter((d) => d.ownerId === userId && d.deletedAt === null)
        .map(({ fileBytes: _b, deletedAt: _d, ...meta }) => ({
          ...meta,
          access: 'OWNER',
          permission: 'DOWNLOAD',
        }));

      const shared: DocumentListItem[] = shares
        .filter((s) => s.userId === userId && s.revokedAt === null)
        .map<DocumentListItem | null>((s) => {
          const doc = docs.find(
            (d) => d.id === s.documentId && d.deletedAt === null && d.ownerId !== userId,
          );
          if (!doc) return null;
          const { fileBytes: _b, deletedAt: _d, ...meta } = doc;
          return {
            ...meta,
            access: 'SHARED',
            permission: s.permission,
          };
        })
        .filter((item): item is DocumentListItem => item !== null);

      return { owned, shared, documents: [...owned, ...shared] };
    },

    async getDocumentMetadata(docId: string): Promise<DocumentMetadata | null> {
      const found = docs.find((d) => d.id === docId && d.deletedAt === null);
      if (!found) return null;
      const { fileBytes: _b, deletedAt: _d, ...meta } = found;
      return meta;
    },

    async getDocumentContent(docId: string): Promise<DocumentContentRecord | null> {
      const found = docs.find((d) => d.id === docId && d.deletedAt === null);
      if (!found) return null;
      const { deletedAt: _d, ...record } = found;
      return record;
    },

    async recordAccessAudit(actorId, action, docId, metadata): Promise<void> {
      appendAudit(actorId, action, docId, metadata);
    },

    async findUserByEmail(email: string): Promise<ShareRecipientUser | null> {
      for (const u of usersById.values()) {
        if (u.email === email) {
          return { id: u.id, email: u.email, name: u.name };
        }
      }
      return null;
    },

    async listActiveShares(docId: string): Promise<DocumentShareRecord[]> {
      return shares
        .filter((s) => s.documentId === docId && s.revokedAt === null)
        .map((s) => {
          const u = usersById.get(s.userId);
          return {
            ...s,
            email: u?.email ?? '',
            name: u?.name ?? null,
          };
        });
    },

    async upsertShareWithAudit(input): Promise<UpsertShareResult> {
      const now = new Date();
      const active = shares.find(
        (s) =>
          s.documentId === input.docId &&
          s.userId === input.targetUser.id &&
          s.revokedAt === null,
      );
      if (active) {
        active.permission = input.permission;
        active.updatedAt = now;
        appendAudit(input.actorId, 'SHARE', input.docId, {
          shareId: active.id,
          targetUserId: input.targetUser.id,
          permission: input.permission,
        });
        return {
          created: false,
          reactivated: false,
          share: {
            ...active,
            email: input.targetUser.email,
            name: input.targetUser.name,
          },
        };
      }

      const row: StoredShare = {
        id: crypto.randomUUID(),
        documentId: input.docId,
        userId: input.targetUser.id,
        permission: input.permission,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      shares.push(row);
      appendAudit(input.actorId, 'SHARE', input.docId, {
        shareId: row.id,
        targetUserId: input.targetUser.id,
        permission: input.permission,
      });
      return {
        created: true,
        reactivated: false,
        share: {
          ...row,
          email: input.targetUser.email,
          name: input.targetUser.name,
        },
      };
    },

    async revokeShareWithAudit(input): Promise<DocumentShareRecord | null> {
      const found = shares.find(
        (s) =>
          s.documentId === input.docId &&
          s.userId === input.targetUserId &&
          s.revokedAt === null,
      );
      if (!found) return null;
      found.revokedAt = new Date();
      found.updatedAt = found.revokedAt;
      appendAudit(input.actorId, 'REVOKE', input.docId, {
        shareId: found.id,
        targetUserId: input.targetUserId,
      });
      const u = usersById.get(input.targetUserId);
      return {
        ...found,
        email: u?.email ?? '',
        name: u?.name ?? null,
      };
    },

    async softDeleteDocumentWithAudit(): Promise<SoftDeletedDocumentRecord | null> {
      return null;
    },
  };

  const app = createApp({
    authMiddlewareDeps: {
      findUserById: async (id: string) => usersById.get(id) ?? null,
      verifyFirebaseToken: async (token: string): Promise<DecodedIdToken> => {
        if (token === 'firebase-alice-token') {
          return {
            uid: 'fb-uid-alice',
            email: alice.email,
            name: alice.name,
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        if (token === 'firebase-bob-token') {
          return {
            uid: 'fb-uid-bob',
            email: bob.email,
            name: bob.name,
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        throw new Error('Firebase ID token has expired or is invalid.');
      },
      syncFirebaseUser: async (uid, email, name) => {
        const existing = usersByUid.get(uid);
        if (existing) return existing;
        const created: SessionUser = {
          id: crypto.randomUUID(),
          email,
          name,
          role: 'USER',
        };
        usersByUid.set(uid, created);
        usersById.set(created.id, created);
        return created;
      },
    },
    authzRepo,
    documentsRepo,
  });

  return { app, alice, bob, auditEntries };
}

test('parseFirebaseServiceAccountJson unescapes private_key newlines and rejects invalid JSON', () => {
  const sample = JSON.stringify({
    project_id: 'trustvault-66438',
    client_email: 'firebase-adminsdk@trustvault-66438.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\\nLINE2\\n-----END PRIVATE KEY-----\\n',
  });
  const parsed = parseFirebaseServiceAccountJson(sample);
  assert.equal(parsed.projectId, 'trustvault-66438');
  assert.equal(parsed.privateKey?.includes('\nLINE2\n'), true);

  assert.throws(
    () => parseFirebaseServiceAccountJson('{bad-json'),
    FirebaseAdminConfigError,
  );
  assert.throws(
    () => parseFirebaseServiceAccountJson(JSON.stringify({ project_id: 'x' })),
    FirebaseAdminConfigError,
  );
});

test('1 & 2: Unauthenticated requests and invalid/unconfigured Firebase tokens are rejected', async () => {
  const { app } = createFirebaseTestHarness();

  // 1. Unauthenticated requests rejected
  assert.equal((await request(app).get('/api/auth/session')).status, 401);
  assert.equal((await request(app).get('/api/documents')).status, 401);
  assert.equal((await request(app).post('/api/documents')).status, 401);
  assert.equal((await request(app).get('/api/audit')).status, 401);

  // 2. Invalid Firebase token rejected
  const invalidRes = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer expired-or-invalid-firebase-token');
  assert.equal(invalidRes.status, 401);

  // Missing FIREBASE_SERVICE_ACCOUNT_JSON fails closed with 503 on Firebase RS256 token
  const prevEnv = process.env['FIREBASE_SERVICE_ACCOUNT_JSON'];
  delete process.env['FIREBASE_SERVICE_ACCOUNT_JSON'];
  try {
    const defaultApp = createApp();
    const rs256Header = Buffer.from(
      JSON.stringify({ alg: 'RS256', kid: 'test-key-id', typ: 'JWT' }),
    ).toString('base64url');
    const rs256Payload = Buffer.from(
      JSON.stringify({ sub: 'fb-123', aud: 'trustvault-66438' }),
    ).toString('base64url');
    const unconfiguredRes = await request(defaultApp)
      .get('/api/auth/session')
      .set('Authorization', `Bearer ${rs256Header}.${rs256Payload}.fakesig`);
    assert.equal(unconfiguredRes.status, 503);
    assert.match(unconfiguredRes.body.error, /FIREBASE_SERVICE_ACCOUNT_JSON/);
  } finally {
    if (prevEnv !== undefined) {
      process.env['FIREBASE_SERVICE_ACCOUNT_JSON'] = prevEnv;
    }
  }
});

test('3-7: Valid Firebase tokens enforce ownership, VIEW vs DOWNLOAD, immediate revocation, and share authorization', async () => {
  const { app, alice, bob } = createFirebaseTestHarness();

  // 3. Valid Firebase token authenticates the verified user and ignores forged client claims
  const sessionRes = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer firebase-alice-token')
    .set('x-user-id', bob.id)
    .set('x-user-role', 'ADMIN');
  assert.equal(sessionRes.status, 200);
  assert.equal(sessionRes.body.session.user.id, alice.id);
  assert.equal(sessionRes.body.session.user.email, alice.email);
  assert.equal(sessionRes.body.session.user.role, 'USER');

  // Alice uploads a confidential document
  const uploadRes = await request(app)
    .post('/api/documents')
    .set('Authorization', 'Bearer firebase-alice-token')
    .attach('file', Buffer.from('CONFIDENTIAL FIREBASE AUTH DOC', 'utf8'), {
      filename: 'secret.txt',
      contentType: 'text/plain',
    });
  assert.equal(uploadRes.status, 201);
  const docId = uploadRes.body.document.id as string;

  // 4. Bob cannot access Alice's private document
  const bobPrivateRes = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(bobPrivateRes.status, 404);

  // 5. Alice grants Bob VIEW permission -> inline view works, ?download=1 returns 403
  const shareViewRes = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', 'Bearer firebase-alice-token')
    .send({ email: bob.email, permission: 'VIEW' });
  assert.equal(shareViewRes.status, 201);

  const bobViewRes = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(bobViewRes.status, 200);

  const bobDownloadDenied = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(bobDownloadDenied.status, 403);

  // 7. Non-owner Bob (even after upgrade to DOWNLOAD) cannot share or revoke
  const shareDownloadRes = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', 'Bearer firebase-alice-token')
    .send({ email: bob.email, permission: 'DOWNLOAD' });
  assert.equal(shareDownloadRes.status, 200);

  const bobShareAttempt = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', 'Bearer firebase-bob-token')
    .send({ email: alice.email, permission: 'VIEW' });
  assert.equal(bobShareAttempt.status, 403);

  const bobRevokeAttempt = await request(app)
    .delete(`/api/documents/${docId}/shares/${bob.id}`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(bobRevokeAttempt.status, 403);

  // 6. Owner revokes Bob's share -> immediately rejected (404)
  const aliceRevokeRes = await request(app)
    .delete(`/api/documents/${docId}/shares/${bob.id}`)
    .set('Authorization', 'Bearer firebase-alice-token');
  assert.equal(aliceRevokeRes.status, 200);

  const bobAfterRevoke = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(bobAfterRevoke.status, 404);
});

test('HttpOnly session cookie persists session reads and enforces CSRF protection on mutations', async () => {
  const { app, alice } = createFirebaseTestHarness();
  const cookieToken = signSessionToken(alice);

  // GET /api/auth/session succeeds with HttpOnly cookie
  const sessionRes = await request(app)
    .get('/api/auth/session')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${cookieToken}`);
  assert.equal(sessionRes.status, 200);
  assert.equal(sessionRes.body.session.user.id, alice.id);

  // Cookie-authenticated POST without CSRF header is blocked (403)
  const missingCsrfRes = await request(app)
    .post('/api/documents')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${cookieToken}`)
    .attach('file', Buffer.from('CSRF CHECK', 'utf8'), {
      filename: 'csrf.txt',
      contentType: 'text/plain',
    });
  assert.equal(missingCsrfRes.status, 403);

  // Cookie-authenticated POST with cross-origin Origin is blocked (403)
  const crossOriginRes = await request(app)
    .post('/api/documents')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${cookieToken}`)
    .set('X-TrustVault-Client', '1')
    .set('Origin', 'https://evil.example.com')
    .attach('file', Buffer.from('CSRF CHECK', 'utf8'), {
      filename: 'csrf.txt',
      contentType: 'text/plain',
    });
  assert.equal(crossOriginRes.status, 403);

  // Cookie-authenticated POST with proxied Vercel origin + X-TrustVault-Client: 1 succeeds (201)
  const validCookieUpload = await request(app)
    .post('/api/documents')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${cookieToken}`)
    .set('X-TrustVault-Client', '1')
    .set('Origin', 'https://trustvault-azure.vercel.app')
    .attach('file', Buffer.from('COOKIE UPLOAD OK', 'utf8'), {
      filename: 'cookie.txt',
      contentType: 'text/plain',
    });
  assert.equal(validCookieUpload.status, 201);

  // Logout clears the session cookie
  const logoutRes = await request(app)
    .post('/api/auth/logout')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${cookieToken}`)
    .set('X-TrustVault-Client', '1');
  assert.equal(logoutRes.status, 200);
  const setCookieHeader = logoutRes.headers['set-cookie']?.[0] ?? '';
  assert.match(setCookieHeader, new RegExp(`${SESSION_COOKIE_NAME}=;`));
});

test('Google sign-in records exactly one USER_LOGIN per new sign-in, separates registration, and ignores refreshes/retries', async () => {
  const auditEntries: AuditChainEntry[] = [];
  let nowSec = 1_797_000_000;

  const usersByUid = new Map<string, SessionUser>();
  const usersById = new Map<string, SessionUser>();

  function appendAudit(
    actorId: string | null,
    action: string,
    documentId: string | null,
    metadata: Record<string, unknown> | null,
  ) {
    const prevHash =
      auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].hash : null;
    const createdAt = new Date(nowSec * 1000 + auditEntries.length * 10);
    const hash = computeAuditHash({
      prevHash,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
    });
    auditEntries.push({
      id: crypto.randomUUID(),
      seq: auditEntries.length + 1,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
      hash,
      prevHash,
    });
  }

  const tokens = new Map<string, DecodedIdToken>([
    [
      'fb-new-user-session1',
      {
        uid: 'uid-carol',
        email: 'carol@trustvault.test',
        name: 'Carol',
        email_verified: true,
        auth_time: nowSec,
        iat: nowSec,
        firebase: { sign_in_provider: 'google.com', identities: {} },
      } as unknown as DecodedIdToken,
    ],
    [
      'fb-returning-user-session2',
      {
        uid: 'uid-carol',
        email: 'carol@trustvault.test',
        name: 'Carol',
        email_verified: true,
        auth_time: nowSec + 100,
        iat: nowSec + 100,
        firebase: { sign_in_provider: 'google.com', identities: {} },
      } as unknown as DecodedIdToken,
    ],
    [
      'fb-returning-user-refreshed-token',
      {
        uid: 'uid-carol',
        email: 'carol@trustvault.test',
        name: 'Carol',
        email_verified: true,
        auth_time: nowSec + 100,
        iat: nowSec + 3700,
        firebase: { sign_in_provider: 'google.com', identities: {} },
      } as unknown as DecodedIdToken,
    ],
    [
      'fb-returning-user-session3',
      {
        uid: 'uid-carol',
        email: 'carol@trustvault.test',
        name: 'Carol',
        email_verified: true,
        auth_time: nowSec + 4000,
        iat: nowSec + 4000,
        firebase: { sign_in_provider: 'google.com', identities: {} },
      } as unknown as DecodedIdToken,
    ],
  ]);

  const documentsRepo: DocumentsRepository = {
    async createDocumentWithAudit() {
      throw new Error('Not used');
    },
    async listAccessibleDocuments() {
      return { owned: [], shared: [], documents: [] };
    },
    async getDocumentMetadata() {
      return null;
    },
    async getDocumentContent() {
      return null;
    },
    async recordAccessAudit() {},
    async findUserByEmail() {
      return null;
    },
    async listActiveShares() {
      return [];
    },
    async upsertShareWithAudit() {
      throw new Error('Not used');
    },
    async revokeShareWithAudit() {
      return null;
    },
    async softDeleteDocumentWithAudit() {
      return null;
    },
  };

  const app = createApp({
    authMiddlewareDeps: {
      nowSeconds: () => nowSec,
      findUserById: async (id) => usersById.get(id) ?? null,
      verifyFirebaseToken: async (token) => {
        const decoded = tokens.get(token);
        if (!decoded) throw new Error('Invalid token');
        return decoded;
      },
      syncFirebaseUser: async (uid, email, name, _emailVerified, authTime) => {
        const existing = usersByUid.get(uid);
        if (existing) {
          return { user: existing, isNewUser: false };
        }
        const created: SessionUser = {
          id: crypto.randomUUID(),
          email,
          name,
          role: 'USER',
        };
        usersByUid.set(uid, created);
        usersById.set(created.id, created);
        appendAudit(created.id, 'USER_REGISTERED', null, {
          authProvider: 'firebase',
          email: created.email,
          ...(typeof authTime === 'number' ? { authTime } : {}),
        });
        return { user: created, isNewUser: true };
      },
      recordFirebaseLogin: async ({ userId, authTime, signInProvider }) => {
        const exists = auditEntries.some(
          (entry) =>
            entry.actorId === userId &&
            entry.action === 'USER_LOGIN' &&
            entry.documentId === null &&
            entry.metadata?.['authProvider'] === 'firebase' &&
            entry.metadata?.['authTime'] === authTime,
        );
        if (exists) {
          return false;
        }
        appendAudit(userId, 'USER_LOGIN', null, {
          authProvider: 'firebase',
          authTime,
          ...(signInProvider ? { signInProvider } : {}),
        });
        return true;
      },
    },
    documentsRepo,
  });

  // 1. First-time Google sign-in + concurrent repeat /api/auth/session -> both USER_REGISTERED and USER_LOGIN (distinct, non-duplicated)
  const [firstA, firstB] = await Promise.all([
    request(app).get('/api/auth/session').set('Authorization', 'Bearer fb-new-user-session1'),
    request(app).get('/api/auth/session').set('Authorization', 'Bearer fb-new-user-session1'),
  ]);
  assert.equal(firstA.status, 200);
  assert.equal(firstB.status, 200);
  const carolId = firstA.body.session.user.id as string;

  assert.equal(auditEntries.length, 2);
  assert.equal(auditEntries[0].action, 'USER_REGISTERED');
  assert.equal(auditEntries[0].actorId, carolId);
  assert.equal(auditEntries[0].documentId, null);
  assert.ok(auditEntries[0].createdAt instanceof Date);

  assert.equal(auditEntries[1].action, 'USER_LOGIN');
  assert.equal(auditEntries[1].actorId, carolId);
  assert.equal(auditEntries[1].documentId, null);
  assert.ok(auditEntries[1].createdAt instanceof Date);

  // 2. Returning Google sign-in (new auth_time) with retry -> exactly ONE additional USER_LOGIN
  nowSec += 100;
  const retry1 = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer fb-returning-user-session2');
  const retry2 = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer fb-returning-user-session2');
  assert.equal(retry1.status, 200);
  assert.equal(retry2.status, 200);

  // Normal authenticated API call does not create extra login events
  const docsCall = await request(app)
    .get('/api/documents')
    .set('Authorization', 'Bearer fb-returning-user-session2');
  assert.equal(docsCall.status, 200);

  // Refreshed ID token 1 hour later + page refresh -> no extra USER_LOGIN
  nowSec += 3600;
  const refreshedCall = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer fb-returning-user-refreshed-token');
  assert.equal(refreshedCall.status, 200);

  const loginsAfterSession2 = auditEntries.filter((e) => e.action === 'USER_LOGIN');
  assert.equal(loginsAfterSession2.length, 2);
  assert.equal(loginsAfterSession2[1].actorId, carolId);
  assert.equal(loginsAfterSession2[1].documentId, null);
  assert.ok(loginsAfterSession2[1].createdAt instanceof Date);

  // 3. A brand-new Google sign-in (new auth_time) records one additional USER_LOGIN
  nowSec += 300; // nowSec = base + 4000
  const session3 = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer fb-returning-user-session3');
  assert.equal(session3.status, 200);

  const registrationsAfterSession3 = auditEntries.filter((e) => e.action === 'USER_REGISTERED');
  const loginsAfterSession3 = auditEntries.filter((e) => e.action === 'USER_LOGIN');
  assert.equal(registrationsAfterSession3.length, 1);
  assert.equal(loginsAfterSession3.length, 3);
  assert.equal(loginsAfterSession3[2].actorId, carolId);
  assert.equal(loginsAfterSession3[2].documentId, null);
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('Password login writes USER_LOGIN with verified user, server timestamp, null documentId, and valid chain', async () => {
  const passwordHash = await hashPassword('CorrectPass123!');
  const user: SessionUser = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    email: 'dave@trustvault.test',
    name: 'Dave',
    role: 'USER',
  };
  const auditEntries: AuditChainEntry[] = [];

  const credentialsAuthRepo: CredentialsAuthRepository = {
    async authenticate(email, password) {
      if (email !== user.email) {
        return { user: null, existingUserId: null };
      }
      const ok = await verifyPassword(password, passwordHash);
      return ok ? { user, existingUserId: user.id } : { user: null, existingUserId: user.id };
    },
    async recordLoginAudit(actorId, action, metadata) {
      const prevHash =
        auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].hash : null;
      const createdAt = new Date();
      const hash = computeAuditHash({
        prevHash,
        actorId,
        action,
        documentId: null,
        metadata,
        createdAt,
      });
      auditEntries.push({
        id: crypto.randomUUID(),
        seq: auditEntries.length + 1,
        actorId,
        action,
        documentId: null,
        metadata,
        createdAt,
        hash,
        prevHash,
      });
    },
  };

  const app = createApp({ credentialsAuthRepo });

  const badLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: user.email, password: 'WrongPassword!' });
  assert.equal(badLogin.status, 401);
  assert.equal(auditEntries.length, 1);
  assert.equal(auditEntries[0].action, 'USER_LOGIN_FAILED');

  const okLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: user.email, password: 'CorrectPass123!' });
  assert.equal(okLogin.status, 200);
  assert.ok(okLogin.body.token);

  assert.equal(auditEntries.length, 2);
  assert.equal(auditEntries[1].action, 'USER_LOGIN');
  assert.equal(auditEntries[1].actorId, user.id);
  assert.equal(auditEntries[1].documentId, null);
  assert.equal(auditEntries[1].metadata?.['authProvider'], 'credentials');
  assert.ok(auditEntries[1].createdAt instanceof Date);
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('Shared-document flow produces VIEW_METADATA on metadata, one VIEW per preview, DOWNLOAD on download, and zero entries on denied requests', async () => {
  const { app, alice, bob, auditEntries } = createFirebaseTestHarness();

  // Alice uploads a document -> 1 UPLOAD
  const uploadRes = await request(app)
    .post('/api/documents')
    .set('Authorization', 'Bearer firebase-alice-token')
    .attach('file', Buffer.from('SHARED CONTENT', 'utf8'), {
      filename: 'shared.txt',
      contentType: 'text/plain',
    });
  assert.equal(uploadRes.status, 201);
  const docId = uploadRes.body.document.id as string;

  // Denied unshared request -> 404, zero audit entries added
  const beforeUnsharedCount = auditEntries.length;
  const deniedUnshared = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(deniedUnshared.status, 404);
  assert.equal(auditEntries.length, beforeUnsharedCount);

  // Alice shares VIEW-only with Bob -> 1 SHARE
  const shareView = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', 'Bearer firebase-alice-token')
    .send({ email: bob.email, permission: 'VIEW' });
  assert.equal(shareView.status, 201);

  // Bob opens Document Details (metadata) -> 1 VIEW_METADATA
  const metaRes = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(metaRes.status, 200);

  // Bob previews file inline -> exactly 1 VIEW (not 2)
  const viewRes = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(viewRes.status, 200);

  // Bob attempts download with VIEW-only -> 403, zero audit entries added
  const countBeforeDeniedDownload = auditEntries.length;
  const deniedDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(deniedDownload.status, 403);
  assert.equal(auditEntries.length, countBeforeDeniedDownload);

  // Alice upgrades Bob to DOWNLOAD -> 1 SHARE
  const shareDownload = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', 'Bearer firebase-alice-token')
    .send({ email: bob.email, permission: 'DOWNLOAD' });
  assert.equal(shareDownload.status, 200);

  // Bob downloads file -> 1 DOWNLOAD
  const dlRes = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', 'Bearer firebase-bob-token');
  assert.equal(dlRes.status, 200);

  assert.deepEqual(
    auditEntries.map((e) => e.action),
    ['UPLOAD', 'SHARE', 'VIEW_METADATA', 'VIEW', 'SHARE', 'DOWNLOAD'],
  );

  const viewMetaEntry = auditEntries[2];
  assert.equal(viewMetaEntry.actorId, bob.id);
  assert.equal(viewMetaEntry.documentId, docId);
  assert.ok(viewMetaEntry.createdAt instanceof Date);

  const viewFileEntry = auditEntries[3];
  assert.equal(viewFileEntry.actorId, bob.id);
  assert.equal(viewFileEntry.documentId, docId);
  assert.ok(viewFileEntry.createdAt instanceof Date);

  const downloadEntry = auditEntries[5];
  assert.equal(downloadEntry.actorId, bob.id);
  assert.equal(downloadEntry.documentId, docId);
  assert.ok(downloadEntry.createdAt instanceof Date);

  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('VIEW-only receives server-generated preview (no original), DOWNLOAD receives unchanged original, and unrelated/revoked/admin users are denied', async () => {
  const { app, alice, bob, auditEntries } = createFirebaseTestHarness();

  // Add an unrelated user (Eve) and a non-owner Admin (Frank) via Firebase tokens
  const eve: SessionUser = {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    email: 'eve@trustvault.test',
    name: 'Eve Stranger',
    role: 'USER',
  };
  const frankAdmin: SessionUser = {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    email: 'frank-admin@trustvault.test',
    name: 'Frank Admin',
    role: 'ADMIN',
  };

  // Use a separate harness so we can inspect Eve & Admin tokens cleanly
  const docs: Array<{
    id: string;
    ownerId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    fileBytes: Buffer;
    deletedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const shares: Array<{
    id: string;
    documentId: string;
    userId: string;
    permission: 'VIEW' | 'DOWNLOAD';
    revokedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const localAudits: AuditChainEntry[] = [];
  const usersById = new Map<string, SessionUser>([
    [alice.id, alice],
    [bob.id, bob],
    [eve.id, eve],
    [frankAdmin.id, frankAdmin],
  ]);

  const localApp = createApp({
    authMiddlewareDeps: {
      findUserById: async (id) => usersById.get(id) ?? null,
    },
    authzRepo: {
      async findDocumentById(docId) {
        const d = docs.find((x) => x.id === docId);
        return d
          ? { id: d.id, ownerId: d.ownerId, filename: d.filename, deletedAt: d.deletedAt }
          : null;
      },
      async findActiveShare(docId, userId) {
        const s = shares.find(
          (x) => x.documentId === docId && x.userId === userId && x.revokedAt === null,
        );
        return s ? { id: s.id, permission: s.permission, revokedAt: s.revokedAt } : null;
      },
    },
    documentsRepo: {
      async createDocumentWithAudit(input) {
        const now = new Date();
        const created = {
          id: crypto.randomUUID(),
          ownerId: input.ownerId,
          filename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: input.fileBytes.length,
          fileBytes: Buffer.from(input.fileBytes),
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        docs.push(created);
        return {
          id: created.id,
          ownerId: created.ownerId,
          filename: created.filename,
          mimeType: created.mimeType,
          sizeBytes: created.sizeBytes,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        };
      },
      async listAccessibleDocuments() {
        return { owned: [], shared: [], documents: [] };
      },
      async getDocumentMetadata(docId) {
        const d = docs.find((x) => x.id === docId && x.deletedAt === null);
        return d
          ? {
              id: d.id,
              ownerId: d.ownerId,
              filename: d.filename,
              mimeType: d.mimeType,
              sizeBytes: d.sizeBytes,
              createdAt: d.createdAt,
              updatedAt: d.updatedAt,
            }
          : null;
      },
      async getDocumentContent(docId) {
        const d = docs.find((x) => x.id === docId && x.deletedAt === null);
        return d
          ? {
              id: d.id,
              ownerId: d.ownerId,
              filename: d.filename,
              mimeType: d.mimeType,
              sizeBytes: d.sizeBytes,
              fileBytes: d.fileBytes,
              createdAt: d.createdAt,
              updatedAt: d.updatedAt,
            }
          : null;
      },
      async recordAccessAudit(actorId, action, documentId, metadata) {
        const prevHash =
          localAudits.length > 0 ? localAudits[localAudits.length - 1].hash : null;
        const createdAt = new Date();
        localAudits.push({
          id: crypto.randomUUID(),
          seq: localAudits.length + 1,
          actorId,
          action,
          documentId,
          metadata,
          createdAt,
          hash: computeAuditHash({
            prevHash,
            actorId,
            action,
            documentId,
            metadata,
            createdAt,
          }),
          prevHash,
        });
      },
      async findUserByEmail(email) {
        for (const u of usersById.values()) {
          if (u.email === email) return { id: u.id, email: u.email, name: u.name };
        }
        return null;
      },
      async listActiveShares() {
        return [];
      },
      async upsertShareWithAudit(input) {
        const now = new Date();
        const existing = shares.find(
          (x) =>
            x.documentId === input.docId &&
            x.userId === input.targetUser.id &&
            x.revokedAt === null,
        );
        if (existing) {
          existing.permission = input.permission;
          existing.updatedAt = now;
          return {
            created: false,
            reactivated: false,
            share: {
              ...existing,
              email: input.targetUser.email,
              name: input.targetUser.name,
            },
          };
        }
        const row = {
          id: crypto.randomUUID(),
          documentId: input.docId,
          userId: input.targetUser.id,
          permission: input.permission,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        shares.push(row);
        return {
          created: true,
          reactivated: false,
          share: {
            ...row,
            email: input.targetUser.email,
            name: input.targetUser.name,
          },
        };
      },
      async revokeShareWithAudit(input) {
        const row = shares.find(
          (x) =>
            x.documentId === input.docId &&
            x.userId === input.targetUserId &&
            x.revokedAt === null,
        );
        if (!row) return null;
        row.revokedAt = new Date();
        return { ...row, email: '', name: null };
      },
      async softDeleteDocumentWithAudit() {
        return null;
      },
    },
  });

  const aliceToken = signSessionToken(alice);
  const bobToken = signSessionToken(bob);
  const eveToken = signSessionToken(eve);
  const adminToken = signSessionToken(frankAdmin);

  // Fixture 1: Large text file (>32 KB) with UTF-8 BOM & CRLF
  const textPayload = Buffer.from(
    `\uFEFFLine 1\r\n${'A'.repeat(40 * 1024)}\r\nTAIL_MARKER`,
    'utf8',
  );
  const textUp = await request(localApp)
    .post('/api/documents')
    .set('Authorization', `Bearer ${aliceToken}`)
    .attach('file', textPayload, {
      filename: 'notes.txt',
      contentType: 'text/plain',
    });
  assert.equal(textUp.status, 201);
  const textDocId = textUp.body.document.id as string;

  // Fixture 2: Invalid/corrupt binary PDF fixture (verifies 415 without leaking original bytes)
  const pdfPayload = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');
  const pdfUp = await request(localApp)
    .post('/api/documents')
    .set('Authorization', `Bearer ${aliceToken}`)
    .attach('file', pdfPayload, {
      filename: 'sample.pdf',
      contentType: 'application/pdf',
    });
  assert.equal(pdfUp.status, 201);
  const pdfDocId = pdfUp.body.document.id as string;

  // Fixture 3: Valid renderable PDF (verifies VIEW-only server PNG preview, never %PDF-1.4)
  const validPdfPayload = Buffer.from(
    '%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>endobj\n4 0 obj<< /Length 21 >>stream\n0 0 0 rg 10 10 80 40 re f\nendstream\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000198 00000 n \ntrailer<< /Size 5 /Root 1 0 R >>\nstartxref\n269\n%%EOF\n',
    'utf8',
  );
  const validPdfUp = await request(localApp)
    .post('/api/documents')
    .set('Authorization', `Bearer ${aliceToken}`)
    .attach('file', validPdfPayload, {
      filename: 'contract.pdf',
      contentType: 'application/pdf',
    });
  assert.equal(validPdfUp.status, 201);
  const validPdfDocId = validPdfUp.body.document.id as string;

  // Fixture 4: Valid PNG image (verifies VIEW-only watermarked PNG preview, distinct from original bytes)
  const { createCanvas } = await import('@napi-rs/canvas');
  const rawImgCanvas = createCanvas(40, 40);
  const rawImgCtx = rawImgCanvas.getContext('2d');
  rawImgCtx.fillStyle = '#275847';
  rawImgCtx.fillRect(0, 0, 40, 40);
  const validPngPayload = rawImgCanvas.toBuffer('image/png');
  const pngUp = await request(localApp)
    .post('/api/documents')
    .set('Authorization', `Bearer ${aliceToken}`)
    .attach('file', validPngPayload, {
      filename: 'badge.png',
      contentType: 'image/png',
    });
  assert.equal(pngUp.status, 201);
  const validPngDocId = pngUp.body.document.id as string;

  // Grant Bob VIEW on all four documents
  for (const id of [textDocId, pdfDocId, validPdfDocId, validPngDocId]) {
    await request(localApp)
      .post(`/api/documents/${id}/shares`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ email: bob.email, permission: 'VIEW' });
  }

  // 1. Unrelated user (Eve) and unshared Admin (Frank) get 404 (neither preview nor original)
  assert.equal(
    (await request(localApp).get(`/api/documents/${textDocId}/content`).set('Authorization', `Bearer ${eveToken}`)).status,
    404,
  );
  assert.equal(
    (await request(localApp).get(`/api/documents/${pdfDocId}/content`).set('Authorization', `Bearer ${adminToken}`)).status,
    404,
  );

  // 2. VIEW recipient on text fixture gets server-generated preview (NOT original bytes, no-store, no original route)
  const bobTextPreview = await request(localApp)
    .get(`/api/documents/${textDocId}/content`)
    .set('Authorization', `Bearer ${bobToken}`)
    .buffer(true);
  assert.equal(bobTextPreview.status, 200);
  assert.equal(bobTextPreview.headers['cache-control'], 'no-store');
  assert.equal(bobTextPreview.headers['x-content-type-options'], 'nosniff');
  assert.equal(bobTextPreview.headers['x-trustvault-preview'], 'server-generated');
  assert.match(bobTextPreview.headers['content-type'], /^text\/plain/);
  assert.ok(bobTextPreview.text.includes('Line 1'));
  assert.ok(!bobTextPreview.text.includes('TAIL_MARKER')); // truncated preview, original withheld
  assert.notEqual(Buffer.compare(Buffer.from(bobTextPreview.text, 'utf8'), textPayload), 0);
  assert.equal(
    (await request(localApp).get(`/api/documents/${textDocId}/content?download=1`).set('Authorization', `Bearer ${bobToken}`)).status,
    403,
  );

  // 3. VIEW recipient on unsupported/corrupt PDF fixture gets clear 415 message, NEVER original bytes, and zero VIEW audit log
  const auditsBeforePdfPreview = localAudits.length;
  const bobPdfPreview = await request(localApp)
    .get(`/api/documents/${pdfDocId}/content`)
    .set('Authorization', `Bearer ${bobToken}`);
  assert.equal(bobPdfPreview.status, 415);
  assert.equal(bobPdfPreview.headers['cache-control'], 'no-store');
  assert.equal(bobPdfPreview.body.previewSupported, false);
  assert.match(bobPdfPreview.body.error, /original file is withheld/i);
  assert.ok(!JSON.stringify(bobPdfPreview.body).includes('%PDF-1.4'));
  assert.equal(localAudits.length, auditsBeforePdfPreview);

  // 3b. VIEW recipient on valid PDF & image receives server-generated watermarked PNG previews (never original bytes; 403 on download)
  const bobValidPdfPreview = await request(localApp)
    .get(`/api/documents/${validPdfDocId}/content`)
    .set('Authorization', `Bearer ${bobToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(bobValidPdfPreview.status, 200);
  assert.equal(bobValidPdfPreview.headers['content-type'], 'image/png');
  assert.equal(bobValidPdfPreview.headers['x-trustvault-preview'], 'server-generated');
  assert.equal(bobValidPdfPreview.headers['cache-control'], 'no-store');
  assert.equal((bobValidPdfPreview.body as Buffer).subarray(0, 4).toString('hex'), '89504e47');
  assert.notEqual(Buffer.compare(bobValidPdfPreview.body as Buffer, validPdfPayload), 0);
  assert.equal(
    (await request(localApp).get(`/api/documents/${validPdfDocId}/content?download=1`).set('Authorization', `Bearer ${bobToken}`)).status,
    403,
  );

  const bobValidPngPreview = await request(localApp)
    .get(`/api/documents/${validPngDocId}/content`)
    .set('Authorization', `Bearer ${bobToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(bobValidPngPreview.status, 200);
  assert.equal(bobValidPngPreview.headers['content-type'], 'image/png');
  assert.equal(bobValidPngPreview.headers['x-trustvault-preview'], 'server-generated');
  assert.notEqual(Buffer.compare(bobValidPngPreview.body as Buffer, validPngPayload), 0);
  assert.equal(
    (await request(localApp).get(`/api/documents/${validPngDocId}/content?download=1`).set('Authorization', `Bearer ${bobToken}`)).status,
    403,
  );

  // 4. Revoking Bob's share immediately blocks the preview (404)
  await request(localApp)
    .delete(`/api/documents/${textDocId}/shares/${bob.id}`)
    .set('Authorization', `Bearer ${aliceToken}`);
  assert.equal(
    (await request(localApp).get(`/api/documents/${textDocId}/content`).set('Authorization', `Bearer ${bobToken}`)).status,
    404,
  );

  // 5. Upgrading Bob to DOWNLOAD delivers the byte-for-byte unchanged original
  await request(localApp)
    .post(`/api/documents/${textDocId}/shares`)
    .set('Authorization', `Bearer ${aliceToken}`)
    .send({ email: bob.email, permission: 'DOWNLOAD' });
  await request(localApp)
    .post(`/api/documents/${pdfDocId}/shares`)
    .set('Authorization', `Bearer ${aliceToken}`)
    .send({ email: bob.email, permission: 'DOWNLOAD' });

  const bobTextDownload = await request(localApp)
    .get(`/api/documents/${textDocId}/content?download=1`)
    .set('Authorization', `Bearer ${bobToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(bobTextDownload.status, 200);
  assert.equal(Buffer.compare(bobTextDownload.body as Buffer, textPayload), 0);

  const bobPdfDownload = await request(localApp)
    .get(`/api/documents/${pdfDocId}/content?download=1`)
    .set('Authorization', `Bearer ${bobToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(bobPdfDownload.status, 200);
  assert.equal(Buffer.compare(bobPdfDownload.body as Buffer, pdfPayload), 0);

  // Owner also still downloads unchanged original
  const ownerDownload = await request(localApp)
    .get(`/api/documents/${textDocId}/content?download=1`)
    .set('Authorization', `Bearer ${aliceToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(ownerDownload.status, 200);
  assert.equal(Buffer.compare(ownerDownload.body as Buffer, textPayload), 0);

  assert.equal(verifyAuditChain(auditEntries).valid, true);
  assert.equal(verifyAuditChain(localAudits).valid, true);
  void app;
});

test('First-time Google sign-in regression: concurrent requests and retries record one USER_REGISTERED and one USER_LOGIN', async () => {
  const auditEntries: AuditChainEntry[] = [];
  const nowSec = 1_797_100_000;
  const usersByUid = new Map<string, SessionUser>();
  const usersById = new Map<string, SessionUser>();

  // Serialize async critical sections just like PostgreSQL pg_advisory_xact_lock
  let lockChain = Promise.resolve();
  function withAdvisoryLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = lockChain.then(fn, fn);
    lockChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function appendAudit(
    actorId: string | null,
    action: string,
    documentId: string | null,
    metadata: Record<string, unknown> | null,
  ) {
    const prevHash =
      auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].hash : null;
    const createdAt = new Date(nowSec * 1000 + auditEntries.length * 10);
    const hash = computeAuditHash({
      prevHash,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
    });
    auditEntries.push({
      id: crypto.randomUUID(),
      seq: auditEntries.length + 1,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
      hash,
      prevHash,
    });
  }

  const decodedFirstSignIn = {
    uid: 'uid-first-time-grace',
    email: 'grace@trustvault.test',
    name: 'Grace First',
    email_verified: true,
    auth_time: nowSec,
    iat: nowSec,
    firebase: { sign_in_provider: 'google.com', identities: {} },
  } as unknown as DecodedIdToken;

  const app = createApp({
    authMiddlewareDeps: {
      nowSeconds: () => nowSec,
      findUserById: async (id) => usersById.get(id) ?? null,
      verifyFirebaseToken: async (token) => {
        if (token !== 'fb-grace-first') throw new Error('Invalid token');
        return decodedFirstSignIn;
      },
      syncFirebaseUser: (uid, email, name, _emailVerified, authTime) =>
        withAdvisoryLock(async () => {
          await new Promise((r) => setTimeout(r, 15));
          const existing = usersByUid.get(uid);
          if (existing) {
            return { user: existing, isNewUser: false };
          }
          const created: SessionUser = {
            id: crypto.randomUUID(),
            email,
            name,
            role: 'USER',
          };
          usersByUid.set(uid, created);
          usersById.set(created.id, created);
          appendAudit(created.id, 'USER_REGISTERED', null, {
            authProvider: 'firebase',
            email: created.email,
            ...(typeof authTime === 'number' ? { authTime } : {}),
          });
          return { user: created, isNewUser: true };
        }),
      recordFirebaseLogin: ({ userId, authTime, signInProvider }) =>
        withAdvisoryLock(async () => {
          await new Promise((r) => setTimeout(r, 10));
          const exists = auditEntries.some(
            (entry) =>
              entry.actorId === userId &&
              entry.action === 'USER_LOGIN' &&
              entry.documentId === null &&
              entry.metadata?.['authProvider'] === 'firebase' &&
              entry.metadata?.['authTime'] === authTime,
          );
          if (exists) {
            return false;
          }
          appendAudit(userId, 'USER_LOGIN', null, {
            authProvider: 'firebase',
            authTime,
            ...(signInProvider ? { signInProvider } : {}),
          });
          return true;
        }),
    },
  });

  // Three concurrent session checks during initial Google sign-in + two sequential retries
  const concurrent = await Promise.all([
    request(app).get('/api/auth/session').set('Authorization', 'Bearer fb-grace-first'),
    request(app).get('/api/auth/session').set('Authorization', 'Bearer fb-grace-first'),
    request(app).get('/api/auth/session').set('Authorization', 'Bearer fb-grace-first'),
  ]);
  for (const res of concurrent) {
    assert.equal(res.status, 200);
  }

  const retry = await request(app)
    .get('/api/auth/session')
    .set('Authorization', 'Bearer fb-grace-first');
  assert.equal(retry.status, 200);

  const graceId = concurrent[0].body.session.user.id as string;
  assert.deepEqual(
    auditEntries.map((e) => e.action),
    ['USER_REGISTERED', 'USER_LOGIN'],
  );
  assert.equal(auditEntries[0].actorId, graceId);
  assert.equal(auditEntries[0].documentId, null);
  assert.equal(auditEntries[1].actorId, graceId);
  assert.equal(auditEntries[1].documentId, null);
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});
