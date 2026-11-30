import { count, desc } from 'drizzle-orm';
import type { DatabaseHandle } from './index.js';
import * as pgSchema from './schema.pg.js';
import * as sqliteSchema from './schema.js';

/** A row of the `privacy_audit_log` table, the same on both dialects. */
export interface PrivacyAuditRow {
  id: number;
  action: 'export' | 'erase' | 'retention';
  actorId: number | null;
  subjectHash: string | null;
  counts: Record<string, number>;
  createdAt: Date;
}

export type NewPrivacyAuditRow = Omit<PrivacyAuditRow, 'id' | 'createdAt'>;

/**
 * Data access for the `privacy_audit_log` table. Structurally compatible with the
 * `PrivacyAuditStore` interface of `@nodepress/core`, which this package does not import.
 */
export interface PrivacyAuditTableStore {
  insert(row: NewPrivacyAuditRow): Promise<PrivacyAuditRow>;
  /** Newest first. */
  list(options: { limit: number; offset: number }): Promise<PrivacyAuditRow[]>;
  count(): Promise<number>;
}

/** Audit log store for whichever dialect the handle uses. All queries are parameterized. */
export function createPrivacyAuditStore(handle: DatabaseHandle): PrivacyAuditTableStore {
  return handle.dialect === 'postgres'
    ? build(handle.db, pgSchema.privacyAuditLog)
    : build(handle.db, sqliteSchema.privacyAuditLog);
}

function build(
  dbAny:
    | Extract<DatabaseHandle, { dialect: 'sqlite' }>['db']
    | Extract<DatabaseHandle, { dialect: 'postgres' }>['db'],
  tableAny: typeof sqliteSchema.privacyAuditLog | typeof pgSchema.privacyAuditLog,
): PrivacyAuditTableStore {
  // The two dialects' builders are structurally identical here but nominally different types.
  const db = dbAny as Extract<DatabaseHandle, { dialect: 'sqlite' }>['db'];
  const table = tableAny as typeof sqliteSchema.privacyAuditLog;

  return {
    async insert(row) {
      const [saved] = await db.insert(table).values(row).returning();
      if (!saved) throw new Error('Insert into privacy_audit_log returned no row');
      return saved;
    },
    async list({ limit, offset }) {
      return db.select().from(table).orderBy(desc(table.id)).limit(limit).offset(offset);
    },
    async count() {
      const [row] = await db.select({ total: count() }).from(table);
      return Number(row?.total ?? 0);
    },
  };
}
