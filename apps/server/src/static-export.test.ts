import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportStatic, formatReport, htmlLinks, outputFile } from './static-export.js';

const SITE = 'https://shop.test';

let root: string;
let out: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'np-static-'));
  out = join(root, 'dist');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function files(folder = out): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .filter((name) => name !== '.nodepress-export.json')
    .sort();
}

const read = (name: string) => readFile(join(out, name), 'utf8');

type Route = string | { status?: number; type?: string; body?: string; location?: string };

/** A fake site: paths (with no query) to answers; everything else is a 404 page. */
function site(routes: Record<string, Route>, seen: string[] = []) {
  return (request: Request): Response => {
    const url = new URL(request.url);
    seen.push(url.pathname + url.search);
    const route = routes[url.pathname];
    if (route === undefined) {
      return new Response('<h1>Not found</h1>', {
        status: 404,
        headers: { 'content-type': 'text/html' },
      });
    }
    const answer = typeof route === 'string' ? { body: route } : route;
    return new Response(answer.body ?? '', {
      status: answer.status ?? 200,
      headers: {
        'content-type': answer.type ?? 'text/html; charset=utf-8',
        ...(answer.location ? { location: answer.location } : {}),
      },
    });
  };
}

const run = (routes: Record<string, Route>, paths = ['/'], seen: string[] = []) =>
  exportStatic({ fetch: site(routes, seen), siteUrl: SITE, outDir: out, paths });

describe('outputFile', () => {
  it('turns pages into folders with an index.html and keeps files as they are', () => {
    expect(outputFile('/', true)).toBe('index.html');
    expect(outputFile('/about', true)).toBe('about/index.html');
    expect(outputFile('/blog/a%20b', true)).toBe('blog/a b/index.html');
    expect(outputFile('/old.html', true)).toBe('old.html');
    expect(outputFile('/feed.xml', false)).toBe('feed.xml');
  });

  it('refuses paths that would leave the output folder', () => {
    for (const path of ['/a/%2e%2e/b', '/%2E%2E', '/a%2f..%2fb', '/a%5c..', '/a%00', '/%zz']) {
      expect(outputFile(path, true)).toBeUndefined();
    }
    expect(outputFile('/.nodepress-export.json', false)).toBeUndefined();
  });
});

describe('htmlLinks', () => {
  it('reads links, sources, srcsets and social images, not scripts or comments', () => {
    const links = htmlLinks(
      `<a href="/a?x=1&amp;y=2">A</a><img src='/i.png' srcset="/s.png 1x, /m.png 2x">` +
        `<meta property="og:image" content="/og.png"><meta name="description" content="/no">` +
        `<!-- <a href="/comment">x</a> --><script src="/app.js">"<a href='/in-script'>"</script>` +
        `<style>body{background:url('/bg.png')}</style><p>&lt;a href="/text"&gt;</p>`,
    ).map((link) => link.url);
    expect(links.sort()).toEqual(
      ['/a?x=1&y=2', '/app.js', '/bg.png', '/i.png', '/m.png', '/og.png', '/s.png'].sort(),
    );
  });
});

