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

function createSharingHarness() {
  const userA: SessionUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'alice@trustvault.test',
    name: 'Alice (Owner)',
    role: 'USER',
  };
  const userB: SessionUser = {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'bob@trustvault.test',
    name: 'Bob (Recipient)',
    role: 'USER',
  };
  const userC: SessionUser = {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'carol@trustvault.test',
    name: 'Carol (Third Party)',
    role: 'USER',
  };
  const admin: SessionUser = {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'admin@trustvault.test',
    name: 'Vault Admin',
    role: 'ADMIN',
  };

  const usersById = new Map<string, SessionUser>([
    [userA.id, userA],
    [userB.id, userB],
    [userC.id, userC],
    [admin.id, admin],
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

    async recordAccessAudit(
      actorId: string,
      action: 'VIEW' | 'VIEW_METADATA' | 'DOWNLOAD',
      docId: string,
      metadata: Record<string, unknown>,
    ): Promise<void> {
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

      let row: StoredShare;
      let created = false;
      let reactivated = false;

      if (active) {
        active.permission = input.permission;
        active.updatedAt = now;
        row = active;
      } else {
        const revoked = shares.find(
          (s) =>
            s.documentId === input.docId &&
            s.userId === input.targetUser.id &&
            s.revokedAt !== null,
        );
        if (revoked) {
          revoked.permission = input.permission;
          revoked.revokedAt = null;
          revoked.updatedAt = now;
          row = revoked;
          reactivated = true;
        } else {
          row = {
            id: crypto.randomUUID(),
            documentId: input.docId,
            userId: input.targetUser.id,
            permission: input.permission,
            revokedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          shares.push(row);
          created = true;
        }
      }

      appendAudit(input.actorId, 'SHARE', input.docId, {
        shareId: row.id,
        targetUserId: input.targetUser.id,
        targetEmail: input.targetUser.email,
        permission: row.permission,
        reactivated,
      });

      return {
        created,
        reactivated,
        share: {
          ...row,
          email: input.targetUser.email,
          name: input.targetUser.name,
        },
      };
    },

    async revokeShareWithAudit(input): Promise<DocumentShareRecord | null> {
      const now = new Date();
      const active = shares.find(
        (s) =>
          s.documentId === input.docId &&
          s.userId === input.targetUserId &&
          s.revokedAt === null,
      );
      if (!active) return null;

      active.revokedAt = now;
      active.updatedAt = now;

      const target = usersById.get(input.targetUserId);
      appendAudit(input.actorId, 'REVOKE', input.docId, {
        shareId: active.id,
        targetUserId: input.targetUserId,
        targetEmail: target?.email ?? null,
        revokedAt: now.toISOString(),
      });

      return {
        ...active,
        email: target?.email ?? '',
        name: target?.name ?? null,
      };
    },

    async softDeleteDocumentWithAudit(input): Promise<SoftDeletedDocumentRecord | null> {
      const now = new Date();
      const doc = docs.find((d) => d.id === input.docId && d.deletedAt === null);
      if (!doc) return null;

      doc.deletedAt = now;
      doc.updatedAt = now;

      appendAudit(input.actorId, 'DELETE', doc.id, {
        filename: doc.filename,
        deletedAt: now.toISOString(),
      });

      return {
        id: doc.id,
        filename: doc.filename,
        deletedAt: now,
      };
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
    userC,
    admin,
    tokenA: signSessionToken(userA),
    tokenB: signSessionToken(userB),
    tokenC: signSessionToken(userC),
    tokenAdmin: signSessionToken(admin),
    docs,
    shares,
    auditEntries,
  };
}

async function uploadSampleDoc(app: ReturnType<typeof createApp>, token: string) {
  const res = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', Buffer.from('Confidential M&A Term Sheet', 'utf8'), {
      filename: 'term-sheet.txt',
      contentType: 'text/plain',
    });
  assert.equal(res.status, 201);
  return res.body.document.id as string;
}

