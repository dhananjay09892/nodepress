import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { cleanSiteUrl } from './feeds.js';

/** Lists the files an export wrote, so that the next one can remove those that are gone. */
export const MANIFEST = '.nodepress-export.json';
/** A safety net against a site that links to ever new addresses. */
export const MAX_REQUESTS = 20_000;

/** Parts of the site that need the server: never requested, never written. */
const EXCLUDED = ['/api', '/admin', '/search', '/np/preview', '/install'];

export interface StaticExportOptions {
  /** Answers a request for a page, for example `app.fetch`. Nothing goes over the network. */
  fetch: (request: Request) => Response | Promise<Response>;
  /** The public address of the finished site; only its origin is used. */
  siteUrl: string;
  outDir: string;
  /** Paths to start from. Internal links on the pages found are followed. */
  paths: string[];
  /** Listings that continue at `<path>/page/2`, `/page/3`, … until one is missing. */
  pagedPaths?: string[];
  maxRequests?: number;
}

export interface StaticExportReport {
  /** HTML pages written. */
  pages: number;
  /** All files written. */
  files: number;
  /** Files of an earlier export that are no longer part of the site and were deleted. */
  removed: number;
  redirects: Array<{ from: string; to: string }>;
  broken: Array<{ path: string; linkedFrom: string[] }>;
  failed: Array<{ path: string; reason: string }>;
  /** Features that need a server, with the pages that use them. */
  dynamic: Array<{ feature: string; pages: string[] }>;
}

export interface Link {
  url: string;
  tag: string;
  attributes: Record<string, string>;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (all, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** The addresses a stylesheet loads (`url(...)` and `@import`). */
export function cssLinks(css: string): string[] {
  const found: string[] = [];
  const pattern = /url\(\s*["']?([^"')]+?)["']?\s*\)|@import\s+["']([^"']+)["']/gi;
  for (const match of css.matchAll(pattern)) found.push((match[1] ?? match[2])!.trim());
  return found;
}

/** Every address an HTML page links to or loads, and the forms it has. */
export function htmlLinks(html: string): Link[] {
  const links: Link[] = [];
  const styles: string[] = [];
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script\s*>/gi, '$1')
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_all, css: string) => {
      styles.push(css);
      return '';
    });
  for (const [whole, name] of markup.matchAll(/<([a-zA-Z][\w-]*)(?:"[^"]*"|'[^']*'|[^'">])*>/g)) {
    const tag = name!.toLowerCase();
    const attributes: Record<string, string> = {};
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const match of whole.slice(tag.length + 1).matchAll(pattern)) {
      attributes[match[1]!.toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
    }
    const add = (url: string | undefined) => {
      if (url?.trim()) links.push({ url: url.trim(), tag, attributes });
    };
    if (tag === 'form') {
      links.push({ url: attributes['action'] ?? '', tag, attributes });
      continue;
    }
    add(attributes['href']);
    add(attributes['src']);
    add(attributes['poster']);
    if (tag === 'object') add(attributes['data']);
    for (const part of attributes['srcset']?.split(',') ?? []) add(part.trim().split(/\s+/)[0]);
    const social = attributes['property'] ?? attributes['name'];
    if (tag === 'meta' && (social === 'og:image' || social === 'twitter:image')) {
      add(attributes['content']);
    }
    for (const url of cssLinks(attributes['style'] ?? '')) add(url);
  }
  for (const css of styles) {
    for (const url of cssLinks(css)) links.push({ url, tag: 'style', attributes: {} });
  }
  return links;
}

/**
 * The file (relative to the output folder, with `/`) for a URL path. Pages become
 * `<path>/index.html`. `undefined` for a path that cannot be a safe file name.
 */
export function outputFile(path: string, isPage: boolean): string | undefined {
  const parts: string[] = [];
  for (const raw of path.split('/').filter((part) => part !== '')) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return undefined;
    }
    if (part === '.' || part === '..' || /[/\\\0]/.test(part) || part === MANIFEST) {
      return undefined;
    }
    parts.push(part);
  }
  if (isPage && !/\.html?$/i.test(parts.at(-1) ?? '')) parts.push('index.html');
  return parts.length > 0 ? parts.join('/') : undefined;
}

function isExcluded(path: string): boolean {
  return EXCLUDED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** Files under these, or with an extension, ignore their query on a static host (`?v=123`). */
function isAsset(path: string): boolean {
  return /^\/(?:themes|uploads|np)\//.test(path) || /\.[a-z0-9]{1,8}$/i.test(path);
}

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path);

