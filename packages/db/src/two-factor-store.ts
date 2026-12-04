import { and, count, eq, isNull, lt, or } from 'drizzle-orm';
import type { DatabaseHandle } from './index.js';
import * as pgSchema from './schema.pg.js';
import * as sqliteSchema from './schema.js';

/** A row of the `two_factor` table, the same on both dialects. `secretEnc` is the encrypted TOTP secret. */
export interface TwoFactorRow {
  userId: number;
  secretEnc: string;
  enabledAt: Date | null;
  lastStep: number | null;
  createdAt: Date;
}

/**
 * Data access for the `two_factor` and `two_factor_recovery_codes` tables. Structurally
 * compatible with the `TwoFactorStore` interface of `@nodepress/core`, which this package does
 * not import.
 */
export interface TwoFactorTableStore {
  find(userId: number): Promise<TwoFactorRow | undefined>;
  /** Start (or restart) set-up with a new encrypted secret. Does nothing, and returns false, when 2FA is already on. */
  savePending(userId: number, secretEnc: string): Promise<boolean>;
  /** Turn 2FA on, remembering the step of the confirming code. False when it was already on or not started. */
  activate(userId: number, enabledAt: Date, step: number): Promise<boolean>;
  /** Accept a time step if it is newer than the last accepted one (one statement, so a code is used once). */
  claimStep(userId: number, step: number): Promise<boolean>;
  /** Remove the secret and every recovery code. */
  remove(userId: number): Promise<boolean>;
  /** Replace all recovery codes of the user with these hashes. */
  replaceRecoveryCodes(userId: number, hashes: string[]): Promise<void>;
  /** Delete the recovery code with this hash and report whether there was one (one statement). */
  takeRecoveryCode(userId: number, hash: string): Promise<boolean>;
  countRecoveryCodes(userId: number): Promise<number>;
}

/** Two-factor store for whichever dialect the handle uses. All queries are parameterized (Drizzle). */
export function createTwoFactorStore(handle: DatabaseHandle): TwoFactorTableStore {
  return handle.dialect === 'postgres'
    ? build(handle.db, pgSchema.twoFactor, pgSchema.twoFactorRecoveryCodes)
    : build(handle.db, sqliteSchema.twoFactor, sqliteSchema.twoFactorRecoveryCodes);
}

function build(
  dbAny:
    | Extract<DatabaseHandle, { dialect: 'sqlite' }>['db']
    | Extract<DatabaseHandle, { dialect: 'postgres' }>['db'],
  tableAny: typeof sqliteSchema.twoFactor | typeof pgSchema.twoFactor,
  codesAny: typeof sqliteSchema.twoFactorRecoveryCodes | typeof pgSchema.twoFactorRecoveryCodes,
): TwoFactorTableStore {
  // The two dialects' builders are structurally identical here but nominally different types.
  const db = dbAny as Extract<DatabaseHandle, { dialect: 'sqlite' }>['db'];
  const factor = tableAny as typeof sqliteSchema.twoFactor;
  const codes = codesAny as typeof sqliteSchema.twoFactorRecoveryCodes;

  return {
    async find(userId) {
      const [row] = await db.select().from(factor).where(eq(factor.userId, userId));
      return row;
    },
    async savePending(userId, secretEnc) {
      const [existing] = await db.select().from(factor).where(eq(factor.userId, userId));
      if (existing?.enabledAt) return false;
      if (existing) {
        const changed = await db
          .update(factor)
          .set({ secretEnc, lastStep: null })
          .where(and(eq(factor.userId, userId), isNull(factor.enabledAt)))
          .returning({ userId: factor.userId });
        return changed.length > 0;
      }
      const inserted = await db
        .insert(factor)
        .values({ userId, secretEnc })
        .onConflictDoNothing()
        .returning({ userId: factor.userId });
      return inserted.length > 0;
    },
    async activate(userId, enabledAt, step) {
      const changed = await db
        .update(factor)
        .set({ enabledAt, lastStep: step })
        .where(and(eq(factor.userId, userId), isNull(factor.enabledAt)))
        .returning({ userId: factor.userId });
      return changed.length > 0;
    },
    async claimStep(userId, step) {
      const changed = await db
        .update(factor)
        .set({ lastStep: step })
        .where(
          and(eq(factor.userId, userId), or(isNull(factor.lastStep), lt(factor.lastStep, step))),
        )
        .returning({ userId: factor.userId });
      return changed.length > 0;
    },
    async remove(userId) {
      await db.delete(codes).where(eq(codes.userId, userId));
      const removed = await db
        .delete(factor)
        .where(eq(factor.userId, userId))
        .returning({ userId: factor.userId });
      return removed.length > 0;
    },
    async replaceRecoveryCodes(userId, hashes) {
      await db.delete(codes).where(eq(codes.userId, userId));
      if (hashes.length > 0) {
        await db.insert(codes).values(hashes.map((codeHash) => ({ userId, codeHash })));
      }
    },
    async takeRecoveryCode(userId, hash) {
      const removed = await db
        .delete(codes)
        .where(and(eq(codes.userId, userId), eq(codes.codeHash, hash)))
        .returning({ id: codes.id });
      return removed.length > 0;
    },
    async countRecoveryCodes(userId) {
      const [row] = await db.select({ n: count() }).from(codes).where(eq(codes.userId, userId));
      return row?.n ?? 0;
    },
  };
}
