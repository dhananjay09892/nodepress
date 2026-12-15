import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createContentService,
  createNodePress,
  createOptionsService,
  createPermalinkService,
  createTaxonomyService,
  createThemeService,
  createUsersService,
  discoverThemes,
  silentLogger,
  type ContentService,
  type OptionsService,
  type PasswordHasher,
  type TaxonomyService,
  type ThemeService,
  type User,
  type UsersService,
} from '@nodepress/core';
import {
  createContentStore,
  createDatabase,
  createOptionsStore,
  createSlugRedirectsStore,
  createTaxonomyStore,
  createUsersStore,
  type DatabaseHandle,
} from '@nodepress/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const BASE = 'http://localhost';
const hasher: PasswordHasher = {
  hash: async (password) => `fake$${password}`,
  verify: async (hash, password) => hash === `fake$${password}`,
};

let root: string;
let database: DatabaseHandle;
let content: ContentService;
let taxonomies: TaxonomyService;
let users: UsersService;
let options: OptionsService;
let themes: ThemeService;
let ada: User;
let app: Hono;

async function template(name: string, source: string): Promise<void> {
  await writeFile(join(root, 'demo', 'templates', `${name}.mjs`), source);
}

async function activate(): Promise<void> {
  themes.register((await discoverThemes(root)).themes);
  themes.activate('demo');
}

async function post(title: string, termIds: number[] = [], authorId = ada.id, day = 1) {
  const item = await content.create({
    type: 'post',
    title,
    status: 'published',
    authorId,
    publishedAt: new Date(Date.UTC(2026, 0, day)),
  });
  if (termIds.length > 0) {
    // All the test terms are categories.
    await taxonomies.setContentTerms(item.id, 'category', termIds);
  }
  return item;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'np-archives-'));
  await mkdir(join(root, 'demo', 'templates'), { recursive: true });
  await writeFile(
    join(root, 'demo', 'theme.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0' }),
  );
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  const np = createNodePress({ logger: silentLogger, config: { siteName: 'Archive Site' } });
  const store = createContentStore(database);
  content = createContentService({ store, hooks: np.hooks });
  options = createOptionsService({ store: createOptionsStore(database), hooks: np.hooks });
  const permalinks = createPermalinkService({
    store,
    redirects: createSlugRedirectsStore(database),
    options,
    hooks: np.hooks,
  });
  permalinks.attach();
  taxonomies = createTaxonomyService({
    store: createTaxonomyStore(database),
    hooks: np.hooks,
  });
  taxonomies.register({ name: 'genre', label: 'Genres' });
  await taxonomies.refresh();
  users = createUsersService({ store: createUsersStore(database), hooks: np.hooks, hasher });
  ada = await users.create({
    email: 'ada@private.example',
    password: 'correct horse battery staple',
    displayName: 'Ada Lovelace',
    role: 'author',
  });
  themes = createThemeService({ hooks: np.hooks, logger: silentLogger });
  app = createApp(np, database, {
    permalinks,
    feeds: { content, siteName: () => 'Archive Site' },
    archives: {
      content,
      taxonomies,
      users,
      perPage: () => 2,
      authorArchives: async () => (await options.get('author_archives', true)) !== false,
    },
    themes: { service: themes, siteUrl: 'https://example.com' },
  });
});

afterEach(async () => {
  await database.close();
  await rm(root, { recursive: true, force: true });
});