function escapeAttribute(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

function redirectPage(to: string): string {
  const url = escapeAttribute(to);
  return (
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
    `<meta http-equiv="refresh" content="0; url=${url}"><meta name="robots" content="noindex">` +
    `<title>Redirecting</title></head><body><p><a href="${url}">This page has moved.</a></p></body></html>\n`
  );
}

/** The files the previous export listed. Entries that could point elsewhere are dropped. */
async function previousFiles(outDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(outDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (entries.length === 0) return [];
  if (!entries.includes(MANIFEST)) {
    throw new Error(
      `${outDir} is not empty and was not written by an export. Choose an empty folder.`,
    );
  }
  let listed: unknown;
  try {
    listed = JSON.parse(await readFile(join(outDir, MANIFEST), 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(listed)) return [];
  return listed.filter(
    (file): file is string =>
      typeof file === 'string' && resolve(outDir, file).startsWith(outDir + sep),
  );
}

/** Delete old files (never through a link that leaves the folder) and the folders left empty. */
async function removeFiles(outDir: string, files: string[]): Promise<number> {
  if (files.length === 0) return 0;
  const root = await realpath(outDir);
  let removed = 0;
  for (const file of files) {
    const target = resolve(outDir, file);
    try {
      const parent = await realpath(dirname(target));
      if (parent !== root && !parent.startsWith(root + sep)) continue;
      if ((await lstat(target)).isDirectory()) continue;
      await rm(target);
      removed += 1;
    } catch {
      continue; // already gone
    }
    for (let folder = dirname(target); folder !== outDir; folder = dirname(folder)) {
      try {
        await rmdir(folder);
      } catch {
        break; // not empty
      }
    }
  }
  return removed;
}

interface Item {
  path: string;
  from?: string | undefined;
  /** A guessed next page of a listing: missing is normal. */
  probe?: boolean;
  /** Set for listings: the number of this page and the path of page 1. */
  listing?: { base: string; page: number };
}

/**
 * Write a site as static files: request the start paths and everything they link to on the same
 * site, without a network or a browser, and report what will not work on a static host.
 */
export async function exportStatic(options: StaticExportOptions): Promise<StaticExportReport> {
  const origin = cleanSiteUrl(options.siteUrl);
  if (!origin) throw new Error('SITE_URL must be the http(s) address of the finished site');
  const host = new URL(origin).host;
  const outDir = resolve(options.outDir);
  const limit = options.maxRequests ?? MAX_REQUESTS;
  const previous = await previousFiles(outDir);
  await mkdir(outDir, { recursive: true });

  const written = new Set<string>();
  const redirects: StaticExportReport['redirects'] = [];
  const failed: StaticExportReport['failed'] = [];
  const missing = new Set<string>();
  const linkedFrom = new Map<string, Set<string>>();
  const dynamic = new Map<string, Set<string>>();
  let pages = 0;

  const queue: Item[] = [];
  const queued = new Set<string>();
  const enqueue = (item: Item) => {
    if (isExcluded(item.path) || queued.has(item.path)) return;
    queued.add(item.path);
    queue.push(item);
  };
  for (const path of options.pagedPaths ?? []) {
    const base = trimSlash(new URL(path, origin).pathname);
    enqueue({ path: base, listing: { base, page: 1 } });
  }
  for (const path of options.paths) enqueue({ path: trimSlash(new URL(path, origin).pathname) });
  // The page static hosts show for unknown addresses.
  enqueue({ path: '/404', probe: true });

  const needsServer = (feature: string, page: string) => {
    const list = dynamic.get(feature) ?? new Set<string>();
    dynamic.set(feature, list.add(page));
  };

  /** A link found on `from`: queue it when it is part of this site and can be a file. */
  function follow(raw: string, from: string): string | undefined {
    let url: URL;
    try {
      url = new URL(raw, `${origin}${from}`);
    } catch {
      return undefined;
    }
    if (!/^https?:$/.test(url.protocol) || url.host !== host) return undefined;
    const path = trimSlash(url.pathname);
    if (path === '/search') needsServer('search', from);
    else if (path === '/api' || path.startsWith('/api/')) {
      needsServer('scripts and images from the API (for example analytics)', from);
    } else if (url.search && !isAsset(path) && !isExcluded(path)) {
      needsServer('links with a query string', from);
      return undefined;
    }
    if (isExcluded(path)) return undefined;
    linkedFrom.set(path, (linkedFrom.get(path) ?? new Set<string>()).add(from));
    enqueue({ path, from });
    return path;
  }

  async function write(path: string, isPage: boolean, data: string | Uint8Array): Promise<boolean> {
    const file = outputFile(path, isPage);
    if (!file) {
      failed.push({ path, reason: 'not a safe file name' });
      return false;
    }
    try {
      const target = resolve(outDir, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    } catch (error) {
      failed.push({ path, reason: `could not be written (${String(error)})` });
      return false;
    }
    written.add(file);
    return true;
  }

  async function visit(item: Item): Promise<void> {
    const { path } = item;
    const response = await options.fetch(new Request(`${origin}${path}`));
    const type = response.headers.get('content-type') ?? '';
    const isHtml = /^text\/html\b/i.test(type);

    if (path === '/404' && response.status === 404 && isHtml) {
      const html = await response.text();
      for (const link of htmlLinks(html)) {
        if (link.tag !== 'form') follow(link.url, path);
      }
      await write('/404.html', false, html);
      return;
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        failed.push({ path, reason: `status ${response.status} without a location` });
        return;
      }
      const url = new URL(location, `${origin}${path}`);
      const to = url.host === host ? `${url.pathname}${url.search}${url.hash}` : url.href;
      // The target page is part of the site, whatever query the redirect carries.
      if (url.host === host) follow(url.pathname, path);
      redirects.push({ from: path, to });
      if (await write(path, true, redirectPage(to))) pages += 1;
      return;
    }
    if (response.status === 404) {
      if (!item.probe) missing.add(path);
      return;
    }
    if (response.status !== 200) {
      failed.push({ path, reason: `status ${response.status}` });
      return;
    }

    if (item.listing) {
      const { base, page } = item.listing;
      const next = page + 1;
      enqueue({
        path: `${trimSlash(base)}/page/${next}`,
        probe: true,
        listing: { base, page: next },
      });
    }

    if (isHtml) {
      const html = await response.text();
      for (const link of htmlLinks(html)) {
        if (link.tag !== 'form') {
          follow(link.url, path);
          continue;
        }
        const action = new URL(link.url || path, `${origin}${path}`);
        if ('data-np-contact-form' in link.attributes) needsServer('contact form', path);
        else if (action.pathname === '/search') needsServer('search', path);
        else needsServer('forms', path);
      }
      if (await write(path, true, html)) pages += 1;
      return;
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (/^text\/css\b/i.test(type)) {
      for (const url of cssLinks(new TextDecoder().decode(data))) follow(url, path);
    }
    await write(path, false, data);
  }

  let complete = false;
  try {
    // The queue grows while it is walked.
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]!;
      if (i >= limit) {
        failed.push({
          path: item.path,
          reason: `stopped at the limit of ${limit} requests; the export is incomplete`,
        });
        break;
      }
      try {
        await visit(item);
      } catch (error) {
        failed.push({ path: item.path, reason: String(error) });
      }
    }
    complete = failed.length === 0;
  } finally {
    // Old files are only deleted after a complete run; otherwise they stay listed for the next.
    const stale = previous.filter((file) => !written.has(file));
    const listed = complete ? [...written] : [...written, ...stale];
    await writeFile(join(outDir, MANIFEST), JSON.stringify(listed.sort(), null, 1));
  }
  const removed = complete
    ? await removeFiles(
        outDir,
        previous.filter((file) => !written.has(file)),
      )
    : 0;

  return {
    pages,
    files: written.size,
    removed,
    redirects,
    broken: [...missing]
      .sort()
      .map((path) => ({ path, linkedFrom: [...(linkedFrom.get(path) ?? [])].sort() })),
    failed,
    dynamic: [...dynamic]
      .map(([feature, list]) => ({ feature, pages: [...list].sort() }))
      .sort((a, b) => a.feature.localeCompare(b.feature)),
  };
}

const LISTED = 10;

function shortList(items: string[]): string {
  const rest = items.length - LISTED;
  return `${items.slice(0, LISTED).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** The report as lines of text for the terminal. */
export function formatReport(report: StaticExportReport, outDir: string): string[] {
  const lines = [`Wrote ${report.files} files (${report.pages} pages) to ${outDir}.`];
  if (report.removed > 0) lines.push(`Removed ${report.removed} files that are no longer used.`);
  const section = (title: string, entries: string[]) => {
    if (entries.length > 0) lines.push('', title, ...entries.map((entry) => `  ${entry}`));
  };
  section(
    'Will not work on a static host:',
    report.dynamic.map(({ feature, pages }) => `${feature}: ${shortList(pages)}`),
  );
  section(
    'Redirects (written as pages that forward the visitor):',
    report.redirects.map(({ from, to }) => `${from} -> ${to}`),
  );
  section(
    'Broken internal links:',
    report.broken.map(({ path, linkedFrom }) =>
      linkedFrom.length > 0 ? `${path} (linked from ${shortList(linkedFrom)})` : path,
    ),
  );
  section(
    'Failed:',
    report.failed.map(({ path, reason }) => `${path}: ${reason}`),
  );
  return lines;
}