describe('exportStatic', () => {
  it('follows internal links and writes pages, assets and a 404 page', async () => {
    const report = await run({
      '/': `<a href="/about/">About</a><a href="https://shop.test/abs">x</a><a href="https://other.test/no">y</a><link rel="stylesheet" href="/t/style.css?v=1">`,
      '/about': '<a href="/">home</a><a href="#top">top</a><a href="mailto:a@b.co">m</a>',
      '/abs': 'absolute',
      '/t/style.css': { type: 'text/css', body: 'a{background:url(img/bg.png)}' },
      '/t/img/bg.png': { type: 'image/png', body: 'png' },
    });
    expect(await files()).toEqual([
      '404.html',
      'about/index.html',
      'abs/index.html',
      'index.html',
      't/img/bg.png',
      't/style.css',
    ]);
    expect(await read('404.html')).toContain('Not found');
    expect(report).toMatchObject({ pages: 3, files: 6, broken: [], failed: [] });
  });

  it('lists broken links with the pages that have them, and failures', async () => {
    const report = await run({
      '/': '<a href="/gone">g</a><a href="/boom">b</a><a href="/two">2</a>',
      '/two': '<a href="/gone">g</a>',
      '/boom': { status: 500 },
    });
    expect(report.broken).toEqual([{ path: '/gone', linkedFrom: ['/', '/two'] }]);
    expect(report.failed).toEqual([{ path: '/boom', reason: 'status 500' }]);
  });

  it('never requests or writes the admin, the API, search or previews, and reports dynamic parts', async () => {
    const seen: string[] = [];
    const report = await run(
      {
        '/': `<a href="/admin">a</a><a href="/api/health">h</a><form action="/search"></form>
          <a href="/np/preview/post/1?token=x">p</a><script src="/api/v1/plugins/analytics/script.js"></script>
          <a href="/list?page=2">q</a><a href="/contact">c</a>`,
        '/contact': '<form data-np-contact-form action="/api/v1/contact"></form>',
        '/admin': 'secret',
      },
      ['/', '/admin', '/api/health'],
      seen,
    );
    expect(seen.filter((path) => /^\/(admin|api|search|np\/preview|list)/.test(path))).toEqual([]);
    expect(await files()).toEqual(['404.html', 'contact/index.html', 'index.html']);
    expect(report.dynamic).toEqual([
      { feature: 'contact form', pages: ['/contact'] },
      { feature: 'links with a query string', pages: ['/'] },
      { feature: 'scripts and images from the API (for example analytics)', pages: ['/'] },
      { feature: 'search', pages: ['/'] },
    ]);
    expect(report.broken).toEqual([]);
  });

  it('turns a redirect into a page that forwards the visitor', async () => {
    const report = await run({
      '/': '<a href="/old">old</a>',
      '/old': { status: 301, location: '/new?a="><b>' },
      '/new': 'new page',
    });
    const html = await read('old/index.html');
    expect(html).toContain('http-equiv="refresh"');
    expect(html).not.toContain('<b>');
    expect(await read('new/index.html')).toBe('new page');
    expect(report.redirects).toEqual([{ from: '/old', to: '/new?a=%22%3E%3Cb%3E' }]);
  });

  it('asks for further archive pages until one is missing', async () => {
    const report = await exportStatic({
      fetch: site({ '/category/news': '1', '/category/news/page/2': '2' }),
      siteUrl: SITE,
      outDir: out,
      paths: [],
      pagedPaths: ['/category/news'],
    });
    expect(await files()).toContain('category/news/page/2/index.html');
    expect(report.broken).toEqual([]);
  });

  it('removes what an earlier export wrote and no longer has, keeping other files', async () => {
    await run({ '/': '<a href="/a">a</a>', '/a': 'a' });
    await writeFile(join(out, 'CNAME'), 'shop.test');
    const report = await run({ '/': 'now without it' });
    expect(await files()).toEqual(['404.html', 'CNAME', 'index.html']);
    expect(report.removed).toBe(1);
  });

  it('never deletes outside the folder, whatever the manifest says', async () => {
    await run({ '/': 'x' });
    await writeFile(join(root, 'keep.txt'), 'keep');
    await writeFile(join(out, '.nodepress-export.json'), JSON.stringify(['../keep.txt']));
    await run({ '/': 'y' });
    expect(await readFile(join(root, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('refuses a folder with other files in it and a bad site address', async () => {
    await mkdir(out);
    await writeFile(join(out, 'precious.txt'), 'x');
    await expect(run({ '/': 'x' })).rejects.toThrow(/not empty/);
    expect(await files()).toEqual(['precious.txt']);
    await expect(
      exportStatic({ fetch: site({}), siteUrl: 'ftp://x', outDir: out, paths: [] }),
    ).rejects.toThrow(/SITE_URL/);
  });

  it('stops at the request limit and says so', async () => {
    const report = await exportStatic({
      fetch: (request) => {
        const n = Number(new URL(request.url).pathname.slice(1)) || 0;
        return new Response(`<a href="/${n + 1}">next</a>`, {
          headers: { 'content-type': 'text/html' },
        });
      },
      siteUrl: SITE,
      outDir: out,
      paths: ['/'],
      maxRequests: 5,
    });
    expect(report.failed[0]?.reason).toMatch(/limit of 5/);
  });

  it('prints a readable report', async () => {
    const report = await run({ '/': '<a href="/gone">g</a><form action="/search"></form>' });
    const text = formatReport(report, out).join('\n');
    expect(text).toContain('Wrote 2 files (1 pages)');
    expect(text).toContain('/gone (linked from /)');
    expect(text).toContain('search: /');
  });
});