describe('term archives over HTTP', () => {
  it('draws published posts of a category, newest first, paged, with canonical and meta', async () => {
    await template(
      'taxonomy',
      `export default (p) => '<h1>' + p.archive.title + '</h1>' +
        p.archive.posts.map((x) => '<a href="' + x.url + '">' + x.content.title + '</a>').join('') +
        '<i>' + p.archive.page + '/' + p.archive.pages + '</i>' +
        '<u>' + (p.archive.nextUrl ?? '') + '</u>' +
        '<link rel="canonical" href="' + p.meta.canonical + '"><b>' + p.meta.og.title + '</b>';`,
    );
    await activate();
    const news = await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
    await post('One', [news.id], ada.id, 1);
    await post('Two', [news.id], ada.id, 2);
    await post('Three', [news.id], ada.id, 3);
    await content.create({ type: 'post', title: 'Hidden draft', status: 'draft' });

    const first = await app.request(`${BASE}/category/news`);
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain('<h1>News</h1>');
    expect(html.indexOf('Three')).toBeLessThan(html.indexOf('Two'));
    expect(html).not.toContain('One</a>');
    expect(html).not.toContain('Hidden draft');
    expect(html).toContain('<i>1/2</i>');
    expect(html).toContain('<u>/category/news/page/2</u>');
    expect(html).toContain('href="https://example.com/category/news"');
    expect(html).toContain('<b>News</b>');

    const second = await (await app.request(`${BASE}/category/news/page/2`)).text();
    expect(second).toContain('One</a>');
    expect(second).toContain('href="https://example.com/category/news/page/2"');
    expect(second).toContain('<b>News (page 2)</b>');
    expect((await app.request(`${BASE}/category/news/page/3`)).status).toBe(404);
  });

  it('answers 404 for an unknown category or tag', async () => {
    await template('index', `export default (p) => 'status ' + p.status;`);
    await activate();
    for (const path of ['/category/nope', '/tag/nope', '/category/nope/page/2']) {
      const res = await app.request(`${BASE}${path}`);
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain('status 404');
    }
  });

  it('serves custom taxonomies at /<taxonomy>/:slug and falls through for unknown terms', async () => {
    await template(
      'taxonomy',
      `export default (p) => 'tax ' + p.archive.taxonomy + ' ' + p.archive.title;`,
    );
    await activate();
    const jazz = await taxonomies.createTerm({ taxonomy: 'genre', name: 'Jazz' });
    const item = await post('Blue');
    await taxonomies.setContentTerms(item.id, 'genre', [jazz.id]);
    expect(await (await app.request(`${BASE}/genre/jazz`)).text()).toContain('tax genre Jazz');
    expect((await app.request(`${BASE}/genre/unknown`)).status).toBe(404);
  });

  it('walks taxonomy-{name}-{slug} → taxonomy-{name} → taxonomy → archive → index', async () => {
    await template('index', `export default () => 'INDEX';`);
    await activate();
    await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
    const get = async () =>
      (await (await app.request(`${BASE}/category/news`)).text()).slice(0, 40);
    expect(await get()).toContain('INDEX');

    await template('archive', `export default () => 'ARCHIVE';`);
    themes.register((await discoverThemes(root)).themes);
    expect(await get()).toContain('ARCHIVE');

    await template('taxonomy', `export default () => 'TAXONOMY';`);
    themes.register((await discoverThemes(root)).themes);
    expect(await get()).toContain('TAXONOMY');

    await template('taxonomy-category', `export default () => 'TAXONOMY-CATEGORY';`);
    themes.register((await discoverThemes(root)).themes);
    expect(await get()).toContain('TAXONOMY-CATEGORY');

    await template('taxonomy-category-news', `export default () => 'TAXONOMY-CATEGORY-NEWS';`);
    themes.register((await discoverThemes(root)).themes);
    expect(await get()).toContain('TAXONOMY-CATEGORY-NEWS');
    // Another term of the same taxonomy still uses the less specific template.
    await taxonomies.createTerm({ taxonomy: 'category', name: 'Other' });
    const other = (await (await app.request(`${BASE}/category/other`)).text()).slice(0, 40);
    expect(other).toContain('TAXONOMY-CATEGORY');
    expect(other).not.toContain('NEWS');
  });

  it('uses a built-in page without a theme, and when the template throws', async () => {
    await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
    const plain = await app.request(`${BASE}/category/news`);
    expect(plain.status).toBe(200);
    expect(await plain.text()).toContain('<h1>News</h1>');
    await template('taxonomy', `export default () => { throw new Error('boom'); };`);
    await activate();
    expect(await (await app.request(`${BASE}/category/news`)).text()).toContain('<h1>News</h1>');
  });
});

describe('author archives over HTTP', () => {
  it('lists the author’s published posts and exposes no email', async () => {
    await template(
      'author',
      `export default (p) => '<h1>' + p.archive.title + '</h1>' + JSON.stringify(p.archive) +
        p.archive.posts.map((x) => x.content.title).join(',');`,
    );
    await activate();
    await post('By Ada', [], ada.id, 1);
    const other = await users.create({
      email: 'bob@private.example',
      password: 'correct horse battery staple',
      displayName: 'Bob',
      role: 'author',
    });
    await post('By Bob', [], other.id, 2);
    for (const path of ['/author/ada-lovelace', `/author/${ada.id}`]) {
      const res = await app.request(`${BASE}${path}`);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html).toContain('<h1>Ada Lovelace</h1>');
      expect(html).toContain('By Ada');
      expect(html).not.toContain('By Bob');
      expect(html).not.toContain('@');
      expect(html).not.toContain('private.example');
    }
    expect((await app.request(`${BASE}/author/nobody`)).status).toBe(404);
  });

  it('can be turned off with the author_archives setting', async () => {
    await post('By Ada');
    expect((await app.request(`${BASE}/author/ada-lovelace`)).status).toBe(200);
    await options.set('author_archives', false);
    expect((await app.request(`${BASE}/author/ada-lovelace`)).status).toBe(404);
    expect(await (await app.request(`${BASE}/sitemap.xml`)).text()).not.toContain('/author/');
  });
});

describe('sitemap and bylines', () => {
  it('lists terms and authors that have content, and no empty ones', async () => {
    const news = await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
    await taxonomies.createTerm({ taxonomy: 'category', name: 'Unused' });
    await post('One', [news.id]);
    const xml = await (await app.request(`${BASE}/sitemap.xml`)).text();
    expect(xml).toContain('<loc>http://localhost/category/news</loc>');
    expect(xml).toContain('<loc>http://localhost/author/ada-lovelace</loc>');
    expect(xml).not.toContain('/category/unused');
    expect(xml).not.toContain('private.example');
  });

  it('gives single pages their term links and byline', async () => {
    await template(
      'single',
      `export default (p) => '<a class="t" href="' + p.terms[0].url + '">' + p.terms[0].name + '</a>' +
        '<a class="a" href="' + p.author.url + '">' + p.author.name + '</a>';`,
    );
    await activate();
    const news = await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
    const item = await post('One', [news.id]);
    const html = await (await app.request(`${BASE}/blog/${item.slug}`)).text();
    expect(html).toContain('<a class="t" href="/category/news">News</a>');
    expect(html).toContain('<a class="a" href="/author/ada-lovelace">Ada Lovelace</a>');
  });
});
