import path from 'node:path';
import { and, desc, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  documents,
  shares,
  users,
  type SharePermission,
} from '../src/db/schema.ts';
import { writeAuditLog } from './audit.ts';

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_PREVIEW_TEXT_BYTES = 32 * 1024; // 32 KiB server preview cap

export interface DocumentMetadata {
  id: string;
  ownerId: string;
  ownerEmail?: string;
  ownerName?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentListItem extends DocumentMetadata {
  access: 'OWNER' | 'SHARED';
  permission: SharePermission;
}

export interface DocumentContentRecord extends DocumentMetadata {
  fileBytes: Buffer;
}

export interface DocumentListResult {
  owned: DocumentListItem[];
  shared: DocumentListItem[];
  documents: DocumentListItem[];
}

export interface CreateDocumentInput {
  ownerId: string;
  filename: string;
  mimeType: string;
  fileBytes: Buffer;
}

export interface ShareRecipientUser {
  id: string;
  email: string;
  name: string | null;
}

export interface DocumentShareRecord {
  id: string;
  documentId: string;
  userId: string;
  email: string;
  name: string | null;
  permission: SharePermission;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertShareResult {
  share: DocumentShareRecord;
  created: boolean;
  reactivated: boolean;
}

export interface SoftDeletedDocumentRecord {
  id: string;
  filename: string;
  deletedAt: Date;
}

export interface DocumentsRepository {
  createDocumentWithAudit(input: CreateDocumentInput): Promise<DocumentMetadata>;
  listAccessibleDocuments(userId: string): Promise<DocumentListResult>;
  getDocumentMetadata(docId: string): Promise<DocumentMetadata | null>;
  getDocumentContent(docId: string): Promise<DocumentContentRecord | null>;
  recordAccessAudit(
    actorId: string,
    action: 'VIEW' | 'VIEW_METADATA' | 'DOWNLOAD',
    docId: string,
    metadata: Record<string, unknown>,
  ): Promise<void>;
  findUserByEmail(email: string): Promise<ShareRecipientUser | null>;
  listActiveShares(docId: string): Promise<DocumentShareRecord[]>;
  upsertShareWithAudit(input: {
    actorId: string;
    docId: string;
    targetUser: ShareRecipientUser;
    permission: SharePermission;
  }): Promise<UpsertShareResult>;
  revokeShareWithAudit(input: {
    actorId: string;
    docId: string;
    targetUserId: string;
  }): Promise<DocumentShareRecord | null>;
  softDeleteDocumentWithAudit(input: {
    actorId: string;
    docId: string;
  }): Promise<SoftDeletedDocumentRecord | null>;
}

const MIME_TYPE_REGEX = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

/**
 * Active content MIME types that could execute attacker-controlled scripts
 * if rendered inline on the application origin.
 */
const ACTIVE_SCRIPT_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'text/ecmascript',
  'application/ecmascript',
]);

/**
 * Strips directory paths, control characters, quotes, and header delimiters
 * from uploaded filenames to prevent path traversal and header injection.
 */
export function sanitizeFilename(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    return 'untitled-document';
  }
  const base = path.basename(rawName.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/["';<>|:*?]/g, '_')
    .trim()
    .slice(0, 255);

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'untitled-document';
  }
  return cleaned;
}

export function normalizeMimeType(rawMime: unknown): string {
  if (typeof rawMime !== 'string') {
    return 'application/octet-stream';
  }
  const primary = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!MIME_TYPE_REGEX.test(primary)) {
    return 'application/octet-stream';
  }
  return primary;
}

/**
 * Prevents stored XSS when serving files with `Content-Disposition: inline`
 * by downgrading script-capable MIME types (HTML, SVG, JS) to `text/plain`.
 */
export function resolveSafeInlineMimeType(mimeType: string): string {
  const normalized = normalizeMimeType(mimeType);
  if (ACTIVE_SCRIPT_MIME_TYPES.has(normalized)) {
    return 'text/plain; charset=utf-8';
  }
  return normalized;
}

/**
 * Builds an RFC 6266 / RFC 5987 safe `Content-Disposition` header value.
 */
export function buildContentDisposition(
  disposition: 'inline' | 'attachment',
  filename: string,
): string {
  const safe = sanitizeFilename(filename);
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(safe);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export function buildInlineContentDisposition(filename: string): string {
  return buildContentDisposition('inline', filename);
}

const PREVIEWABLE_APPLICATION_MIME_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
]);

export type ViewOnlyPreviewResult =
  | {
      supported: true;
      contentType: 'text/plain; charset=utf-8';
      previewBytes: Buffer;
      truncated: boolean;
    }
  | {
      supported: false;
      reason: string;
    };

