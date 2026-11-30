import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { countShippedMigrations, firstCount, makeMigrationStatus } from './migration-status.js';

describe('migration status', () => {
  it('counts the journal entries of a migrations folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'np-mig-'));
    mkdirSync(join(dir, 'meta'));
    writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify({ entries: [{}, {}, {}] }));
    expect(countShippedMigrations(dir)).toBe(3);
    expect(countShippedMigrations(join(dir, 'missing'))).toBe(0);
  });

  it('reads a count from libsql and postgres result shapes', () => {
    expect(firstCount({ rows: [{ n: 4 }] })).toBe(4);
    expect(firstCount({ rows: [[5]] })).toBe(5);
    expect(firstCount([{ n: '6' }])).toBe(6);
    expect(firstCount({ rows: [] })).toBe(0);
    expect(firstCount(undefined)).toBe(0);
  });

  it('says whether all migrations are applied', () => {
    expect(makeMigrationStatus(3, 3).current).toBe(true);
    expect(makeMigrationStatus(3, 2).current).toBe(false);
  });
});
