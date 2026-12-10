import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documents, shares, type SharePermission } from '../src/db/schema.ts';

export type AccessPermission = SharePermission | null;

export interface DocumentAccessResult {
  ok: boolean;
  permission: AccessPermission;
  reason?: string;
}

export interface DocumentAuthRecord {
  id: string;
  ownerId: string;
  filename: string;
  deletedAt: Date | null;
}

export interface ShareAuthRecord {
  id: string;
  permission: SharePermission;
  revokedAt: Date | null;
}

export type OwnerOrAdminResult =
  | {
      ok: true;
      actorRole: 'OWNER' | 'ADMIN';
      document: DocumentAuthRecord;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 410;
      reason: string;
    };

export interface RequireOwnerOrAdminOptions {
  allowDeleted?: boolean;
}

export interface AuthzRepository {
  findDocumentById(docId: string): Promise<DocumentAuthRecord | null>;
  findActiveShare(docId: string, userId: string): Promise<ShareAuthRecord | null>;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Default PostgreSQL/Drizzle repository for TrustVault authorization checks.
 * Explicitly selects only metadata columns on `documents` so raw `file_bytes`
 * (`bytea`) are never loaded during access checks.
 */
export const drizzleAuthzRepository: AuthzRepository = {
  async findDocumentById(docId: string): Promise<DocumentAuthRecord | null> {
    try {
      const rows = await db
        .select({
          id: documents.id,
          ownerId: documents.ownerId,
          filename: documents.filename,
          deletedAt: documents.deletedAt,
        })
        .from(documents)
        .where(eq(documents.id, docId))
        .limit(1);

      return rows[0] ?? null;
    } catch (error) {
      console.error('Authorization document lookup failed:', error);
      throw new Error('Authorization check failed. Please try again later.', {
        cause: error,
      });
    }
  },

  async findActiveShare(
    docId: string,
    userId: string,
  ): Promise<ShareAuthRecord | null> {
    try {
      // `isNull(shares.revokedAt)` compiles to `AND "shares"."revoked_at" IS NULL`
      // in PostgreSQL, excluding revoked shares directly in the database query
      // and matching the partial unique index `shares_active_doc_user_uidx`.
      const rows = await db
        .select({
          id: shares.id,
          permission: shares.permission,
          revokedAt: shares.revokedAt,
        })
        .from(shares)
        .where(
          and(
            eq(shares.documentId, docId),
            eq(shares.userId, userId),
            isNull(shares.revokedAt),
          ),
        )
        .limit(1);

      return rows[0] ?? null;
    } catch (error) {
      console.error('Authorization share lookup failed:', error);
      throw new Error('Authorization check failed. Please try again later.', {
        cause: error,
      });
    }
  },
};

/**
 * Central server-side authorization function for read/download access to a document.
 *
 * Evaluation order (fail-closed):
 * 1. Validate inputs and check whether the document exists and is NOT soft-deleted (`deletedAt IS NULL`).
 * 2. Grant full (`DOWNLOAD`) access if the caller is the document owner.
 * 3. Grant full (`DOWNLOAD`) access if the caller is an admin (`isAdmin === true`).
 * 4. Check for an active share (`revokedAt IS NULL`) for `(docId, userId)` and return its permission (`VIEW` | `DOWNLOAD`).
 * 5. Deny access otherwise.
 */
export async function getDocumentAccess(
  userId: string,
  isAdmin: boolean,
  docId: string,
  repo: AuthzRepository = drizzleAuthzRepository,
): Promise<DocumentAccessResult> {
  if (!isValidUuid(userId)) {
    return { ok: false, permission: null, reason: 'INVALID_USER_ID' };
  }
  if (!isValidUuid(docId)) {
    return { ok: false, permission: null, reason: 'INVALID_DOCUMENT_ID' };
  }

  const document = await repo.findDocumentById(docId);

  // 1. Existence & soft-delete check (runs first so deleted docs are inaccessible to all)
  if (!document) {
    return { ok: false, permission: null, reason: 'DOCUMENT_NOT_FOUND' };
  }
  if (document.deletedAt !== null) {
    return { ok: false, permission: null, reason: 'DOCUMENT_DELETED' };
  }

  // 2. Owner check
  if (document.ownerId === userId) {
    return { ok: true, permission: 'DOWNLOAD' };
  }

  // 3. Admin check (strict boolean check)
  if (isAdmin === true) {
    return { ok: true, permission: 'DOWNLOAD' };
  }

  // 4. Active share check (`revokedAt IS NULL`)
  const activeShare = await repo.findActiveShare(docId, userId);
  if (activeShare && activeShare.revokedAt === null) {
    return { ok: true, permission: activeShare.permission };
  }

  return { ok: false, permission: null, reason: 'ACCESS_DENIED' };
}

/**
 * Server-side authorization guard for document mutation endpoints
 * (e.g., delete, rename, grant share, revoke share).
 *
 * Allows only the document owner or an admin. Shared recipients (even with
 * `DOWNLOAD` permission) are explicitly rejected with `403`.
 */
export async function requireOwnerOrAdmin(
  userId: string,
  isAdmin: boolean,
  docId: string,
  repo: AuthzRepository = drizzleAuthzRepository,
  options: RequireOwnerOrAdminOptions = {},
): Promise<OwnerOrAdminResult> {
  if (!isValidUuid(userId)) {
    return { ok: false, status: 400, reason: 'INVALID_USER_ID' };
  }
  if (!isValidUuid(docId)) {
    return { ok: false, status: 400, reason: 'INVALID_DOCUMENT_ID' };
  }

  const document = await repo.findDocumentById(docId);
  if (!document) {
    return { ok: false, status: 404, reason: 'DOCUMENT_NOT_FOUND' };
  }

  if (document.deletedAt !== null && options.allowDeleted !== true) {
    return { ok: false, status: 410, reason: 'DOCUMENT_DELETED' };
  }

  if (document.ownerId === userId) {
    return { ok: true, actorRole: 'OWNER', document };
  }

  if (isAdmin === true) {
    return { ok: true, actorRole: 'ADMIN', document };
  }

  return { ok: false, status: 403, reason: 'OWNER_OR_ADMIN_REQUIRED' };
}
