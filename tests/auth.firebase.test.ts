import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApp } from '../src/app.ts';
import { signSessionToken, type SessionUser } from '../lib/auth.ts';
import {
  computeAuditHash,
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

  return { app, alice, bob };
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
