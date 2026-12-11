import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documents, shares, users } from '../src/db/schema.ts';

export async function listOwnedGrants(ownerId: string) {
  return db.select({
    id: shares.id,
    documentId: documents.id,
    filename: documents.filename,
    userId: shares.userId,
    email: users.email,
    name: users.name,
    permission: shares.permission,
    updatedAt: shares.updatedAt,
  })
    .from(shares)
    .innerJoin(documents, eq(documents.id, shares.documentId))
    .innerJoin(users, eq(users.id, shares.userId))
    .where(and(
      eq(documents.ownerId, ownerId),
      isNull(documents.deletedAt),
      isNull(shares.revokedAt),
    ))
    .orderBy(asc(shares.updatedAt), asc(shares.id));
}
