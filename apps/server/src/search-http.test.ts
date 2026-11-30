import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RateLimiter,
  createContentService,
  createMemoryPageCache,
  createNodePress,
  createOptionsService,
  createPageCache,
  createPermalinkService,
  createThemeService,
  discoverThemes,
  silentLogger,
  type ContentService,
  type NodePress,
  type ThemeService,
} from '@nodepress/core';
import {
  createContentStore,
  createDatabase,
  createOptionsStore,
  createSlugRedirectsStore,
  type DatabaseHandle,
} from '@nodepress/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions } from './app.js';

const BASE = 'http://shop.test';

let root: string;
let database: DatabaseHandle;
let content: ContentService;
let themes: ThemeService;
let np: NodePress;
let build: (extra?: Partial<AppOptions>) => Hono;

const text = (value: string) => [{ type: 'core/paragraph', text: value }];
const day = (n: number) => new Date(Date.UTC(2026, 0, n));

async function publish(title: string, extra: Record<string, unknown> = {}) {
  return content.create({
    type: 'post',
    title,
    status: 'published',
    publishedAt: day(1),
    ...extra,
  });
}

interface Seen {
  status: number;
  headers: Headers;
  search: {
    query: string;
    total: number;
    page: number;
    pages: number;
    prevUrl?: string;
    nextUrl?: string;
    results: Array<{ content: { title: string }; url: string; snippet: string }>;
  };
  meta: { robots?: string; canonical?: string; og: { url?: string } };
}

/** The demo theme's `search` template prints its `search` and `meta` props as JSON. */
async function seen(app: Hono, path: string): Promise<Seen> {
  const res = await app.request(`${BASE}${path}`);
  const json = /<pre>(.*)<\/pre>/s.exec(await res.text())?.[1];
  const parsed = json ? JSON.parse(json) : {};
  return { status: res.status, headers: res.headers, ...parsed };
}

const titles = (s: Seen) => s.search.results.map((r) => r.content.title);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'np-search-'));
  await mkdir(join(root, 'demo', 'templates'), { recursive: true });
  await writeFile(
    join(root, 'demo', 'theme.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0' }),
  );
  await writeFile(
    join(root, 'demo', 'templates', 'index.mjs'),
    `export default (p) => p.search
      ? '<pre>' + JSON.stringify({ search: p.search, meta: p.meta }) + '</pre>'
      : '<p>index</p>';`,
  );
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  np = createNodePress({ logger: silentLogger, config: { siteName: 'Shop' } });
  const store = createContentStore(database);
  content = createContentService({ store, hooks: np.hooks });
  const permalinks = createPermalinkService({
    store,
    redirects: createSlugRedirectsStore(database),
    options: createOptionsService({ store: createOptionsStore(database), hooks: np.hooks }),
    hooks: np.hooks,
  });
  permalinks.attach();
  themes = createThemeService({ hooks: np.hooks, logger: silentLogger });
  themes.register((await discoverThemes(root)).themes);
  themes.activate('demo');
  build = (extra = {}) =>
    createApp(np, database, {
      permalinks,
      search: { content },
      themes: { service: themes, tagline: () => 'Good things' },
      ...extra,
    });
});

afterEach(async () => {
  await database.close();
  await rm(root, { recursive: true, force: true });
});

