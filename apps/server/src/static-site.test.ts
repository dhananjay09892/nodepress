import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createContentService,
  createContentTypeRegistry,
  createNodePress,
  createOptionsService,
  createPermalinkService,
  createTaxonomyService,
  createThemeService,
  discoverThemes,
  silentLogger,
} from '@nodepress/core';
import {
  createContentStore,
  createDatabase,
  createOptionsStore,
  createSlugRedirectsStore,
  createTaxonomyStore,
  type DatabaseHandle,
} from '@nodepress/db';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createArchives } from './archives.js';
import { exportStatic } from './static-export.js';
import { collectStaticPaths } from './static-paths.js';

const SITE = 'https://shop.test';
let root: string;
let database: DatabaseHandle;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'np-static-site-'));
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
});

afterEach(async () => {
  await database.close();
  await rm(root, { recursive: true, force: true });
});

it('exports a fixture site: published pages, archives, pagination, feeds and assets', async () => {
  const theme = join(root, 'themes', 'demo');
  await mkdir(join(theme, 'templates'), { recursive: true });
  await mkdir(join(theme, 'assets'), { recursive: true });
  await writeFile(join(theme, 'theme.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
  await writeFile(join(theme, 'assets', 'style.css'), 'body{margin:0}');
  await writeFile(
    join(theme, 'templates', 'index.mjs'),
    `export default (p) => '<link rel="stylesheet" href="' + p.theme.assetsUrl + '/style.css">'
      + (p.posts ?? []).map((x) => '<a href="' + x.url + '">' + x.content.title + '</a>').join('');`,
  );

  const np = createNodePress({ logger: silentLogger, config: { siteName: 'Static Site' } });
  const store = createContentStore(database);
  const content = createContentService({ store, hooks: np.hooks });
  const options = createOptionsService({ store: createOptionsStore(database), hooks: np.hooks });
  const permalinks = createPermalinkService({
    store,
    redirects: createSlugRedirectsStore(database),
    options,
    hooks: np.hooks,
  });
  const taxonomies = createTaxonomyService({
    store: createTaxonomyStore(database),
    hooks: np.hooks,
  });
  await taxonomies.refresh();
  const types = createContentTypeRegistry({ hooks: np.hooks });
  await types.refresh();
  const news = await taxonomies.createTerm({ taxonomy: 'category', name: 'News' });
  for (const title of ['One', 'Two', 'Three']) {
    const post = await content.create({ type: 'post', title, status: 'published' });
    await taxonomies.setContentTerms(post.id, 'category', [news.id]);
  }
  await content.create({ type: 'page', title: 'About', status: 'published' });
  await content.create({ type: 'post', title: 'Secret draft', status: 'draft' });
  const themes = createThemeService({ hooks: np.hooks, logger: silentLogger });
  themes.register((await discoverThemes(join(root, 'themes'))).themes);
  themes.activate('demo');
  const archiveOptions = { content, taxonomies, perPage: () => 2 };
  const app = createApp(np, database, {
    permalinks,
    feeds: { content, siteName: () => 'Static Site', siteUrl: SITE },
    archives: archiveOptions,
    themes: { service: themes, siteUrl: SITE },
  });

  const seeds = await collectStaticPaths({
    content,
    types: types.list().map((type) => type.name),
    permalinks,
    archives: createArchives({ ...archiveOptions, permalinks }),
  });
  const out = join(root, 'dist');
  const report = await exportStatic({
    fetch: (request) => app.fetch(request),
    siteUrl: SITE,
    outDir: out,
    ...seeds,
  });

  for (const file of [
    'index.html',
    'about/index.html',
    'blog/one/index.html',
    'category/news/index.html',
    'category/news/page/2/index.html',
    'sitemap.xml',
    'feed.xml',
    'themes/demo/assets/style.css',
    '404.html',
  ]) {
    expect((await stat(join(out, file))).isFile(), file).toBe(true);
  }
  await expect(stat(join(out, 'blog/secret-draft/index.html'))).rejects.toThrow();
  await expect(stat(join(out, 'admin'))).rejects.toThrow();
  expect(await readFile(join(out, 'sitemap.xml'), 'utf8')).toContain(`${SITE}/about`);
  expect(report.broken).toEqual([]);
  expect(report.failed).toEqual([]);
});
