import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.ts';
import { signSessionToken, type SessionUser } from '../lib/auth.ts';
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
import {
  MAX_DOCUMENT_BYTES,
  type CreateDocumentInput,
  type DocumentContentRecord,
  type DocumentListItem,
  type DocumentListResult,
  type DocumentMetadata,
  type DocumentsRepository,
} from '../lib/documents.ts';
import type { SharePermission } from '../src/db/schema.ts';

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
}

function createTestHarness() {
  const userA: SessionUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'alice@trustvault.test',
    name: 'Alice (Owner)',
    role: 'USER',
  };

  const userB: SessionUser = {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'bob@trustvault.test',
    name: 'Bob (Other User)',
    role: 'USER',
  };

  const adminUser: SessionUser = {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'admin@trustvault.test',
    name: 'Admin',
    role: 'ADMIN',
  };

  const usersById = new Map<string, SessionUser>([
    [userA.id, userA],
    [userB.id, userB],
    [adminUser.id, adminUser],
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
    const prevHash = auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].hash : null;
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
      const { fileBytes: _ignored, deletedAt: _del, ...metadata } = created;
      return metadata;
    },

    async listAccessibleDocuments(userId: string): Promise<DocumentListResult> {
      const owned: DocumentListItem[] = docs
        .filter((d) => d.ownerId === userId && d.deletedAt === null)
        .map(({ fileBytes: _b, deletedAt: _del, ...meta }) => ({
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
          const { fileBytes: _b, deletedAt: _del, ...meta } = doc;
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
      const { fileBytes: _b, deletedAt: _del, ...meta } = found;
      return meta;
    },

    async getDocumentContent(docId: string): Promise<DocumentContentRecord | null> {
      const found = docs.find((d) => d.id === docId && d.deletedAt === null);
      if (!found) return null;
      const { deletedAt: _del, ...record } = found;
      return record;
    },

    async recordAccessAudit(
      actorId: string,
      action: 'VIEW' | 'VIEW_METADATA' | 'DOWNLOAD',
      docId: string,
      metadata: Record<string, unknown>,
    ): Promise<void> {
      appendAudit(actorId, action, docId, metadata);
    },

    async findUserByEmail(email: string) {
      for (const u of usersById.values()) {
        if (u.email === email) return { id: u.id, email: u.email, name: u.name };
      }
      return null;
    },

    async listActiveShares() {
      return [];
    },

    async upsertShareWithAudit() {
      throw new Error('Not used in Phase 2 suite');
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
      findUserById: async (id: string) => usersById.get(id) ?? null,
    },
    authzRepo,
    documentsRepo,
  });

  return {
    app,
    userA,
    userB,
    adminUser,
    tokenA: signSessionToken(userA),
    tokenB: signSessionToken(userB),
    tokenAdmin: signSessionToken(adminUser),
    docs,
    shares,
    auditEntries,
  };
}

