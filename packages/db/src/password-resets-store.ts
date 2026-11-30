import { eq, lte } from 'drizzle-orm';
import type { DatabaseHandle } from './index.js';
import * as pgSchema from './schema.pg.js';
import * as sqliteSchema from './schema.js';

/** A row of the `password_resets` table, the same on both dialects. `tokenHash` is the SHA-256 of the secret. */
export interface PasswordResetRow {
  id: number;
  userId: number;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface NewPasswordResetRow {
  userId: number;
  tokenHash: string;
  expiresAt: Date;
}

/**
 * Data access for the `password_resets` table. Structurally compatible with the
 * `PasswordResetsStore` interface of `@nodepress/core`, which this package does not import.
 */
export interface PasswordResetsTableStore {
  insert(row: NewPasswordResetRow): Promise<PasswordResetRow>;
  /** Delete the row with this hash and return it (one statement, so a token is taken once). */
  take(tokenHash: string): Promise<PasswordResetRow | undefined>;
  deleteByUser(userId: number): Promise<number>;
  deleteExpired(now: Date): Promise<number>;
}

/** Password reset store for whichever dialect the handle uses. All queries are parameterized (Drizzle). */
export function createPasswordResetsStore(handle: DatabaseHandle): PasswordResetsTableStore {
  return handle.dialect === 'postgres'
    ? build(handle.db, pgSchema.passwordResets)
    : build(handle.db, sqliteSchema.passwordResets);
}

function build(
  dbAny:
    | Extract<DatabaseHandle, { dialect: 'sqlite' }>['db']
    | Extract<DatabaseHandle, { dialect: 'postgres' }>['db'],
  tableAny: typeof sqliteSchema.passwordResets | typeof pgSchema.passwordResets,
): PasswordResetsTableStore {
  // The two dialects' builders are structurally identical here but nominally different types.
  const db = dbAny as Extract<DatabaseHandle, { dialect: 'sqlite' }>['db'];
  const resets = tableAny as typeof sqliteSchema.passwordResets;

  return {
    async insert(row) {
      const [created] = await db.insert(resets).values(row).returning();
      if (!created) throw new Error('Insert into password_resets returned no row');
      return created;
    },
    async take(tokenHash) {
      const [row] = await db.delete(resets).where(eq(resets.tokenHash, tokenHash)).returning();
      return row;
    },
    async deleteByUser(userId) {
      const removed = await db
        .delete(resets)
        .where(eq(resets.userId, userId))
        .returning({ id: resets.id });
      return removed.length;
    },
    async deleteExpired(now) {
      const removed = await db
        .delete(resets)
        .where(lte(resets.expiresAt, now))
        .returning({ id: resets.id });
      return removed.length;
    },
  };
}