/**
 * Generates a server-derived inline preview for `VIEW`-only recipients so the
 * original `fileBytes` are never delivered on the inline view endpoint.
 *
 * Supported formats: UTF-8 text-based files (`text/*`, `application/json`,
 * `application/xml`, and script types downgraded to plain text). Binary formats
 * (PDF, raster images, archives, executables) are refused without falling back
 * to the original bytes.
 */
export function generateViewOnlyPreview(
  fileBytes: Buffer,
  mimeType: string,
  filename: string,
): ViewOnlyPreviewResult {
  const normalized = normalizeMimeType(mimeType);
  const isTextFamily =
    normalized.startsWith('text/') ||
    PREVIEWABLE_APPLICATION_MIME_TYPES.has(normalized);

  if (!isTextFamily) {
    return {
      supported: false,
      reason: `Safe server-generated preview is not supported for ${normalized} files in View-only mode. The original file is withheld; request Download permission from the owner.`,
    };
  }

  if (fileBytes.includes(0)) {
    return {
      supported: false,
      reason:
        'This file contains binary data that cannot be safely previewed in View-only mode. The original file is withheld; request Download permission from the owner.',
    };
  }

  const decoded = new TextDecoder('utf-8', { fatal: false })
    .decode(fileBytes)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');

  let previewBody = decoded;
  let truncated = false;
  if (Buffer.byteLength(decoded, 'utf8') > MAX_PREVIEW_TEXT_BYTES) {
    // Slice cleanly by Unicode code points without splitting surrogate pairs
    let byteCount = 0;
    let endIdx = 0;
    for (const ch of decoded) {
      const chBytes = Buffer.byteLength(ch, 'utf8');
      if (byteCount + chBytes > MAX_PREVIEW_TEXT_BYTES) {
        truncated = true;
        break;
      }
      byteCount += chBytes;
      endIdx += ch.length;
    }
    previewBody = decoded.slice(0, endIdx);
  }

  const safeName = sanitizeFilename(filename);
  const header =
    `[TrustVault View-Only Preview — Original file withheld]\n` +
    `File: ${safeName}\n` +
    `Type: ${normalized}\n` +
    (truncated ? 'Status: Truncated to 32 KB preview\n' : '') +
    `---\n`;
  const footer = truncated
    ? '\n\n[... Preview truncated. Request Download permission from the owner for the full file. ...]'
    : '';

  return {
    supported: true,
    contentType: 'text/plain; charset=utf-8',
    previewBytes: Buffer.from(`${header}${previewBody}${footer}`, 'utf8'),
    truncated,
  };
}

