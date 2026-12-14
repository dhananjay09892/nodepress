import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createContentStore,
  createDatabase,
  pgSchema,
  schema,
  type ContentBlockRow,
  type ContentRowQuery,
  type DatabaseHandle,
} from './index.js';

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

const base = {
  type: 'post',
  status: 'published',
  body: [],
  excerpt: null,
  authorId: null,
  parentId: null,
  publishedAt: null,
};

// Inline nodes (`content`) are part of the stored JSON but not of the store's row type.
const paragraph = (...texts: string[]) =>
  ({
    type: 'core/paragraph',
    attrs: { align: 'center' },
    content: texts.map((text) => ({ text })),
  }) as ContentBlockRow;

const query = (search: string): ContentRowQuery => ({
  search,
  searchIn: ['body'],
  direction: 'asc',
  limit: 10,
  offset: 0,
});

async function ids(h: DatabaseHandle, search: string): Promise<number[]> {
  return (await createContentStore(h).list(query(search))).map((row) => row.id);
}

async function exercisePlainText(h: DatabaseHandle): Promise<void> {
  const store = createContentStore(h);
  const a = await store.insert({
    ...base,
    title: 'Über uns',
    slug: 'a',
    excerpt: 'A short Summary',
    body: [
      paragraph('She said "Hel', 'lo" in C:\\temp'),
      { type: 'core/list', children: [paragraph('Nested ITEM')] },
    ],
  });

  // Block type names, attribute keys and values, and JSON keys never match.
  for (const word of ['paragraph', 'core', 'align', 'center', 'children', 'content', 'type']) {
    expect(await ids(h, word), word).toEqual([]);
  }
  // Quotes and backslashes match as written; marks do not split words.
  for (const found of ['"hello"', 'c:\\temp', 'nested item', 'short summary', 'über']) {
    expect(await ids(h, found), found).toEqual([a.id]);
  }
  // Text readers see although it is stored as an attribute is found.
  const shown = await store.insert({
    ...base,
    title: 'Shown',
    slug: 'shown',
    body: [
      { type: 'core/image', attrs: { src: '/x.png', alt: '', caption: 'A lighthouse' } },
      { type: 'core/quote', attrs: { citation: 'Grace Hopper' } },
      { type: 'core/button', attrs: { url: '/buy', text: 'Order today' } },
    ],
  });
  for (const found of ['lighthouse', 'grace hopper', 'order today']) {
    expect(await ids(h, found), found).toEqual([shown.id]);
  }
  expect(await ids(h, '/buy')).toEqual([]);

  // The search column never leaves the store.
  expect(a).not.toHaveProperty('searchText');
  expect(await store.findById(a.id)).not.toHaveProperty('searchText');
  expect(await store.findBySlug('post', 'a')).not.toHaveProperty('searchText');
  expect((await store.list(query('über')))[0]).not.toHaveProperty('searchText');

  // Every save keeps it current, including a patch of only one of the three fields.
  const updated = await store.update(a.id, { body: [paragraph('Fresh words')] });
  expect(updated).not.toHaveProperty('searchText');
  expect(await ids(h, 'nested')).toEqual([]);
  expect(await ids(h, 'fresh words')).toEqual([a.id]);
  expect(await ids(h, 'über')).toEqual([a.id]);
  await store.update(a.id, { title: 'Renamed' });
  expect(await ids(h, 'über')).toEqual([]);
  expect(await ids(h, 'fresh words')).toEqual([a.id]);
}

async function exerciseRanking(h: DatabaseHandle): Promise<void> {
  const store = createContentStore(h);
  const at = (day: number) => new Date(Date.UTC(2026, 0, day));
  const add = (slug: string, title: string, text: string, day: number) =>
    store.insert({ ...base, title, slug, body: [paragraph(text)], publishedAt: at(day) });
  const oldTitle = await add('t1', 'Ärger with apples', 'nothing', 1);
  const newBody = await add('b1', 'Pears', 'some ärger here', 4);
  const newTitle = await add('t2', 'More ÄRGER', 'nothing', 3);
  const oldBody = await add('b2', 'Plums', 'ärger again', 2);

  const ranked = await store.list({
    search: 'Ärger',
    searchIn: ['title', 'excerpt', 'body'],
    rankTitleFirst: true,
    orderBy: 'publishedAt',
    direction: 'desc',
    limit: 10,
    offset: 0,
  });
  expect(ranked.map((r) => r.id)).toEqual([newTitle.id, oldTitle.id, newBody.id, oldBody.id]);
}

/** Rows written before the column existed have no search text until `migrate()` runs. */
async function exerciseBackfill(h: DatabaseHandle): Promise<void> {
  const store = createContentStore(h);
  const row = await store.insert({
    ...base,
    title: 'Old Post',
    slug: 'old',
    body: [paragraph('Written Earlier')],
  });
  const table = (
    h.dialect === 'postgres' ? pgSchema.content : schema.content
  ) as typeof schema.content;
  const db = h.db as Extract<DatabaseHandle, { dialect: 'sqlite' }>['db'];
  const updatedAt = new Date('2025-01-01T00:00:00.000Z');
  await db.update(table).set({ searchText: null, updatedAt }).where(eq(table.id, row.id));
  expect(await ids(h, 'written earlier')).toEqual([]);

  await h.migrate();

  expect(await ids(h, 'written earlier')).toEqual([row.id]);
  expect((await store.findById(row.id))?.updatedAt).toEqual(updatedAt);
}

describe.each([
  ['plain text', exercisePlainText],
  ['ranking', exerciseRanking],
  ['backfill', exerciseBackfill],
])('content search: %s', (_name, exercise) => {
  it('SQLite', async () => {
    handle = createDatabase({ url: ':memory:' });
    await handle.migrate();
    await exercise(handle);
  });

  it.skipIf(!POSTGRES_URL)('PostgreSQL', async () => {
    handle = createDatabase({ url: POSTGRES_URL as string });
    if (handle.dialect === 'postgres') {
      await handle.db.execute(sql`drop schema if exists public cascade`);
      await handle.db.execute(sql`drop schema if exists drizzle cascade`);
      await handle.db.execute(sql`create schema public`);
    }
    await handle.migrate();
    await exercise(handle);
  });
});
