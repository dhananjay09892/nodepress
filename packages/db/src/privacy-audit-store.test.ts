import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, createPrivacyAuditStore } from './index.js';
import type { DatabaseHandle } from './index.js';

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

async function exercise(h: DatabaseHandle): Promise<void> {
  const store = createPrivacyAuditStore(h);
  expect(await store.count()).toBe(0);
  const first = await store.insert({
    action: 'export',
    actorId: null,
    subjectHash: 'abc',
    counts: { contactSubmissions: 2 },
  });
  await store.insert({ action: 'erase', actorId: null, subjectHash: 'abc', counts: { user: 1 } });
  expect(first.id).toBeGreaterThan(0);
  expect(first.createdAt).toBeInstanceOf(Date);
  expect(first.counts).toEqual({ contactSubmissions: 2 });
  expect(await store.count()).toBe(2);
  expect((await store.list({ limit: 10, offset: 0 })).map((r) => r.action)).toEqual([
    'erase',
    'export',
  ]);
  expect((await store.list({ limit: 1, offset: 1 })).map((r) => r.action)).toEqual(['export']);
}

describe('privacy audit store', () => {
  it('stores counts and lists newest first (SQLite)', async () => {
    handle = createDatabase({ url: ':memory:' });
    await handle.migrate();
    await exercise(handle);
  });

  it.skipIf(!POSTGRES_URL)('stores counts and lists newest first (PostgreSQL)', async () => {
    const h = createDatabase({ url: POSTGRES_URL! });
    handle = h;
    if (h.dialect !== 'postgres') throw new Error('expected postgres');
    await h.db.execute(sql`drop schema if exists drizzle cascade`);
    await h.db.execute(sql`drop schema public cascade`);
    await h.db.execute(sql`create schema public`);
    await h.migrate();
    await exercise(h);
  });
});
