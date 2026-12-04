import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createContentStore,
  createDatabase,
  createUsersStore,
  type DatabaseHandle,
} from './index.js';

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

const base = {
  status: 'draft',
  body: [],
  excerpt: null,
  authorId: null,
  parentId: null,
  publishedAt: null,
};

async function exercise(h: DatabaseHandle): Promise<void> {
  const store = createContentStore(h);
  const author = await createUsersStore(h).insert({
    email: 'a@example.com',
    passwordHash: 'x',
    displayName: 'A',
    role: 'author',
  });

  expect(await store.findById(1)).toBeUndefined();
  expect(await store.slugExists('post', 'hello')).toBe(false);

  const published = new Date('2026-11-09T12:00:00.000Z');
  const body = [{ type: 'paragraph', children: [{ type: 'text', text: 'Hi' }] }];
  const a = await store.insert({
    ...base,
    type: 'post',
    title: 'Hello',
    slug: 'hello',
    status: 'published',
    body,
    excerpt: 'Short',
    authorId: author.id,
    publishedAt: published,
  });
  expect(a.createdAt).toBeInstanceOf(Date);
  expect(a.body).toEqual(body);
  expect(a.publishedAt).toEqual(published);

  // The same slug is fine for another type, but not within a type.
  const page = await store.insert({ ...base, type: 'page', title: 'Hello', slug: 'hello' });
  await expect(
    store.insert({ ...base, type: 'post', title: 'Dup', slug: 'hello' }),
  ).rejects.toThrow();
  const b = await store.insert({ ...base, type: 'post', title: 'B', slug: 'b', parentId: null });

  expect(await store.findBySlug('post', 'hello')).toMatchObject({ id: a.id });
  expect(await store.findBySlug('page', 'hello')).toMatchObject({ id: page.id });
  expect(await store.findBySlug('post', 'nope')).toBeUndefined();
  expect(await store.slugExists('post', 'hello')).toBe(true);
  expect(await store.slugExists('post', 'hello', a.id)).toBe(false);

  const updated = await store.update(b.id, { title: 'B2', status: 'private', parentId: a.id });
  expect(updated).toMatchObject({ title: 'B2', status: 'private', parentId: a.id, slug: 'b' });
  expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(b.updatedAt.getTime());
  expect(await store.update(9999, { title: 'x' })).toBeUndefined();
  expect(await store.update(b.id, {})).toMatchObject({ title: 'B2' });

  // Content can move to another author, or to nobody, when a user goes away.
  const other = await createUsersStore(h).insert({
    email: 'other@example.com',
    passwordHash: 'x',
    displayName: 'Other',
    role: 'author',
  });
  expect(await store.reassignAuthor(author.id, other.id)).toBe(1);
  expect((await store.findById(a.id))?.authorId).toBe(other.id);
  expect(await store.reassignAuthor(other.id, null)).toBe(1);
  expect((await store.findById(a.id))?.authorId).toBeNull();
  expect(await store.reassignAuthor(other.id, null)).toBe(0);
  await store.update(a.id, { authorId: author.id });

  // Newest first, with filters and paging.
  expect((await store.list({ limit: 10, offset: 0 })).map((r) => r.id)).toEqual([
    b.id,
    page.id,
    a.id,
  ]);
  expect((await store.list({ type: 'post', limit: 10, offset: 0 })).map((r) => r.id)).toEqual([
    b.id,
    a.id,
  ]);
  expect(
    (await store.list({ statuses: ['published', 'draft'], limit: 10, offset: 0 })).map((r) => r.id),
  ).toEqual([page.id, a.id]);
  expect(
    (await store.list({ authorId: author.id, limit: 10, offset: 0 })).map((r) => r.id),
  ).toEqual([a.id]);
  expect((await store.list({ limit: 1, offset: 1 })).map((r) => r.id)).toEqual([page.id]);

  // Counting ignores paging; sorting has a stable tie-break; search is literal and case-insensitive.
  expect(await store.count({})).toBe(3);
  expect(await store.count({ type: 'post' })).toBe(2);
  expect(await store.count({ statuses: ['published'] })).toBe(1);
  expect(await store.count({ authorId: author.id })).toBe(1);
  expect(await store.count({ slug: 'hello' })).toBe(2);
  expect(
    (await store.list({ orderBy: 'title', direction: 'asc', limit: 10, offset: 0 })).map(
      (r) => r.title,
    ),
  ).toEqual(['B2', 'Hello', 'Hello']);
  expect(
    (await store.list({ orderBy: 'id', direction: 'asc', limit: 10, offset: 0 })).map((r) => r.id),
  ).toEqual([a.id, page.id, b.id]);
  expect(
    (await store.list({ orderBy: 'publishedAt', direction: 'desc', limit: 1, offset: 0 })).map(
      (r) => r.id,
    ),
  ).toHaveLength(1);
  expect((await store.list({ slug: 'b', limit: 10, offset: 0 })).map((r) => r.id)).toEqual([b.id]);
  await store.insert({ ...base, type: 'post', title: '100% Sure_thing \\ end', slug: 'sure' });
  expect(await store.count({ search: 'HELLO' })).toBe(2);
  expect(await store.count({ search: '100%' })).toBe(1);
  expect(await store.count({ search: '%' })).toBe(1);
  expect(await store.count({ search: 'sure_thing' })).toBe(1);
  expect(await store.count({ search: 'sure-thing' })).toBe(0);
  expect(await store.count({ search: '_' })).toBe(1);
  expect(await store.count({ search: '\\' })).toBe(1);
  expect(await store.count({ search: "' or 1=1 --" })).toBe(0);

  // Revisions.
  expect(await store.listRevisions(a.id)).toEqual([]);
  const r1 = await store.insertRevision({
    contentId: a.id,
    snapshot: { title: 'Hello', publishedAt: published.toISOString(), body },
    authorId: author.id,
  });
  const r2 = await store.insertRevision({
    contentId: a.id,
    snapshot: { title: 'v2' },
    authorId: null,
  });
  expect(r1.snapshot).toEqual({ title: 'Hello', publishedAt: published.toISOString(), body });
  expect((await store.listRevisions(a.id)).map((r) => r.id)).toEqual([r2.id, r1.id]);
  expect(await store.findRevision(r1.id)).toMatchObject({ contentId: a.id, authorId: author.id });
  expect(await store.findRevision(9999)).toBeUndefined();

  // Deleting an item deletes its revisions; deleting the author keeps the item.
  expect(await store.delete(a.id)).toBe(true);
  expect(await store.delete(a.id)).toBe(false);
  expect(await store.listRevisions(a.id)).toEqual([]);
  expect(await store.findById(b.id)).toMatchObject({ parentId: null });
}

