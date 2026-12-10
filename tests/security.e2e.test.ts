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
  type AuditLogViewItem,
  type AuditRepository,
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

interface StoredDoc extends DocumentContentRecord {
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

function createAdversarialHarness() {
  const victim: SessionUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'victim@trustvault.test',
    name: 'Victim Owner',
    role: 'USER',
  };

  const attacker: SessionUser = {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'mallory@trustvault.test',
    name: 'Mallory (Attacker)',
    role: 'USER',
  };

  const usersById = new Map<string, SessionUser>([
    [victim.id, victim],
    [attacker.id, attacker],
  ]);

  const docs: StoredDoc[] = [];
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
      const doc = docs.find((d) => d.id === docId);
      if (!doc) return null;
      return {
        id: doc.id,
        ownerId: doc.ownerId,
        filename: doc.filename,
        deletedAt: doc.deletedAt,
      };
    },
    async findActiveShare(docId: string, userId: string): Promise<ShareAuthRecord | null> {
      const s = shares.find(
        (row) => row.documentId === docId && row.userId === userId && row.revokedAt === null,
      );
      if (!s) return null;
      return { id: s.id, permission: s.permission, revokedAt: s.revokedAt };
    },
  };

  const documentsRepo: DocumentsRepository = {
    async createDocumentWithAudit(input: CreateDocumentInput): Promise<DocumentMetadata> {
      const now = new Date();
      const owner = usersById.get(input.ownerId);
      const created: StoredDoc = {
        id: crypto.randomUUID(),
        ownerId: input.ownerId,
        ownerEmail: owner?.email,
        ownerName: owner?.name,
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
          return { ...meta, access: 'SHARED', permission: s.permission };
        })
        .filter((item): item is DocumentListItem => item !== null);

      return { owned, shared, documents: [...owned, ...shared] };
    },

    async getDocumentMetadata(docId: string): Promise<DocumentMetadata | null> {
      const doc = docs.find((d) => d.id === docId && d.deletedAt === null);
      if (!doc) return null;
      const { fileBytes: _b, deletedAt: _d, ...meta } = doc;
      return meta;
    },

    async getDocumentContent(docId: string): Promise<DocumentContentRecord | null> {
      const doc = docs.find((d) => d.id === docId && d.deletedAt === null);
      if (!doc) return null;
      const { deletedAt: _d, ...record } = doc;
      return record;
    },

    async recordAccessAudit(actorId, action, docId, metadata): Promise<void> {
      appendAudit(actorId, action, docId, metadata);
    },

    async findUserByEmail(email: string): Promise<ShareRecipientUser | null> {
      for (const u of usersById.values()) {
        if (u.email === email) return { id: u.id, email: u.email, name: u.name };
      }
      return null;
    },

    async listActiveShares(docId: string): Promise<DocumentShareRecord[]> {
      return shares
        .filter((s) => s.documentId === docId && s.revokedAt === null)
        .map((s) => {
          const u = usersById.get(s.userId);
          return { ...s, email: u?.email ?? '', name: u?.name ?? null };
        });
    },

    async upsertShareWithAudit(input): Promise<UpsertShareResult> {
      const now = new Date();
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
        targetEmail: input.targetUser.email,
        permission: row.permission,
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

    async revokeShareWithAudit(): Promise<DocumentShareRecord | null> {
      return null;
    },

    async softDeleteDocumentWithAudit(): Promise<SoftDeletedDocumentRecord | null> {
      return null;
    },
  };

  const auditRepo: AuditRepository = {
    async listAuditLogsForUser(userId: string, isAdmin: boolean): Promise<AuditLogViewItem[]> {
      const ownedIds = new Set(docs.filter((d) => d.ownerId === userId).map((d) => d.id));
      return auditEntries
        .filter((entry) => {
          if (isAdmin) return true;
          if (entry.documentId && ownedIds.has(entry.documentId)) return true;
          return entry.actorId === userId && entry.documentId === null;
        })
        .slice()
        .reverse()
        .map((entry) => {
          const actor = entry.actorId ? usersById.get(entry.actorId) : undefined;
          const doc = entry.documentId ? docs.find((d) => d.id === entry.documentId) : undefined;
          return {
            id: entry.id,
            seq: entry.seq ?? 0,
            actorId: entry.actorId,
            actorEmail: actor?.email ?? null,
            actorName: actor?.name ?? null,
            action: entry.action,
            documentId: entry.documentId,
            documentFilename: doc?.filename ?? null,
            metadata: entry.metadata,
            createdAt: new Date(entry.createdAt),
            hash: entry.hash,
            prevHash: entry.prevHash,
          };
        });
    },
    async verifyChain() {
      return verifyAuditChain(auditEntries);
    },
  };

  const app = createApp({
    authMiddlewareDeps: {
      findUserById: async (id: string) => usersById.get(id) ?? null,
    },
    authzRepo,
    documentsRepo,
    auditRepo,
  });

  return {
    app,
    victim,
    attacker,
    victimToken: signSessionToken(victim),
    attackerToken: signSessionToken(attacker),
    auditEntries,
  };
}

