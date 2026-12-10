import crypto from 'node:crypto';
import { asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { auditLogs, documents, users, type AuditLog } from '../src/db/schema.ts';

export const GENESIS_PREV_HASH = 'GENESIS';

/**
 * Fixed 32-bit advisory lock key scoped to audit chain appends inside transactions.
 * Prevents concurrent transactions from reading the same `prevHash` and forking the chain.
 */
const AUDIT_CHAIN_LOCK_KEY = 78782817;

/**
 * Type extracted from Drizzle's `db.transaction` callback parameter so `writeAuditLog`
 * MUST be invoked inside an active database transaction (never against the raw `db` pool).
 */
export type AuditLogTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface AuditHashInput {
  prevHash: string | null;
  actorId: string | null;
  action: string;
  documentId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date | string;
}

export interface AuditChainEntry {
  id: string;
  seq?: number;
  actorId: string | null;
  action: string;
  documentId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date | string;
  hash: string;
  prevHash: string | null;
}

export interface AuditLogViewItem {
  id: string;
  seq: number;
  actorId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  documentId: string | null;
  documentFilename: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
  hash: string;
  prevHash: string | null;
}

export type AuditChainFailureReason =
  | 'GENESIS_PREV_HASH_INVALID'
  | 'PREV_HASH_MISMATCH'
  | 'HASH_MISMATCH';

export type AuditVerificationResult =
  | {
      valid: true;
      totalEntries: number;
      latestHash: string | null;
    }
  | {
      valid: false;
      brokenAtIndex: number;
      entryId: string;
      reason: AuditChainFailureReason;
      totalEntries: number;
    };

export interface AuditRepository {
  listAuditLogsForUser(userId: string, isAdmin: boolean, limit?: number): Promise<AuditLogViewItem[]>;
  verifyChain(): Promise<AuditVerificationResult>;
}

/**
 * Produces deterministic canonical JSON with recursively sorted object keys.
 * Essential for PostgreSQL `jsonb` columns, which do not preserve key insertion order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const pairs = sortedKeys.map(
      (key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`,
    );
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Normalizes a Date or ISO string to an exact UTC ISO-8601 timestamp string.
 */
function normalizeTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Invalid audit log timestamp.');
  }
  return date.toISOString();
}

/**
 * Calculates the SHA-256 hex digest binding `prevHash` and the current entry's fields.
 */
