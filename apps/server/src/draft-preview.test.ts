import {
  createApiTokensService,
  createCapabilities,
  createContentService,
  createContentTypeRegistry,
  createMemoryPageCache,
  createNodePress,
  createOptionsService,
  createPageCache,
  createPermalinkService,
  createSessionsService,
  createUsersService,
  silentLogger,
  type ContentService,
  type NodePress,
  type PageCache,
  type PasswordHasher,
} from '@nodepress/core';
import {
  createApiTokensStore,
  createContentStore,
  createDatabase,
  createOptionsStore,
  createSessionsStore,
  createSlugRedirectsStore,
  createUsersStore,
  type DatabaseHandle,
} from '@nodepress/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const fakeHasher: PasswordHasher = {
  hash: async (password) => `fake$${password}`,
  verify: async (hash, password) => hash === `fake$${password}`,
};

const BASE = 'http://localhost';
const SECRET = 'preview-test-secret-0123456789abcdef';

let database: DatabaseHandle;
let np: NodePress;
let content: ContentService;
let cache: PageCache;
let app: Hono;
let clock = Date.now();
const tokens: Record<string, string> = {};
const ids: Record<string, number> = {};

beforeEach(async () => {
  clock = Date.now();
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  np = createNodePress({ logger: silentLogger, config: { siteName: 'Preview Site' } });
  const users = createUsersService({
    store: createUsersStore(database),
    hooks: np.hooks,
    hasher: fakeHasher,
  });
  const sessions = createSessionsService({
    store: createSessionsStore(database),
    users,
    hooks: np.hooks,
  });
  const apiTokens = createApiTokensService({
    store: createApiTokensStore(database),
    users,
    hooks: np.hooks,
  });
  for (const [name, role] of [
    ['admin', 'administrator'],
    ['author', 'author'],
    ['author2', 'author'],
    ['subscriber', 'subscriber'],
  ] as const) {
    const user = await users.create({
      email: `${name}@example.com`,
      password: 'pw-123456789',
      role,
    });
    ids[name] = user.id;
    tokens[name] = (await apiTokens.create(user.id, { name })).token;
  }
  const store = createContentStore(database);
  content = createContentService({ store, hooks: np.hooks });
  const options = createOptionsService({ store: createOptionsStore(database), hooks: np.hooks });
  const permalinks = createPermalinkService({
    store,
    redirects: createSlugRedirectsStore(database),
    options,
    hooks: np.hooks,
  });
  permalinks.attach();
  cache = createPageCache({ adapter: createMemoryPageCache(), hooks: np.hooks });
  cache.attach();
  app = createApp(np, database, {
    auth: { users, sessions, apiTokens },
    content: {
      service: content,
      types: createContentTypeRegistry({ hooks: np.hooks }),
      capabilities: createCapabilities(np.hooks),
    },
    permalinks,
    pageCache: cache,
    draftPreview: { secret: SECRET, now: () => clock },
  });
});

afterEach(async () => {
  await database.close();
});

async function makeLink(who: string | null, type: string, id: number) {
  const res = await app.request(`${BASE}/api/v1/content/${type}/${id}/preview-link`, {
    method: 'POST',
    headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
  });
  const text = await res.text();
  return {
    res,
    status: res.status,
    json: text ? (JSON.parse(text) as Record<string, string>) : {},
  };
}

const draft = (authorId: number, title = 'Secret Draft') =>
  content.create({ type: 'post', title, status: 'draft', authorId });

describe('preview link endpoint', () => {
  it('gives an editor a signed link with an expiry, and no-store', async () => {
    const post = await draft(ids.author!);
    const { status, json, res } = await makeLink('author', 'post', post.id);
    expect(status).toBe(200);
    expect(json.url).toMatch(
      new RegExp(`^/np/preview/post/${post.id}\\?token=\\d+\\.[A-Za-z0-9_-]{43}$`),
    );
    expect(Date.parse(json.expiresAt!) - clock).toBeGreaterThan(23.9 * 3600 * 1000);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses anonymous callers and users who cannot edit the item', async () => {
    const post = await draft(ids.author!);
    expect((await makeLink(null, 'post', post.id)).status).toBe(401);
    expect((await makeLink('subscriber', 'post', post.id)).status).toBe(404);
    expect((await makeLink('author2', 'post', post.id)).status).toBe(404);
    expect((await makeLink('admin', 'post', post.id)).status).toBe(200);
    expect((await makeLink('admin', 'page', post.id)).status).toBe(404);
    expect((await makeLink('admin', 'post', 99999)).status).toBe(404);
  });
});

describe('preview page', () => {
  const open = (url: string, headers: Record<string, string> = {}) =>
    app.request(`${BASE}${url}`, { headers });

  it('shows an unpublished draft with the privacy headers', async () => {
    const post = await draft(ids.author!);
    expect((await open('/blog/secret-draft')).status).toBe(404);
    const { json } = await makeLink('author', 'post', post.id);
    const res = await open(json.url!);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Secret Draft');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('works for a scheduled item too', async () => {
    const post = await content.create({
      type: 'post',
      title: 'Later',
      status: 'scheduled',
      authorId: ids.author!,
      publishedAt: new Date(clock + 7 * 86_400_000),
    });
    const { json } = await makeLink('author', 'post', post.id);
    expect((await open(json.url!)).status).toBe(200);
  });

  it('gives the normal 404 for an expired link', async () => {
    const post = await draft(ids.author!);
    const { json } = await makeLink('author', 'post', post.id);
    clock += 24 * 3600 * 1000 + 5000;
    const res = await open(json.url!);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Secret Draft');
  });

  it('gives the normal 404 for a link made for another item', async () => {
    const one = await draft(ids.author!, 'One');
    const two = await draft(ids.author!, 'Two');
    const { json } = await makeLink('author', 'post', one.id);
    const token = new URL(json.url!, BASE).searchParams.get('token')!;
    const res = await open(`/np/preview/post/${two.id}?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Two');
  });

  it('gives the normal 404 for a tampered or missing token', async () => {
    const post = await draft(ids.author!);
    const { json } = await makeLink('author', 'post', post.id);
    const token = new URL(json.url!, BASE).searchParams.get('token')!;
    const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    expect((await open(`/np/preview/post/${post.id}?token=${flipped}`)).status).toBe(404);
    expect((await open(`/np/preview/post/${post.id}`)).status).toBe(404);
    expect((await open(`/np/preview/post/${post.id}?token=`)).status).toBe(404);
  });

  it('stops working once the item is saved again', async () => {
    const post = await draft(ids.author!);
    const { json } = await makeLink('author', 'post', post.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await content.update(post.id, { title: 'Changed' });
    expect((await open(json.url!)).status).toBe(404);
    const fresh = await makeLink('author', 'post', post.id);
    expect((await open(fresh.json.url!)).status).toBe(200);
  });

  it('bypasses the page cache and is never stored in it', async () => {
    const post = await draft(ids.author!);
    const { json } = await makeLink('author', 'post', post.id);
    for (let i = 0; i < 2; i += 1) {
      const res = await open(json.url!);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-nodepress-cache')).toBeNull();
    }
    // A request without the token for the same path is not served from a stored preview.
    expect((await open(`/np/preview/post/${post.id}`)).status).toBe(404);
    expect(cache.hits).toBe(0);
  });
});