test('G1: User B cannot fetch User A document metadata or content (expects 404, zero data leak)', async () => {
  const { app, tokenA, tokenB, auditEntries } = createTestHarness();
  const secretBytes = Buffer.from('%PDF-1.4\nTOP SECRET FINANCIALS\n%%EOF', 'utf8');

  // User A uploads a document
  const uploadRes = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', secretBytes, {
      filename: 'q4-financials.pdf',
      contentType: 'application/pdf',
    });

  assert.equal(uploadRes.status, 201);
  const docId = uploadRes.body.document.id as string;
  assert.ok(docId);
  assert.equal(uploadRes.body.document.filename, 'q4-financials.pdf');
  assert.equal(uploadRes.body.document.fileBytes, undefined);

  // User B tries to list documents -> must NOT see User A's document
  const listB = await request(app)
    .get('/api/documents')
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(listB.status, 200);
  assert.equal(listB.body.owned.length, 0);
  assert.equal(listB.body.shared.length, 0);
  assert.equal(listB.body.documents.length, 0);

  // User B tries to fetch User A's document metadata -> MUST return 404 (anti-enumeration)
  const metaB = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(metaB.status, 404);
  assert.equal(metaB.body.document, undefined);

  // User B tries to fetch User A's document bytes -> MUST return 404 (anti-enumeration)
  const contentB = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(contentB.status, 404);
  assert.ok(!contentB.text.includes('TOP SECRET FINANCIALS'));

  // Only the initial UPLOAD audit entry should exist (no leaked VIEW logs for failed attempts)
  assert.equal(auditEntries.length, 1);
  assert.equal(auditEntries[0].action, 'UPLOAD');
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('Owner metadata access skips VIEW audit log, while content streaming sets security headers and logs VIEW/DOWNLOAD', async () => {
  const { app, tokenA, auditEntries } = createTestHarness();
  const payload = Buffer.from('Quarterly vault report contents', 'utf8');

  const uploadRes = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', payload, {
      filename: 'report.txt',
      contentType: 'text/plain',
    });
  assert.equal(uploadRes.status, 201);
  const docId = uploadRes.body.document.id as string;

  // Owner fetches metadata -> 200, NO VIEW audit entry written
  const metaRes = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.body.isOwner, true);
  assert.equal(metaRes.body.permission, 'DOWNLOAD');
  assert.equal(auditEntries.length, 1); // Still only UPLOAD

  // Owner streams content inline -> 200 + mandatory security headers + VIEW audit log
  const viewRes = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenA}`)
    .buffer(true);

  assert.equal(viewRes.status, 200);
  assert.equal(viewRes.text, 'Quarterly vault report contents');
  assert.match(viewRes.headers['content-disposition'], /^inline; filename="report\.txt"/);
  assert.equal(viewRes.headers['cache-control'], 'no-store');
  assert.equal(viewRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(viewRes.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.equal(auditEntries.length, 2);
  assert.equal(auditEntries[1].action, 'VIEW');

  // Owner downloads content -> 200 + attachment disposition + DOWNLOAD audit log
  const downloadRes = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenA}`)
    .buffer(true);

  assert.equal(downloadRes.status, 200);
  assert.match(downloadRes.headers['content-disposition'], /^attachment;/);
  assert.equal(auditEntries.length, 3);
  assert.equal(auditEntries[2].action, 'DOWNLOAD');
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('Active Share grants scoped access with non-owner VIEW audit log, and revoking share immediately returns 404', async () => {
  const { app, userB, tokenA, tokenB, shares, auditEntries } = createTestHarness();
  const payload = Buffer.from('Shared architecture blueprint', 'utf8');

  const uploadRes = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', payload, {
      filename: 'blueprint.txt',
      contentType: 'text/plain',
    });
  const docId = uploadRes.body.document.id as string;

  // Grant active VIEW share to User B
  const shareRecord: StoredShare = {
    id: crypto.randomUUID(),
    documentId: docId,
    userId: userB.id,
    permission: 'VIEW',
    revokedAt: null,
    createdAt: new Date(),
  };
  shares.push(shareRecord);

  // User B now sees the document in GET /api/documents
  const listB = await request(app)
    .get('/api/documents')
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(listB.status, 200);
  assert.equal(listB.body.shared.length, 1);
  assert.equal(listB.body.shared[0].id, docId);
  assert.equal(listB.body.shared[0].permission, 'VIEW');

  // User B fetches metadata -> 200 AND writes VIEW_METADATA audit log (distinct from file VIEW)
  const metaB = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(metaB.status, 200);
  assert.equal(metaB.body.isOwner, false);
  assert.equal(metaB.body.permission, 'VIEW');
  assert.equal(auditEntries[auditEntries.length - 1].action, 'VIEW_METADATA');
  assert.equal(auditEntries[auditEntries.length - 1].actorId, userB.id);

  // User B with VIEW-only share cannot invoke download mode (403)
  const deniedDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(deniedDownload.status, 403);

  // User B can stream server-generated preview (200 + VIEW audit log, NOT raw original bytes)
  const viewContent = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(viewContent.status, 200);
  assert.equal(viewContent.headers['cache-control'], 'no-store');
  assert.equal(viewContent.headers['x-trustvault-preview'], 'server-generated');
  assert.ok(viewContent.text.includes('Shared architecture blueprint'));
  assert.notEqual(viewContent.text, 'Shared architecture blueprint');

  // Revoke User B's share -> immediately hidden from list and returns 404 on metadata & content
  shareRecord.revokedAt = new Date();

  const listAfterRevoke = await request(app)
    .get('/api/documents')
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(listAfterRevoke.status, 200);
  assert.equal(listAfterRevoke.body.shared.length, 0);

  const metaAfterRevoke = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(metaAfterRevoke.status, 404);

  const contentAfterRevoke = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(contentAfterRevoke.status, 404);

  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('Upload enforces 10MB limit, rejects unauthenticated requests, and neutralizes inline HTML XSS', async () => {
  const { app, tokenA } = createTestHarness();

  // Unauthenticated upload -> 401
  const unauthRes = await request(app).get('/api/documents');
  assert.equal(unauthRes.status, 401);

  // Missing file -> 400
  const noFileRes = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(noFileRes.status, 400);

  // Oversized file (> 10MB) -> 413
  const oversized = Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 0x41);
  const tooBigRes = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', oversized, {
      filename: 'huge.bin',
      contentType: 'application/octet-stream',
    });
  assert.equal(tooBigRes.status, 413);

  // Active HTML upload served inline must be downgraded to text/plain + sandbox CSP
  const htmlBytes = Buffer.from('<script>alert(1)</script>', 'utf8');
  const htmlUpload = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', htmlBytes, {
      filename: '../../evil"payload.html',
      contentType: 'text/html',
    });
  assert.equal(htmlUpload.status, 201);
  assert.equal(htmlUpload.body.document.filename, 'evil_payload.html');

  const htmlView = await request(app)
    .get(`/api/documents/${htmlUpload.body.document.id}/content`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(htmlView.status, 200);
  assert.match(htmlView.headers['content-type'], /^text\/plain/);
  assert.equal(htmlView.headers['x-content-type-options'], 'nosniff');
  assert.equal(htmlView.headers['cache-control'], 'no-store');
  assert.equal(htmlView.headers['content-security-policy'], "default-src 'none'; sandbox");
});
