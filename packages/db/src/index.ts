import { createClient } from '@libsql/client';
import { sql } from 'drizzle-orm';
import { drizzle as drizzleLibsql, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate as migrateLibsql } from 'drizzle-orm/libsql/migrator';
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator';
import { backfillSearchText } from './content-store.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { DEFAULT_DATABASE_URL, detectDialect, migrationsSubdir, type Dialect } from './dialect.js';
import {
  countShippedMigrations,
  firstCount,
  makeMigrationStatus,
  type MigrationStatus,
} from './migration-status.js';
import * as pgSchema from './schema.pg.js';
import * as schema from './schema.js';

export * from './schema.js';
export * from './dialect.js';
/** SQLite tables (also exported at the top level for backwards compatibility). */
export { schema, schema as sqliteSchema };
/** PostgreSQL tables: same names and row shapes as the SQLite ones. */
export { pgSchema };

/** Drizzle database for the SQLite/libSQL dialect. */
export type Database = LibSQLDatabase<typeof schema>;
/** Drizzle database for the PostgreSQL dialect. */
export type PostgresDatabase = PostgresJsDatabase<typeof pgSchema>;

export interface DatabaseOptions {
  /**
   * Database URL. The dialect is picked from it:
   * - `file:./nodepress.db` (local SQLite file — the default)
   * - `:memory:` (tests)
   * - `libsql://my-site.turso.io` (hosted libSQL / Turso)
   * - `postgres://user:pass@host:5432/db` (PostgreSQL)
   */
  url?: string;
  /** libSQL auth token (Turso). Ignored for PostgreSQL. */
  authToken?: string;
  /** Maximum PostgreSQL pool size (default 10). Ignored for SQLite. */
  maxConnections?: number;
}

interface BaseDatabaseHandle {
  readonly dialect: Dialect;
  /** Run pending migrations shipped with @nodepress/db for this dialect. */
  migrate(): Promise<void>;
  /** Returns true if the database answers a trivial query. */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface SqliteDatabaseHandle extends BaseDatabaseHandle {
  readonly dialect: 'sqlite';
  db: Database;
}

export interface PostgresDatabaseHandle extends BaseDatabaseHandle {
  readonly dialect: 'postgres';
  db: PostgresDatabase;
}

/** Narrow on `handle.dialect` to get the matching typed `db`. */
export type DatabaseHandle = SqliteDatabaseHandle | PostgresDatabaseHandle;

/** Absolute path of the migrations folder for a dialect. */
export function migrationsFolder(dialect: Dialect): string {
  return fileURLToPath(new URL(`../${migrationsSubdir(dialect)}`, import.meta.url));
}

export {
  countShippedMigrations,
  makeMigrationStatus,
  type MigrationStatus,
} from './migration-status.js';

/** How many migrations this version ships and how many the database has applied. */
export async function migrationStatus(handle: DatabaseHandle): Promise<MigrationStatus> {
  const total = countShippedMigrations(migrationsFolder(handle.dialect));
  let applied = 0;
  try {
    applied = firstCount(
      handle.dialect === 'postgres'
        ? await handle.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)
        : await handle.db.run(sql`select count(*) as n from __drizzle_migrations`),
    );
  } catch {
    // No migrations table yet: nothing has been applied.
  }
  return makeMigrationStatus(total, applied);
}

function assertMigrations(dialect: Dialect): string {
  const folder = migrationsFolder(dialect);
  if (!existsSync(folder)) {
    throw new Error(
      `No ${dialect} migrations found. Run \`pnpm --filter @nodepress/db db:generate\` to create them.`,
    );
  }
  return folder;
}

export function createDatabase(options: DatabaseOptions = {}): DatabaseHandle {
  const url = options.url ?? DEFAULT_DATABASE_URL;
  return detectDialect(url) === 'postgres'
    ? createPostgresDatabase(url, options)
    : createSqliteDatabase(url, options);
}

