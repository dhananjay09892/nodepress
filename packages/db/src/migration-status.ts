import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface MigrationStatus {
  /** Migrations shipped with this version. */
  total: number;
  /** Migrations recorded as applied in the database. */
  applied: number;
  /** True when every shipped migration has been applied. */
  current: boolean;
}

/** How many migrations a drizzle migrations folder holds (the entries of `meta/_journal.json`). */
export function countShippedMigrations(folder: string): number {
  const file = join(folder, 'meta', '_journal.json');
  if (!existsSync(file)) return 0;
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown };
  return Array.isArray(journal.entries) ? journal.entries.length : 0;
}

/** Reads the first number out of the first row of a query result of either driver. */
export function firstCount(result: unknown): number {
  const rows = (Array.isArray(result) ? result : (result as { rows?: unknown } | undefined)?.rows) as
    | unknown[]
    | undefined;
  const row = rows?.[0] as Record<string, unknown> | unknown[] | undefined;
  if (!row) return 0;
  const value = Array.isArray(row) ? row[0] : (row['n'] ?? (row as Record<number, unknown>)[0]);
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function makeMigrationStatus(total: number, applied: number): MigrationStatus {
  return { total, applied, current: applied >= total };
}
