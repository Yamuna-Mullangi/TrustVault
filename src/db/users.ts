import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users, type User, type UserRole } from './schema.ts';

const INITIAL_ADMIN_EMAIL = 'mullangiyamuna@gmail.com';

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
    const result = await db
      .insert(users)
      .values({
        uid,
        email: normalizedEmail,
        name: name ?? null,
        role: initialRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: normalizedEmail,
          name: name ?? null,
          ...(shouldBeInitialAdmin ? { role: 'ADMIN' as const } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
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