export const drizzleDocumentsRepository: DocumentsRepository = {
  async createDocumentWithAudit(input: CreateDocumentInput): Promise<DocumentMetadata> {
    try {
      return await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(documents)
          .values({
            ownerId: input.ownerId,
            filename: input.filename,
            mimeType: input.mimeType,
            sizeBytes: input.fileBytes.length,
            fileBytes: input.fileBytes,
          })
          .returning({
            id: documents.id,
            ownerId: documents.ownerId,
            filename: documents.filename,
            mimeType: documents.mimeType,
            sizeBytes: documents.sizeBytes,
            createdAt: documents.createdAt,
            updatedAt: documents.updatedAt,
          });

        const doc = inserted[0];
        await writeAuditLog(tx, input.ownerId, 'UPLOAD', doc.id, {
          filename: doc.filename,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
        });

        return doc;
      });
    } catch (error) {
      console.error('Failed to upload document transactionally:', error);
      throw new Error('Failed to save document. Please try again later.', {
        cause: error,
      });
    }
  },

  async listAccessibleDocuments(userId: string): Promise<DocumentListResult> {
    try {
      const [ownedRows, sharedRows] = await Promise.all([
        db
          .select({
            id: documents.id,
            ownerId: documents.ownerId,
            ownerEmail: users.email,
            ownerName: users.name,
            filename: documents.filename,
            mimeType: documents.mimeType,
            sizeBytes: documents.sizeBytes,
            createdAt: documents.createdAt,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .innerJoin(users, eq(documents.ownerId, users.id))
          .where(and(eq(documents.ownerId, userId), isNull(documents.deletedAt)))
          .orderBy(desc(documents.createdAt)),

        db
          .select({
            id: documents.id,
            ownerId: documents.ownerId,
            ownerEmail: users.email,
            ownerName: users.name,
            filename: documents.filename,
            mimeType: documents.mimeType,
            sizeBytes: documents.sizeBytes,
            createdAt: documents.createdAt,
            updatedAt: documents.updatedAt,
            permission: shares.permission,
          })
          .from(shares)
          .innerJoin(documents, eq(shares.documentId, documents.id))
          .innerJoin(users, eq(documents.ownerId, users.id))
          .where(
            and(
              eq(shares.userId, userId),
              isNull(shares.revokedAt),
              isNull(documents.deletedAt),
              ne(documents.ownerId, userId),
            ),
          )
          .orderBy(desc(shares.createdAt)),
      ]);

      const owned: DocumentListItem[] = ownedRows.map((row) => ({
        ...row,
        access: 'OWNER',
        permission: 'DOWNLOAD',
      }));

      const shared: DocumentListItem[] = sharedRows.map((row) => ({
        id: row.id,
        ownerId: row.ownerId,
        ownerEmail: row.ownerEmail,
        ownerName: row.ownerName,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        access: 'SHARED',
        permission: row.permission,
      }));

      return {
        owned,
        shared,
        documents: [...owned, ...shared],
      };
    } catch (error) {
      console.error('Failed to list accessible documents:', error);
      throw new Error('Failed to load documents. Please try again later.', {
        cause: error,
      });
    }
  },

  async getDocumentMetadata(docId: string): Promise<DocumentMetadata | null> {
    try {
      const rows = await db
        .select({
          id: documents.id,
          ownerId: documents.ownerId,
          ownerEmail: users.email,
          ownerName: users.name,
          filename: documents.filename,
          mimeType: documents.mimeType,
          sizeBytes: documents.sizeBytes,
          createdAt: documents.createdAt,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .innerJoin(users, eq(documents.ownerId, users.id))
        .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
        .limit(1);

      return rows[0] ?? null;
    } catch (error) {
      console.error('Failed to fetch document metadata:', error);
      throw new Error('Failed to load document metadata. Please try again later.', {
        cause: error,
      });
    }
  },

  async getDocumentContent(docId: string): Promise<DocumentContentRecord | null> {
    try {
      const rows = await db
        .select({
          id: documents.id,
          ownerId: documents.ownerId,
          filename: documents.filename,
          mimeType: documents.mimeType,
          sizeBytes: documents.sizeBytes,
          fileBytes: documents.fileBytes,
          createdAt: documents.createdAt,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
        .limit(1);

      return rows[0] ?? null;
    } catch (error) {
      console.error('Failed to fetch document bytes:', error);
      throw new Error('Failed to load document content. Please try again later.', {
        cause: error,
      });
    }
  },

  async recordAccessAudit(
    actorId: string,
    action: 'VIEW' | 'VIEW_METADATA' | 'DOWNLOAD',
    docId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      await db.transaction(async (tx) => {
        await writeAuditLog(tx, actorId, action, docId, metadata);
      });
    } catch (error) {
      console.error(`Failed to record ${action} audit log:`, error);
      throw new Error('Failed to record audit entry. Please try again later.', {
        cause: error,
      });
    }
  },

  async findUserByEmail(email: string): Promise<ShareRecipientUser | null> {
    try {
      const rows = await db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
        })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      return rows[0] ?? null;
    } catch (error) {
      console.error('Failed to look up share recipient by email:', error);
      throw new Error('Failed to look up user. Please try again later.', {
        cause: error,
      });
    }
  },

  async listActiveShares(docId: string): Promise<DocumentShareRecord[]> {
    try {
      const rows = await db
        .select({
          id: shares.id,
          documentId: shares.documentId,
          userId: shares.userId,
          email: users.email,
          name: users.name,
          permission: shares.permission,
          revokedAt: shares.revokedAt,
          createdAt: shares.createdAt,
          updatedAt: shares.updatedAt,
        })
        .from(shares)
        .innerJoin(users, eq(shares.userId, users.id))
        .where(and(eq(shares.documentId, docId), isNull(shares.revokedAt)))
        .orderBy(desc(shares.createdAt));

      return rows;
    } catch (error) {
      console.error('Failed to list active document shares:', error);
      throw new Error('Failed to load document shares. Please try again later.', {
        cause: error,
      });
    }
  },

  async upsertShareWithAudit(input: {
    actorId: string;
    docId: string;
    targetUser: ShareRecipientUser;
    permission: SharePermission;
  }): Promise<UpsertShareResult> {
    try {
      return await db.transaction(async (tx) => {
        const now = new Date();

        // 1. Check for an existing active share (revokedAt IS NULL)
        const activeRows = await tx
          .select()
          .from(shares)
          .where(
            and(
              eq(shares.documentId, input.docId),
              eq(shares.userId, input.targetUser.id),
              isNull(shares.revokedAt),
            ),
          )
          .limit(1);

        let shareRow: typeof shares.$inferSelect;
        let created = false;
        let reactivated = false;

        if (activeRows[0]) {
          const updated = await tx
            .update(shares)
            .set({
              permission: input.permission,
              updatedAt: now,
            })
            .where(eq(shares.id, activeRows[0].id))
            .returning();
          shareRow = updated[0];
        } else {
          // 2. Check for a previously revoked share and reactivate by clearing revokedAt
          const revokedRows = await tx
            .select()
            .from(shares)
            .where(
              and(
                eq(shares.documentId, input.docId),
                eq(shares.userId, input.targetUser.id),
                isNotNull(shares.revokedAt),
              ),
            )
            .orderBy(desc(shares.updatedAt))
            .limit(1);

          if (revokedRows[0]) {
            const reactivatedRows = await tx
              .update(shares)
              .set({
                permission: input.permission,
                revokedAt: null,
                updatedAt: now,
              })
              .where(eq(shares.id, revokedRows[0].id))
              .returning();
            shareRow = reactivatedRows[0];
            reactivated = true;
          } else {
            // 3. No prior share exists -> create a new active share
            const inserted = await tx
              .insert(shares)
              .values({
                documentId: input.docId,
                userId: input.targetUser.id,
                permission: input.permission,
                revokedAt: null,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            shareRow = inserted[0];
            created = true;
          }
        }

        await writeAuditLog(tx, input.actorId, 'SHARE', input.docId, {
          shareId: shareRow.id,
          targetUserId: input.targetUser.id,
          targetEmail: input.targetUser.email,
          permission: shareRow.permission,
          reactivated,
        });

        return {
          created,
          reactivated,
          share: {
            id: shareRow.id,
            documentId: shareRow.documentId,
            userId: shareRow.userId,
            email: input.targetUser.email,
            name: input.targetUser.name,
            permission: shareRow.permission,
            revokedAt: shareRow.revokedAt,
            createdAt: shareRow.createdAt,
            updatedAt: shareRow.updatedAt,
          },
        };
      });
    } catch (error) {
      console.error('Failed to upsert document share transactionally:', error);
      throw new Error('Failed to share document. Please try again later.', {
        cause: error,
      });
    }
  },

  async revokeShareWithAudit(input: {
    actorId: string;
    docId: string;
    targetUserId: string;
  }): Promise<DocumentShareRecord | null> {
    try {
      return await db.transaction(async (tx) => {
        const now = new Date();
        const revokedRows = await tx
          .update(shares)
          .set({
            revokedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(shares.documentId, input.docId),
              eq(shares.userId, input.targetUserId),
              isNull(shares.revokedAt),
            ),
          )
          .returning();

        const revoked = revokedRows[0];
        if (!revoked) {
          return null;
        }

        const recipientRows = await tx
          .select({ email: users.email, name: users.name })
          .from(users)
          .where(eq(users.id, input.targetUserId))
          .limit(1);

        await writeAuditLog(tx, input.actorId, 'REVOKE', input.docId, {
          shareId: revoked.id,
          targetUserId: input.targetUserId,
          targetEmail: recipientRows[0]?.email ?? null,
          revokedAt: revoked.revokedAt?.toISOString() ?? now.toISOString(),
        });

        return {
          id: revoked.id,
          documentId: revoked.documentId,
          userId: revoked.userId,
          email: recipientRows[0]?.email ?? '',
          name: recipientRows[0]?.name ?? null,
          permission: revoked.permission,
          revokedAt: revoked.revokedAt,
          createdAt: revoked.createdAt,
          updatedAt: revoked.updatedAt,
        };
      });
    } catch (error) {
      console.error('Failed to revoke document share transactionally:', error);
      throw new Error('Failed to revoke share. Please try again later.', {
        cause: error,
      });
    }
  },

  async softDeleteDocumentWithAudit(input: {
    actorId: string;
    docId: string;
  }): Promise<SoftDeletedDocumentRecord | null> {
    try {
      return await db.transaction(async (tx) => {
        const now = new Date();
        const updated = await tx
          .update(documents)
          .set({
            deletedAt: now,
            updatedAt: now,
          })
          .where(and(eq(documents.id, input.docId), isNull(documents.deletedAt)))
          .returning({
            id: documents.id,
            filename: documents.filename,
            deletedAt: documents.deletedAt,
          });

        const deleted = updated[0];
        if (!deleted || !deleted.deletedAt) {
          return null;
        }

        await writeAuditLog(tx, input.actorId, 'DELETE', deleted.id, {
          filename: deleted.filename,
          deletedAt: deleted.deletedAt.toISOString(),
        });

        return {
          id: deleted.id,
          filename: deleted.filename,
          deletedAt: deleted.deletedAt,
        };
      });
    } catch (error) {
      console.error('Failed to soft-delete document transactionally:', error);
      throw new Error('Failed to delete document. Please try again later.', {
        cause: error,
      });
    }
  },
};