export function computeAuditHash(input: AuditHashInput): string {
  const canonicalPayload = canonicalizeJson({
    prevHash: input.prevHash ?? GENESIS_PREV_HASH,
    actorId: input.actorId ?? null,
    action: input.action,
    documentId: input.documentId ?? null,
    metadata: input.metadata ?? null,
    createdAt: normalizeTimestamp(input.createdAt),
  });

  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Writes a tamper-evident, SHA-256 hash-chained audit entry inside an active Drizzle transaction.
 *
 * Acquires a transaction-scoped advisory lock (`pg_advisory_xact_lock`) so concurrent
 * mutations serialize their `prevHash` lookup and insert, preventing hash-chain forks.
 */
export async function writeAuditLog(
  tx: AuditLogTransaction,
  actorId: string | null,
  action: string,
  documentId: string | null = null,
  metadata: Record<string, unknown> | null = null,
): Promise<AuditLog> {
  if (!action || typeof action !== 'string' || action.trim().length === 0) {
    throw new Error('Audit log action must be a non-empty string.');
  }

  const normalizedAction = action.trim();
  const normalizedMetadata = metadata ? JSON.parse(canonicalizeJson(metadata)) : null;

  try {
    // Serialize audit log appends across concurrent transactions until commit/rollback
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_KEY})`);

    const latestRows = await tx
      .select({ hash: auditLogs.hash })
      .from(auditLogs)
      .orderBy(desc(auditLogs.seq))
      .limit(1);

    const prevHash = latestRows[0]?.hash ?? null;
    const createdAt = new Date();
    const hash = computeAuditHash({
      prevHash,
      actorId,
      action: normalizedAction,
      documentId,
      metadata: normalizedMetadata,
      createdAt,
    });

    const inserted = await tx
      .insert(auditLogs)
      .values({
        actorId,
        action: normalizedAction,
        documentId,
        metadata: normalizedMetadata,
        createdAt,
        hash,
        prevHash,
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Failed to write audit log inside transaction:', error);
    throw new Error('Failed to record audit entry.', { cause: error });
  }
}

/**
 * Pure hash-chain verifier. Walks ordered entries from index 0 to N-1, verifying:
 * 1. Entry 0 has `prevHash === null` (genesis link).
 * 2. Every subsequent entry's `prevHash` matches the immediately preceding entry's `hash`.
 * 3. Every entry's stored `hash` matches the freshly recomputed SHA-256 digest of its fields.
 */
export function verifyAuditChain(entries: AuditChainEntry[]): AuditVerificationResult {
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];

    if (i === 0) {
      if (entry.prevHash !== null) {
        return {
          valid: false,
          brokenAtIndex: 0,
          entryId: entry.id,
          reason: 'GENESIS_PREV_HASH_INVALID',
          totalEntries: entries.length,
        };
      }
    } else {
      const expectedPrevHash = entries[i - 1].hash;
      if (
        entry.prevHash === null ||
        !timingSafeHexEqual(entry.prevHash, expectedPrevHash)
      ) {
        return {
          valid: false,
          brokenAtIndex: i,
          entryId: entry.id,
          reason: 'PREV_HASH_MISMATCH',
          totalEntries: entries.length,
        };
      }
    }

    const expectedHash = computeAuditHash({
      prevHash: entry.prevHash,
      actorId: entry.actorId,
      action: entry.action,
      documentId: entry.documentId,
      metadata: entry.metadata,
      createdAt: entry.createdAt,
    });

    if (!entry.hash || !timingSafeHexEqual(entry.hash, expectedHash)) {
      return {
        valid: false,
        brokenAtIndex: i,
        entryId: entry.id,
        reason: 'HASH_MISMATCH',
        totalEntries: entries.length,
      };
    }
  }

  return {
    valid: true,
    totalEntries: entries.length,
    latestHash: entries.length > 0 ? entries[entries.length - 1].hash : null,
  };
}

/**
 * Loads the complete audit log ordered by monotonic `seq ASC` and verifies its integrity.
 */
export async function verifyAuditLogFromDb(): Promise<AuditVerificationResult> {
  try {
    const rows = await db
      .select({
        id: auditLogs.id,
        seq: auditLogs.seq,
        actorId: auditLogs.actorId,
        action: auditLogs.action,
        documentId: auditLogs.documentId,
        metadata: auditLogs.metadata,
        createdAt: auditLogs.createdAt,
        hash: auditLogs.hash,
        prevHash: auditLogs.prevHash,
      })
      .from(auditLogs)
      .orderBy(asc(auditLogs.seq));

    return verifyAuditChain(rows);
  } catch (error) {
    console.error('Failed to query audit log for verification:', error);
    throw new Error('Audit verification failed. Please try again later.', {
      cause: error,
    });
  }
}

/**
 * Lists audit log entries scoped strictly by caller role:
 * - ADMIN: sees all vault audit entries.
 * - USER (document owner): sees only audit entries for documents they own
 *   plus their own non-document auth events. Never leaks other users' document activity.
 */
export async function listAuditLogsFromDb(
  userId: string,
  isAdmin: boolean,
  limit: number = 150,
): Promise<AuditLogViewItem[]> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);

  try {
    if (isAdmin) {
      return await db
        .select({
          id: auditLogs.id,
          seq: auditLogs.seq,
          actorId: auditLogs.actorId,
          actorEmail: users.email,
          actorName: users.name,
          action: auditLogs.action,
          documentId: auditLogs.documentId,
          documentFilename: documents.filename,
          metadata: auditLogs.metadata,
          createdAt: auditLogs.createdAt,
          hash: auditLogs.hash,
          prevHash: auditLogs.prevHash,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.actorId, users.id))
        .leftJoin(documents, eq(auditLogs.documentId, documents.id))
        .orderBy(desc(auditLogs.seq))
        .limit(safeLimit);
    }

    const ownedDocs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.ownerId, userId));

    const ownedDocIds = ownedDocs.map((d) => d.id);

    const scopePredicate =
      ownedDocIds.length > 0
        ? or(
            inArray(auditLogs.documentId, ownedDocIds),
            sql`(${auditLogs.actorId} = ${userId} AND ${auditLogs.documentId} IS NULL)`,
          )
        : sql`(${auditLogs.actorId} = ${userId} AND ${auditLogs.documentId} IS NULL)`;

    return await db
      .select({
        id: auditLogs.id,
        seq: auditLogs.seq,
        actorId: auditLogs.actorId,
        actorEmail: users.email,
        actorName: users.name,
        action: auditLogs.action,
        documentId: auditLogs.documentId,
        documentFilename: documents.filename,
        metadata: auditLogs.metadata,
        createdAt: auditLogs.createdAt,
        hash: auditLogs.hash,
        prevHash: auditLogs.prevHash,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.actorId, users.id))
      .leftJoin(documents, eq(auditLogs.documentId, documents.id))
      .where(scopePredicate)
      .orderBy(desc(auditLogs.seq))
      .limit(safeLimit);
  } catch (error) {
    console.error('Failed to list audit logs:', error);
    throw new Error('Failed to load audit trail. Please try again later.', {
      cause: error,
    });
  }
}

export const drizzleAuditRepository: AuditRepository = {
  listAuditLogsForUser: listAuditLogsFromDb,
  verifyChain: verifyAuditLogFromDb,
};