test('Phase 5 E2E Adversarial Suite: malicious user fails IDOR, VIEW->DOWNLOAD bypass, audit API tampering, and JWT forgery', async () => {
  const { app, attacker, victimToken, attackerToken, auditEntries } =
    createAdversarialHarness();

  // Victim uploads two documents: one completely private, one shared VIEW-only with attacker
  const privateUpload = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${victimToken}`)
    .attach('file', Buffer.from('PRIVATE MERGER STRATEGY', 'utf8'), {
      filename: 'private-merger.txt',
      contentType: 'text/plain',
    });
  assert.equal(privateUpload.status, 201);
  const privateDocId = privateUpload.body.document.id as string;

  const viewOnlyUpload = await request(app)
    .post('/api/documents')
    .set('Authorization', `Bearer ${victimToken}`)
    .attach('file', Buffer.from('BOARD SLIDES VIEW ONLY', 'utf8'), {
      filename: 'board-slides.txt',
      contentType: 'text/plain',
    });
  assert.equal(viewOnlyUpload.status, 201);
  const viewOnlyDocId = viewOnlyUpload.body.document.id as string;

  const shareRes = await request(app)
    .post(`/api/documents/${viewOnlyDocId}/shares`)
    .set('Authorization', `Bearer ${victimToken}`)
    .send({ email: attacker.email, permission: 'VIEW' });
  assert.equal(shareRes.status, 201);

  // ATTACK 1: IDOR — Malicious user guesses Victim's private document UUID
  const idorMeta = await request(app)
    .get(`/api/documents/${privateDocId}`)
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(idorMeta.status, 404);
  assert.equal(idorMeta.body.document, undefined);

  const idorContent = await request(app)
    .get(`/api/documents/${privateDocId}/content`)
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(idorContent.status, 404);
  assert.ok(!idorContent.text.includes('PRIVATE MERGER STRATEGY'));

  // ATTACK 2: Privilege Escalation — Malicious user bypasses hidden UI button to download VIEW-only document
  const downloadBypass1 = await request(app)
    .get(`/api/documents/${viewOnlyDocId}/content?download=1`)
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(downloadBypass1.status, 403);
  assert.ok(!downloadBypass1.text.includes('BOARD SLIDES VIEW ONLY'));

  const downloadBypass2 = await request(app)
    .get(`/api/documents/${viewOnlyDocId}/content?mode=download`)
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(downloadBypass2.status, 403);

  // ATTACK 3: Direct Audit Log Tampering via API (POST / PUT / PATCH / DELETE)
  const targetAuditId = auditEntries[0].id;
  const beforeCount = auditEntries.length;

  const postAudit = await request(app)
    .post('/api/audit')
    .set('Authorization', `Bearer ${attackerToken}`)
    .send({ action: 'FAKE_ENTRY' });
  assert.equal(postAudit.status, 405);

  const patchAudit = await request(app)
    .patch(`/api/audit/${targetAuditId}`)
    .set('Authorization', `Bearer ${attackerToken}`)
    .send({ action: 'REDACTED' });
  assert.equal(patchAudit.status, 405);

  const putAudit = await request(app)
    .put(`/api/audit/${targetAuditId}`)
    .set('Authorization', `Bearer ${attackerToken}`)
    .send({ action: 'REDACTED' });
  assert.equal(putAudit.status, 405);

  const deleteAudit = await request(app)
    .delete(`/api/audit/${targetAuditId}`)
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(deleteAudit.status, 405);

  assert.equal(auditEntries.length, beforeCount);

  // ATTACK 4: Cross-user audit snooping — Attacker cannot see Victim's private document audit logs
  const attackerAudit = await request(app)
    .get('/api/audit')
    .set('Authorization', `Bearer ${attackerToken}`);
  assert.equal(attackerAudit.status, 200);
  const leaked = (attackerAudit.body.entries as AuditLogViewItem[]).filter(
    (entry) => entry.documentId === privateDocId,
  );
  assert.equal(leaked.length, 0);

  // ATTACK 5: Session Hijacking / JWT Role Tampering — Forged ADMIN payload fails signature verification
  const [header, , sig] = attackerToken.split('.');
  const forgedAdminPayload = Buffer.from(
    JSON.stringify({
      sub: attacker.id,
      email: attacker.email,
      role: 'ADMIN',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');

  const forgedRes = await request(app)
    .get(`/api/documents/${privateDocId}`)
    .set('Authorization', `Bearer ${header}.${forgedAdminPayload}.${sig}`);
  assert.equal(forgedRes.status, 401);

  // Final verification: Audit chain remains cryptographically valid
  const verifyRes = await request(app)
    .get('/api/audit/verify')
    .set('Authorization', `Bearer ${victimToken}`);
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.body.valid, true);
});