function createSqliteDatabase(url: string, options: DatabaseOptions): SqliteDatabaseHandle {
  const client = createClient({
    url,
    ...(options.authToken ? { authToken: options.authToken } : {}),
  });
  const db = drizzleLibsql(client, { schema });

  return {
    dialect: 'sqlite',
    db,
    async migrate() {
      await migrateLibsql(db, { migrationsFolder: assertMigrations('sqlite') });
      await backfillSearchText(this);
    },
    async ping() {
      try {
        await db.run(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      client.close();
    },
  };
}

function createPostgresDatabase(url: string, options: DatabaseOptions): PostgresDatabaseHandle {
  // postgres.js connects lazily, so creating the handle never blocks or throws on a down server.
  const client = postgres(url, {
    max: options.maxConnections ?? 10,
    onnotice: () => {}, // keep "relation already exists, skipping" notices out of the logs
  });
  const db = drizzlePostgres(client, { schema: pgSchema });

  return {
    dialect: 'postgres',
    db,
    async migrate() {
      await migratePostgres(db, { migrationsFolder: assertMigrations('postgres') });
      await backfillSearchText(this);
    },
    async ping() {
      try {
        await db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      await client.end({ timeout: 5 });
    },
  };
}

export { createOptionsStore, type OptionRecord, type OptionsTableStore } from './options-store.js';
export { createPluginsStore, type PluginRecord, type PluginsTableStore } from './plugins-store.js';

/** Runs one SQL statement as written (no parameters). Used for plugin-owned migrations. */
export interface SqlStatementRunner {
  readonly dialect: Dialect;
  run(statement: string): Promise<void>;
}

/**
 * A runner for raw SQL statements on whichever dialect the handle uses. Only for text that
 * the site owner installed (plugin migration files); never pass user input to it.
 */
export function createSqlRunner(handle: DatabaseHandle): SqlStatementRunner {
  return {
    dialect: handle.dialect,
    async run(statement) {
      if (handle.dialect === 'postgres') await handle.db.execute(sql.raw(statement));
      else await handle.db.run(sql.raw(statement));
    },
  };
}
/** Runs one statement with values bound to its `?` placeholders (what plugins get through `context.db`). */
export interface ParameterizedStatementRunner {
  readonly dialect: Dialect;
  query(statement: string, values: readonly unknown[]): Promise<Array<Record<string, unknown>>>;
  execute(statement: string, values: readonly unknown[]): Promise<void>;
}

/**
 * Put the values of a statement written with `?` placeholders into a drizzle query as bound
 * parameters (`$1`, `$2`… on PostgreSQL); they never become part of the SQL text. The text itself
 * must not contain a `?` that is not a placeholder, which is the caller's check (plugin SQL has no
 * string literals, so every `?` is a placeholder).
 */
function bind(statement: string, values: readonly unknown[], dialect: Dialect) {
  const chunks = statement.split('?');
  if (chunks.length - 1 !== values.length) {
    throw new Error(
      `The statement has ${chunks.length - 1} placeholder(s) but ${values.length} value(s).`,
    );
  }
  let query = sql.raw(chunks[0] ?? '');
  values.forEach((value, index) => {
    query = sql`${query}${dialect === 'sqlite' ? sqliteValue(value) : value}${sql.raw(chunks[index + 1] ?? '')}`;
  });
  return query;
}

/** SQLite binds numbers, strings, bytes and null: dates become ISO text and booleans 1 or 0. */
function sqliteValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/** A runner for statements with bound values on whichever dialect the handle uses. */
export function createParameterizedRunner(handle: DatabaseHandle): ParameterizedStatementRunner {
  return {
    dialect: handle.dialect,
    async query(statement, values) {
      const query = bind(statement, values, handle.dialect);
      if (handle.dialect === 'postgres') {
        return Array.from(await handle.db.execute(query)) as Array<Record<string, unknown>>;
      }
      return (await handle.db.all(query)) as Array<Record<string, unknown>>;
    },
    async execute(statement, values) {
      const query = bind(statement, values, handle.dialect);
      if (handle.dialect === 'postgres') await handle.db.execute(query);
      else await handle.db.run(query);
    },
  };
}
export {
  createUsersStore,
  type UserRow,
  type NewUserRow,
  type UserRowPatch,
  type UsersTableStore,
} from './users-store.js';
export {
  createSessionsStore,
  type SessionRow,
  type NewSessionRow,
  type SessionsTableStore,
} from './sessions-store.js';
export {
  createApiTokensStore,
  type ApiTokenRow,
  type NewApiTokenRow,
  type ApiTokensTableStore,
} from './api-tokens-store.js';
export {
  createPasswordResetsStore,
  type PasswordResetRow,
  type NewPasswordResetRow,
  type PasswordResetsTableStore,
} from './password-resets-store.js';
export {
  createTwoFactorStore,
  type TwoFactorRow,
  type TwoFactorTableStore,
} from './two-factor-store.js';
export {
  createContentStore,
  type ContentRow,
  type NewContentRow,
  type ContentRowPatch,
  type ContentRowFilter,
  type ContentRowQuery,
  type ContentBlockRow,
  type RevisionRow,
  type ContentTableStore,
} from './content-store.js';
export {
  createContactSubmissionsStore,
  type ContactSubmissionRow,
  type NewContactSubmissionRow,
  type ContactSubmissionsTableStore,
} from './contact-store.js';
export {
  createPrivacyAuditStore,
  type PrivacyAuditRow,
  type NewPrivacyAuditRow,
  type PrivacyAuditTableStore,
} from './privacy-audit-store.js';
export { createContentMetaStore, type ContentMetaTableStore } from './content-meta-store.js';
export {
  createSlugRedirectsStore,
  type SlugRedirectRow,
  type NewSlugRedirectRow,
  type SlugRedirectsTableStore,
} from './slug-redirects-store.js';
export {
  createTaxonomyStore,
  type TermRow,
  type NewTermRow,
  type TermRowPatch,
  type TaxonomyTableStore,
} from './taxonomy-store.js';
export {
  createJobsStore,
  type JobRow,
  type JobRowStatus,
  type JobRowQuery,
  type NewJobRow,
  type JobsTableStore,
} from './jobs-store.js';
export {
  createMediaStore,
  type MediaRow,
  type NewMediaRow,
  type MediaRowQuery,
  type MediaTableStore,
} from './media-store.js';
