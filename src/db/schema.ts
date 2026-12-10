import { relations, sql } from 'drizzle-orm';
import {
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * PostgreSQL binary column (`bytea`) for storing raw encrypted/uploaded document bytes.
 */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const userRoleEnum = pgEnum('user_role', ['USER', 'ADMIN']);
export const sharePermissionEnum = pgEnum('share_permission', ['VIEW', 'DOWNLOAD']);

export type UserRole = (typeof userRoleEnum.enumValues)[number];
export type SharePermission = (typeof sharePermissionEnum.enumValues)[number];

/**
 * Users table linked to Firebase Auth UID with RBAC role (`USER` | `ADMIN`).
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    name: text('name'),
    passwordHash: text('password_hash'),
    role: userRoleEnum('role').notNull().default('USER'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('users_role_idx').on(table.role),
  ],
);

/**
 * Documents table storing file bytes in PostgreSQL `bytea` with soft-delete (`deleted_at`).
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    fileBytes: bytea('file_bytes').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('documents_owner_id_idx').on(table.ownerId),
    index('documents_deleted_at_idx').on(table.deletedAt),
  ],
);

/**
 * Shares table granting `VIEW` or `DOWNLOAD` permission on a document to a user.
 * A share is active if and only if `revoked_at IS NULL`.
 * The partial unique index enforces at most one active share per (document_id, user_id)
 * while allowing historical revoked shares to be retained for forensic auditing.
 */
export const shares = pgTable(
  'shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permission: sharePermissionEnum('permission').notNull().default('VIEW'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('shares_active_doc_user_uidx')
      .on(table.documentId, table.userId)
      .where(sql`${table.revokedAt} IS NULL`),
    index('shares_doc_user_revoked_idx').on(table.documentId, table.userId, table.revokedAt),
    index('shares_user_id_idx').on(table.userId),
  ],
);

/**
 * Tamper-evident hash-chained AuditLog table recording security and document events.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    seq: serial('seq').notNull().unique(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    hash: text('hash').notNull().unique(),
    prevHash: text('prev_hash'),
  },
  (table) => [
    index('audit_logs_actor_id_idx').on(table.actorId),
    index('audit_logs_document_id_idx').on(table.documentId),
    index('audit_logs_created_at_idx').on(table.createdAt),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  ownedDocuments: many(documents),
  shares: many(shares),
  auditLogs: many(auditLogs),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  owner: one(users, {
    fields: [documents.ownerId],
    references: [users.id],
  }),
  shares: many(shares),
  auditLogs: many(auditLogs),
}));

export const sharesRelations = relations(shares, ({ one }) => ({
  document: one(documents, {
    fields: [shares.documentId],
    references: [documents.id],
  }),
  user: one(users, {
    fields: [shares.userId],
    references: [users.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  actor: one(users, {
    fields: [auditLogs.actorId],
    references: [users.id],
  }),
  document: one(documents, {
    fields: [auditLogs.documentId],
    references: [documents.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type Share = typeof shares.$inferSelect;
export type NewShare = typeof shares.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