describe('front-end search', () => {
  it('matches the title, excerpt and body text, case-insensitively', async () => {
    await publish('Gardening notes');
    await publish('Other', { excerpt: 'All about GARDENING tools' });
    await publish('Third', { body: text('We love Gardening in spring') });
    await publish('Unrelated', { body: text('Cooking') });
    await content.create({
      type: 'page',
      title: 'About gardening',
      status: 'published',
      publishedAt: day(2),
    });
    const result = await seen(build(), '/search?q=gARDENing');
    expect(result.status).toBe(200);
    expect(result.search.query).toBe('gARDENing');
    expect(result.search.total).toBe(4);
    expect(titles(result)[0]).toBe('About gardening');
    expect(titles(result).sort()).toEqual(
      ['About gardening', 'Gardening notes', 'Other', 'Third'].sort(),
    );
    const hit = result.search.results.find((r) => r.content.title === 'Third');
    expect(hit?.snippet).toContain('Gardening in spring');
    expect(hit?.url).toBe('/blog/third');
    expect(result.search.results[0]?.url).toBe('/about-gardening');
  });

  it('treats % and _ literally', async () => {
    await publish('Fifty percent', { body: text('Save 50% today') });
    await publish('Under_score', { body: text('a snake_case name') });
    await publish('Plain', { body: text('nothing special 5000 snakeXcase') });
    const app = build();
    expect(titles(await seen(app, '/search?q=50%25'))).toEqual(['Fifty percent']);
    expect(titles(await seen(app, '/search?q=%25'))).toEqual(['Fifty percent']);
    expect(titles(await seen(app, '/search?q=snake_case'))).toEqual(['Under_score']);
    expect(titles(await seen(app, '/search?q=_'))).toEqual(['Under_score']);
    expect(titles(await seen(app, '/search?q=%5C'))).toEqual([]);
    expect((await seen(app, "/search?q=' OR 1=1 --")).search.total).toBe(0);
  });

  it('never finds drafts, scheduled, private or trashed items', async () => {
    await publish('Visible zebra');
    await content.create({ type: 'post', title: 'Draft zebra', status: 'draft' });
    await content.create({
      type: 'post',
      title: 'Soon zebra',
      status: 'scheduled',
      publishedAt: new Date(Date.now() + 86_400_000),
    });
    await content.create({ type: 'post', title: 'Private zebra', status: 'private' });
    const gone = await publish('Trashed zebra');
    await content.update(gone.id, { status: 'trash' });
    const result = await seen(build(), '/search?q=zebra');
    expect(titles(result)).toEqual(['Visible zebra']);
    expect(result.search.total).toBe(1);
  });

  it('only searches posts and pages unless told otherwise', async () => {
    await publish('Mug apple');
    await content.create({
      type: 'product',
      title: 'Apple product',
      status: 'published',
      publishedAt: day(1),
    });
    expect(titles(await seen(build(), '/search?q=apple'))).toEqual(['Mug apple']);
    const wide = build({ search: { content, types: ['post', 'product'] } });
    expect((await seen(wide, '/search?q=apple')).search.total).toBe(2);
  });

  it('pages the results, newest first, with previous and next links', async () => {
    for (let n = 1; n <= 5; n++) await publish(`Item ${n} fruit`, { publishedAt: day(n) });
    const app = build({ search: { content, perPage: 2 } });
    const one = await seen(app, '/search?q=fruit');
    expect(titles(one)).toEqual(['Item 5 fruit', 'Item 4 fruit']);
    expect(one.search).toMatchObject({
      total: 5,
      page: 1,
      pages: 3,
      nextUrl: '/search?q=fruit&page=2',
    });
    expect(one.search.prevUrl).toBeUndefined();
    const two = await seen(app, '/search?q=fruit&page=2');
    expect(titles(two)).toEqual(['Item 3 fruit', 'Item 2 fruit']);
    expect(two.search.prevUrl).toBe('/search?q=fruit');
    expect(two.search.nextUrl).toBe('/search?q=fruit&page=3');
    const three = await seen(app, '/search?q=fruit&page=3');
    expect(titles(three)).toEqual(['Item 1 fruit']);
    expect(three.search.nextUrl).toBeUndefined();
    // Past the end, junk and huge numbers do not fail.
    expect((await seen(app, '/search?q=fruit&page=99')).search.results).toEqual([]);
    expect((await seen(app, '/search?q=fruit&page=abc')).search.page).toBe(1);
    expect((await seen(app, '/search?q=fruit&page=-4')).search.page).toBe(1);
    expect((await seen(app, '/search?q=fruit&page=99999999999')).status).toBe(200);
  });

  it('shows the form page for an empty query and finds nothing', async () => {
    await publish('Anything');
    const result = await seen(build(), '/search');
    expect(result.status).toBe(200);
    expect(result.search).toMatchObject({ query: '', total: 0, pages: 0, results: [] });
    expect((await seen(build(), '/search?q=%20%20')).search.query).toBe('');
  });

  it('caps the query length and cleans whitespace', async () => {
    const result = await seen(build(), `/search?q=${'a'.repeat(500)}`);
    expect(result.search.query).toHaveLength(100);
    expect((await seen(build(), '/search?q=%20big%0A%09%20%20cat%20')).search.query).toBe(
      'big cat',
    );
  });

  it('is marked noindex in the meta tags and headers, without a canonical address', async () => {
    const result = await seen(build(), '/search?q=none');
    expect(result.meta.robots).toBe('noindex, follow');
    expect(result.meta.canonical).toBeUndefined();
    expect(result.meta.og.url).toBeUndefined();
    expect(result.headers.get('x-robots-tag')).toContain('noindex');
    expect(result.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps noindex even when a plugin tries to remove it', async () => {
    np.hooks.addFilter('meta:tags', (meta) => ({ ...meta, robots: 'index, follow' }));
    expect((await seen(build(), '/search?q=none')).meta.robots).toBe('noindex, follow');
  });

  it('is never stored in the page cache', async () => {
    await publish('Cached cat');
    const cache = createPageCache({ adapter: createMemoryPageCache(), hooks: np.hooks });
    cache.attach();
    const app = build({ pageCache: cache });
    for (const path of ['/search', '/search?q=cat']) {
      for (let i = 0; i < 2; i++) {
        const res = await app.request(`${BASE}${path}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('x-nodepress-cache')).toBeNull();
      }
    }
  });

  it('lets a plugin change the query with the search:query filter', async () => {
    await publish('About dogs');
    await publish('About cats');
    np.hooks.addFilter('search:query', (query) => ({
      ...query,
      q: query.q === 'puppy' ? 'dogs' : query.q,
    }));
    const result = await seen(build(), '/search?q=puppy');
    expect(titles(result)).toEqual(['About dogs']);
    expect(result.search.query).toBe('dogs');
  });

  it('ignores an invalid result of the search:query filter', async () => {
    await publish('About dogs');
    np.hooks.addFilter('search:query', () => ({ nonsense: true }) as never);
    np.hooks.addFilter('search:query', () => {
      throw new Error('plugin bug');
    });
    expect(titles(await seen(build(), '/search?q=dogs'))).toEqual(['About dogs']);
  });

  it('lets a plugin change the results, but drafts never get through', async () => {
    await publish('One dogs');
    await publish('Two dogs', { publishedAt: day(2) });
    const draft = await content.create({ type: 'post', title: 'Secret', status: 'draft' });
    np.hooks.addFilter('search:results', (outcome) => ({
      total: outcome.total + 1,
      items: [...outcome.items].reverse().concat(draft),
    }));
    const result = await seen(build(), '/search?q=dogs');
    expect(titles(result)).toEqual(['One dogs', 'Two dogs']);
  });

  it('limits searches per client and answers 429 with Retry-After', async () => {
    await publish('Rate cat');
    const limiter = new RateLimiter({ max: 3, windowMs: 60_000 });
    const app = build({ search: { content, limiter } });
    for (let i = 0; i < 3; i++) {
      expect((await app.request(`${BASE}/search?q=cat`)).status).toBe(200);
    }
    const blocked = await app.request(`${BASE}/search?q=cat`);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await blocked.text()).toContain('Too many searches');
    // The empty search page is not a search and still opens.
    expect((await app.request(`${BASE}/search`)).status).toBe(200);
  });

  it('counts clients separately when the proxy header is trusted', async () => {
    await publish('Rate cat');
    const limiter = new RateLimiter({ max: 1, windowMs: 60_000 });
    const app = build({ search: { content, limiter, trustProxy: true } });
    const from = (ip: string) =>
      app.request(`${BASE}/search?q=cat`, { headers: { 'x-forwarded-for': ip } });
    expect((await from('1.1.1.1')).status).toBe(200);
    expect((await from('1.1.1.1')).status).toBe(429);
    expect((await from('2.2.2.2')).status).toBe(200);
  });

  it('draws a built-in page without a theme, escaping the query and titles', async () => {
    await publish('<b>Bold</b> move');
    const app = createApp(np, database, { search: { content } });
    const res = await app.request(`${BASE}/search?q=%3Cb%3E`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('<form role="search" action="/search" method="get">');
    expect(html).toContain('&lt;b&gt;Bold&lt;/b&gt; move');
    expect(html).toContain('value="&lt;b&gt;"');
    expect(html).toContain('name="robots" content="noindex, follow"');
    expect(html).not.toContain('<b>Bold');
  });
});
