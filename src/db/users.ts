import { and, eq, inArray, sql } from 'drizzle-orm';
import { writeAuditLog } from '../../lib/audit.ts';
import { db } from './index.ts';
import { auditLogs, users, type User, type UserRole } from './schema.ts';

const INITIAL_ADMIN_EMAIL = 'mullangiyamuna@gmail.com';

export class EmailAccountConflictError extends Error {
  constructor(
    message = 'An account with this email already exists using a different sign-in method.',
  ) {
    super(message);
    this.name = 'EmailAccountConflictError';
  }
}

export interface SyncedUserResult {
  user: User;
  isNewUser: boolean;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  name?: string | null,
  emailVerified: boolean = false,
  authTime?: number,
): Promise<SyncedUserResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const shouldBeInitialAdmin =
    emailVerified && normalizedEmail === INITIAL_ADMIN_EMAIL;
  const initialRole: UserRole = shouldBeInitialAdmin ? 'ADMIN' : 'USER';

  try {
    return await db.transaction(async (tx) => {
      // Serialize concurrent sign-in requests for the same Firebase UID
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`fb_user:${uid}`}))`,
      );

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
        return { user: updated[0], isNewUser: false };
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
        ...(typeof authTime === 'number' ? { authTime } : {}),
      });

      return { user: created, isNewUser: true };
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

/**
 * Records at most one `USER_LOGIN` audit entry per `(userId, authTime)` for
 * Firebase-authenticated sign-ins, using a transaction-scoped PostgreSQL
 * advisory lock so concurrent session checks or client retries cannot duplicate it.
 */
export async function recordFirebaseLoginIfNew(input: {
  userId: string;
  authTime: number;
  signInProvider?: string | null;
}): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`fb_login:${input.userId}`}))`,
      );

      const existing = await tx
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorId, input.userId),
            inArray(auditLogs.action, ['USER_LOGIN', 'USER_REGISTERED']),
            sql`${auditLogs.documentId} IS NULL`,
            sql`${auditLogs.metadata}->>'authProvider' = 'firebase'`,
            sql`${auditLogs.metadata}->>'authTime' = ${String(input.authTime)}`,
          ),
        )
        .limit(1);

      if (existing[0]) {
        return false;
      }

      await writeAuditLog(tx, input.userId, 'USER_LOGIN', null, {
        authProvider: 'firebase',
        authTime: input.authTime,
        ...(input.signInProvider ? { signInProvider: input.signInProvider } : {}),
      });
      return true;
    });
  } catch (error) {
    console.error('Failed to record Firebase login audit entry:', error);
    throw new Error('Failed to record login audit entry.', { cause: error });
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
