import { eq } from 'drizzle-orm';
import { writeAuditLog } from '../../lib/audit.ts';
import { db } from './index.ts';
import { users, type User, type UserRole } from './schema.ts';

const INITIAL_ADMIN_EMAIL = 'mullangiyamuna@gmail.com';

export class EmailAccountConflictError extends Error {
  constructor(message = 'An account with this email already exists using a different sign-in method.') {
    super(message);
    this.name = 'EmailAccountConflictError';
  }
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  name?: string | null,
  emailVerified: boolean = false,
): Promise<User> {
  const normalizedEmail = email.trim().toLowerCase();
  const shouldBeInitialAdmin =
    emailVerified && normalizedEmail === INITIAL_ADMIN_EMAIL;
  const initialRole: UserRole = shouldBeInitialAdmin ? 'ADMIN' : 'USER';

  try {
    return await db.transaction(async (tx) => {
      const existingByUid = await tx
        .select()
        .from(users)
        .where(eq(users.uid, uid))
        .limit(1);

      if (existingByUid[0]) {
        const updated = await tx
          .update(users)
          .set({
            email: normalizedEmail,
            name: name ?? existingByUid[0].name,
            ...(shouldBeInitialAdmin ? { role: 'ADMIN' as const } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, existingByUid[0].id))
          .returning();
        return updated[0];
      }

      const existingByEmail = await tx
        .select({ id: users.id, uid: users.uid })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existingByEmail[0]) {
        throw new EmailAccountConflictError(
          existingByEmail[0].uid.startsWith('cred:')
            ? 'An email/password account already exists for this email. Please sign in with your email and password.'
            : 'An account with this email already exists under a different identity.',
        );
      }

      const inserted = await tx
        .insert(users)
        .values({
          uid,
          email: normalizedEmail,
          name: name ?? null,
          role: initialRole,
        })
        .returning();

      const created = inserted[0];
      await writeAuditLog(tx, created.id, 'USER_REGISTERED', null, {
        authProvider: 'firebase',
        email: created.email,
      });

      return created;
    });
  } catch (error) {
    if (error instanceof EmailAccountConflictError) {
      throw error;
    }
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function findUserByUid(uid: string): Promise<User | null> {
  try {
    const result = await db
      .select()
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);
    return result[0] ?? null;
  } catch (error) {
    console.error('Database user lookup failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function findUserById(id: string): Promise<User | null> {
  try {
    const result = await db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return result[0] ?? null;
  } catch (error) {
    console.error('Database user lookup by id failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}
