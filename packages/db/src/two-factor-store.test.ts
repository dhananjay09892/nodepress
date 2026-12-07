import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  createTwoFactorStore,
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
  const store = createTwoFactorStore(h);

  expect(await store.find(a.id)).toBeUndefined();
  expect(await store.savePending(a.id, 'enc1')).toBe(true);
  // Starting again replaces the pending secret.
  expect(await store.savePending(a.id, 'enc2')).toBe(true);
  const pending = await store.find(a.id);
  expect(pending).toMatchObject({ secretEnc: 'enc2', enabledAt: null, lastStep: null });
  expect(pending!.createdAt).toBeInstanceOf(Date);

  const enabledAt = new Date('2030-01-01T00:00:00Z');
  expect(await store.activate(a.id, enabledAt, 100)).toBe(true);
  expect(await store.activate(a.id, enabledAt, 101)).toBe(false);
  expect(await store.savePending(a.id, 'enc3')).toBe(false);
  expect(await store.find(a.id)).toMatchObject({ secretEnc: 'enc2', lastStep: 100 });
  expect((await store.find(a.id))!.enabledAt!.getTime()).toBe(enabledAt.getTime());
  expect(await store.activate(b.id, enabledAt, 1)).toBe(false);

  // A step is accepted once, and only if newer than the last one.
  expect(await store.claimStep(a.id, 100)).toBe(false);
  expect(await store.claimStep(a.id, 99)).toBe(false);
  expect(await store.claimStep(a.id, 101)).toBe(true);
  expect(await store.claimStep(a.id, 101)).toBe(false);
  expect(await store.claimStep(b.id, 1)).toBe(false);

  await store.replaceRecoveryCodes(a.id, ['h1', 'h2', 'h3']);
  await store.replaceRecoveryCodes(b.id, ['h1']);
  expect(await store.countRecoveryCodes(a.id)).toBe(3);
  expect(await store.takeRecoveryCode(a.id, 'h1')).toBe(true);
  expect(await store.takeRecoveryCode(a.id, 'h1')).toBe(false);
  expect(await store.takeRecoveryCode(a.id, 'nope')).toBe(false);
  expect(await store.countRecoveryCodes(a.id)).toBe(2);
  await store.replaceRecoveryCodes(a.id, ['n1']);
  expect(await store.countRecoveryCodes(a.id)).toBe(1);

  expect(await store.remove(a.id)).toBe(true);
  expect(await store.remove(a.id)).toBe(false);
  expect(await store.find(a.id)).toBeUndefined();
  expect(await store.countRecoveryCodes(a.id)).toBe(0);
  // Another user's codes are untouched.
  expect(await store.countRecoveryCodes(b.id)).toBe(1);
}

describe('two-factor store', () => {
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
