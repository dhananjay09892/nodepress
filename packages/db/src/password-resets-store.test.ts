import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  createPasswordResetsStore,
  createUsersStore,
  type DatabaseHandle,
} from './index.js';

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

async function exercise(h: DatabaseHandle): Promise<void> {
  const users = createUsersStore(h);
  const a = await users.insert({
    email: 'a@example.com',
    passwordHash: 'x',
    displayName: 'A',
    role: 'author',
  });
  const b = await users.insert({
    email: 'b@example.com',
    passwordHash: 'x',
    displayName: 'B',
    role: 'author',
  });
  const store = createPasswordResetsStore(h);
  const future = new Date(Date.now() + 60_000);
  const past = new Date(Date.now() - 60_000);

  const row = await store.insert({ userId: a.id, tokenHash: 'h1', expiresAt: future });
  expect(row).toMatchObject({ userId: a.id, tokenHash: 'h1' });
  expect(row.createdAt).toBeInstanceOf(Date);
  // The hash is unique.
  await expect(
    store.insert({ userId: b.id, tokenHash: 'h1', expiresAt: future }),
  ).rejects.toThrow();

  // take returns the row once and removes it.
  expect((await store.take('h1'))?.id).toBe(row.id);
  expect(await store.take('h1')).toBeUndefined();

  await store.insert({ userId: a.id, tokenHash: 'h2', expiresAt: past });
  await store.insert({ userId: a.id, tokenHash: 'h3', expiresAt: future });
  await store.insert({ userId: b.id, tokenHash: 'h4', expiresAt: future });
  expect(await store.deleteExpired(new Date())).toBe(1);
  expect(await store.deleteByUser(a.id)).toBe(1);
  expect(await store.deleteByUser(a.id)).toBe(0);
  expect(await store.take('h4')).toBeDefined();
}

describe('password resets store', () => {
  it('works on SQLite', async () => {
    handle = createDatabase({ url: ':memory:' });
    await handle.migrate();
    await exercise(handle);
  });

  it.skipIf(!POSTGRES_URL)('works on PostgreSQL', async () => {
    const h = createDatabase({ url: POSTGRES_URL! });
    handle = h;
    if (h.dialect !== 'postgres') throw new Error('expected postgres');
    await h.db.execute(sql`drop schema if exists drizzle cascade`);
    await h.db.execute(sql`drop schema if exists public cascade`);
    await h.db.execute(sql`create schema public`);
    await h.migrate();
    await exercise(h);
  });
});