describe('content store', () => {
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
    await h.db.execute(sql`drop schema public cascade`);
    await h.db.execute(sql`create schema public`);
    await h.migrate();
    await exercise(h);
  });
});

describe('content store search fields and types', () => {
  it('searches the title, excerpt and body text with escaped wildcards, limited by type', async () => {
    handle = createDatabase({ url: ':memory:' });
    await handle.migrate();
    const store = createContentStore(handle);
    const text = (value: string) => [{ type: 'core/paragraph', text: value }];
    const post = await store.insert({
      ...base,
      type: 'post',
      title: 'Alpha',
      slug: 'alpha',
      excerpt: 'About Zebras',
      body: text('Plain words'),
    });
    const page = await store.insert({
      ...base,
      type: 'page',
      title: 'Beta',
      slug: 'beta',
      body: text('Grown 100% organic_tea'),
    });
    await store.insert({ ...base, type: 'attachment', title: 'Gamma', slug: 'gamma' });
    const ids = async (filter: Parameters<typeof store.list>[0]) =>
      (await store.list(filter)).map((row) => row.id).sort();
    const q = { limit: 10, offset: 0 };
    const all: Array<'title' | 'excerpt' | 'body'> = ['title', 'excerpt', 'body'];

    // Title only by default.
    expect(await ids({ ...q, search: 'zebra' })).toEqual([]);
    expect(await ids({ ...q, search: 'zebra', searchIn: ['title', 'excerpt'] })).toEqual([post.id]);
    expect(await ids({ ...q, search: 'PLAIN WORDS', searchIn: ['body'] })).toEqual([post.id]);
    expect(await ids({ ...q, search: 'beta', searchIn: all })).toEqual([page.id]);

    // `%` and `_` are literal in the body too.
    expect(await ids({ ...q, search: '100%', searchIn: all })).toEqual([page.id]);
    expect(await ids({ ...q, search: '%', searchIn: all })).toEqual([page.id]);
    expect(await ids({ ...q, search: 'organic_tea', searchIn: all })).toEqual([page.id]);
    expect(await ids({ ...q, search: 'organic-tea', searchIn: all })).toEqual([]);
    expect(await ids({ ...q, search: "' or 1=1 --", searchIn: all })).toEqual([]);

    // Types: any of the listed ones; an empty list matches nothing.
    expect(await ids({ ...q, types: ['post', 'page'] })).toEqual([post.id, page.id]);
    expect(await store.count({ types: ['page'] })).toBe(1);
    expect(await store.count({ types: [] })).toBe(0);
  });
});