test('G2: User B gets 404 immediately after revoke, and re-sharing clears revokedAt and restores access', async () => {
  const { app, userB, tokenA, tokenB, auditEntries } = createSharingHarness();
  const docId = await uploadSampleDoc(app, tokenA);

  // User A shares with User B (VIEW)
  const shareRes = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userB.email, permission: 'VIEW' });
  assert.equal(shareRes.status, 201);
  assert.equal(shareRes.body.share.revokedAt, null);
  assert.equal(shareRes.body.share.permission, 'VIEW');

  // User B can read metadata & inline content
  assert.equal(
    (await request(app).get(`/api/documents/${docId}`).set('Authorization', `Bearer ${tokenB}`)).status,
    200,
  );
  assert.equal(
    (await request(app).get(`/api/documents/${docId}/content`).set('Authorization', `Bearer ${tokenB}`)).status,
    200,
  );

  // User A revokes User B's share
  const revokeRes = await request(app)
    .delete(`/api/documents/${docId}/shares/${userB.id}`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.body.revoked, true);
  assert.ok(revokeRes.body.share.revokedAt);

  // G2: Immediately after revoke, User B gets 404 on BOTH metadata and content
  const metaAfterRevoke = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(metaAfterRevoke.status, 404);

  const contentAfterRevoke = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(contentAfterRevoke.status, 404);

  // Re-sharing clears revokedAt (reactivated: true) and restores access
  const reShareRes = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userB.email, permission: 'DOWNLOAD' });
  assert.equal(reShareRes.status, 200);
  assert.equal(reShareRes.body.reactivated, true);
  assert.equal(reShareRes.body.share.revokedAt, null);
  assert.equal(reShareRes.body.share.permission, 'DOWNLOAD');

  const metaRestored = await request(app)
    .get(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(metaRestored.status, 200);
  assert.equal(metaRestored.body.permission, 'DOWNLOAD');

  // Verify audit trail captured SHARE -> VIEW_METADATA -> VIEW -> REVOKE -> SHARE -> VIEW_METADATA with valid hash chain
  const actions = auditEntries.map((e) => e.action);
  assert.deepEqual(actions, [
    'UPLOAD',
    'SHARE',
    'VIEW_METADATA',
    'VIEW',
    'REVOKE',
    'SHARE',
    'VIEW_METADATA',
  ]);
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('G3: VIEW-only user and Admin cannot download unshared/VIEW docs, while Owner always bypasses', async () => {
  const { app, userB, admin, tokenA, tokenB, tokenAdmin, auditEntries } = createSharingHarness();
  const docId = await uploadSampleDoc(app, tokenA);

  await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userB.email, permission: 'VIEW' });

  // Unshared Admin cannot view or download private document (404)
  assert.equal(
    (await request(app).get(`/api/documents/${docId}/content`).set('Authorization', `Bearer ${tokenAdmin}`)).status,
    404,
  );

  // Sharing VIEW-only with Admin restricts Admin to VIEW (403 on ?download=1, and cannot self-upgrade)
  await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: admin.email, permission: 'VIEW' });

  const adminViewInline = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenAdmin}`);
  assert.equal(adminViewInline.status, 200);

  const adminBlockedDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenAdmin}`);
  assert.equal(adminBlockedDownload.status, 403);

  const adminSelfUpgrade = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenAdmin}`)
    .send({ email: admin.email, permission: 'DOWNLOAD' });
  assert.equal(adminSelfUpgrade.status, 403);

  // VIEW user accesses inline -> 200 (Content-Disposition: inline)
  const inlineRes = await request(app)
    .get(`/api/documents/${docId}/content`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(inlineRes.status, 200);
  assert.match(inlineRes.headers['content-disposition'], /^inline;/);

  // G3: VIEW user appends ?download=1 -> MUST return 403
  const blockedDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(blockedDownload.status, 403);

  // Owner always bypasses VIEW restriction on ?download=1 -> 200
  const ownerDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(ownerDownload.status, 200);
  assert.match(ownerDownload.headers['content-disposition'], /^attachment;/);

  // Upgrading User B to DOWNLOAD allows ?download=1 -> 200
  const upgradeRes = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userB.email, permission: 'DOWNLOAD' });
  assert.equal(upgradeRes.status, 200);

  const recipientDownload = await request(app)
    .get(`/api/documents/${docId}/content?download=1`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(recipientDownload.status, 200);
  assert.match(recipientDownload.headers['content-disposition'], /^attachment;/);

  assert.equal(verifyAuditChain(auditEntries).valid, true);
});

test('G4: User B (even with active DOWNLOAD share) cannot share, revoke, list shares, or delete User A document (403)', async () => {
  const { app, userB, userC, tokenA, tokenB, tokenAdmin, auditEntries } =
    createSharingHarness();
  const docId = await uploadSampleDoc(app, tokenA);

  // Grant User B the highest non-owner share permission (DOWNLOAD) and also share with User C
  await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userB.email, permission: 'DOWNLOAD' });

  await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ email: userC.email, permission: 'VIEW' });

  // G4: User B tries to share User A's document -> 403
  const illegalShare = await request(app)
    .post(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenB}`)
    .send({ email: userC.email, permission: 'DOWNLOAD' });
  assert.equal(illegalShare.status, 403);

  // G4: User B tries to revoke User C's share on User A's document -> 403
  const illegalRevoke = await request(app)
    .delete(`/api/documents/${docId}/shares/${userC.id}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(illegalRevoke.status, 403);

  // G4: User B tries to inspect active shares on User A's document -> 403
  const illegalListShares = await request(app)
    .get(`/api/documents/${docId}/shares`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(illegalListShares.status, 403);

  // G4: User B tries to soft-delete User A's document -> 403
  const illegalDelete = await request(app)
    .delete(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(illegalDelete.status, 403);

  // Admin CAN revoke User C's share and soft-delete the document
  const adminRevoke = await request(app)
    .delete(`/api/documents/${docId}/shares/${userC.id}`)
    .set('Authorization', `Bearer ${tokenAdmin}`);
  assert.equal(adminRevoke.status, 200);

  const deleteRes = await request(app)
    .delete(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(deleteRes.status, 200);
  assert.equal(deleteRes.body.deleted, true);
  assert.ok(deleteRes.body.document.deletedAt);

  // After soft-delete, everyone (owner, admin, shared recipient) gets 404 on read
  assert.equal(
    (await request(app).get(`/api/documents/${docId}`).set('Authorization', `Bearer ${tokenA}`)).status,
    404,
  );
  assert.equal(
    (await request(app).get(`/api/documents/${docId}/content`).set('Authorization', `Bearer ${tokenB}`)).status,
    404,
  );
  assert.equal(
    (await request(app).get(`/api/documents/${docId}`).set('Authorization', `Bearer ${tokenAdmin}`)).status,
    404,
  );

  // Attempting to delete an already soft-deleted document returns 410 Gone
  const secondDelete = await request(app)
    .delete(`/api/documents/${docId}`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(secondDelete.status, 410);

  assert.equal(auditEntries[auditEntries.length - 1].action, 'DELETE');
  assert.equal(verifyAuditChain(auditEntries).valid, true);
});
