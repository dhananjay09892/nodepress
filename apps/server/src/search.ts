import type { Content, ContentBlock, HookRegistry, SearchPageData } from '@nodepress/core';
import type { Context } from 'hono';
import { toDescription } from './meta.js';

/** Longest search text we accept; anything longer is cut. */
export const MAX_QUERY_LENGTH = 100;
/** Results on one page unless the site sets another number. */
export const DEFAULT_PER_PAGE = 10;
/** Largest page size a plugin can ask for through `search:query`. */
export const MAX_PER_PAGE = 50;
/** Highest page number we look up; deeper paging is clamped (keeps offsets small). */
export const MAX_PAGE = 1000;
/** Length of the text shown under a result. */
export const SNIPPET_LENGTH = 180;

/** What a search looks for. Plugins can change it with the `search:query` filter. */
export interface SearchQuery {
  /** The text to find (already cleaned and capped). Matching is case-insensitive and literal. */
  q: string;
  /** Content types searched. Drafts, scheduled and trashed items are never searched. */
  types: string[];
  /** Page number, starting at 1. */
  page: number;
  perPage: number;
}

/** The matches of a search. Plugins can change them with the `search:results` filter. */
export interface SearchOutcome {
  items: Content[];
  /** How many items matched in all (not only on this page). */
  total: number;
}

declare module '@nodepress/core' {
  interface FilterMap {
    /**
     * Change what a front-end search looks for before it runs: the text, the content types, the
     * page and the page size. Invalid results are ignored; only published items are ever found.
     */
    'search:query': { value: SearchQuery; context: { path: string } };
    /**
     * Change the matches of a front-end search (reorder, add or remove items) before they are
     * drawn. Items that are not published are dropped afterwards.
     */
    'search:results': { value: SearchOutcome; context: { query: SearchQuery } };
  }
}

/** The part of the content service a search uses. */
export interface SearchableContent {
  list(options: {
    types?: string[];
    status?: 'published';
    search?: string;
    searchIn?: Array<'title' | 'excerpt' | 'body'>;
    orderBy?: 'publishedAt';
    direction?: 'desc';
    rankTitleFirst?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<Content[]>;
  count(options: {
    types?: string[];
    status?: 'published';
    search?: string;
    searchIn?: Array<'title' | 'excerpt' | 'body'>;
  }): Promise<number>;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const TYPE_NAME = /^[a-z][a-z0-9_-]{0,49}$/;

/**
 * The text of a `?q=` value ready for searching: control characters become spaces, whitespace is
 * collapsed, the ends are trimmed and the result is cut to `MAX_QUERY_LENGTH` characters. Only a
 * plain string counts (a repeated `?q=a&q=b` uses the first), anything else is empty.
 */
export function cleanQuery(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return '';
  const flat = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  // Count code points so an emoji is never cut in half.
  return Array.from(flat).slice(0, MAX_QUERY_LENGTH).join('').trim();
}

/** The page number of a `?page=` value: a whole number from 1 to `MAX_PAGE`, otherwise 1. */
export function parsePage(raw: unknown): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) return 1;
  return Math.min(Math.max(Number(value), 1), MAX_PAGE);
}

/** `/search?q=…&page=…` for a query (the page is left out for page 1). */
export function searchUrl(q: string, page = 1): string {
  const params = new URLSearchParams();
  if (q !== '') params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const text = params.toString();
  return text === '' ? '/search' : `/search?${text}`;
}

const MAX_BLOCK_DEPTH = 8;

/** The plain text of a body: the `text` of every block and of its `content` text nodes, in order. */
export function blockText(body: unknown, depth = 0): string {
  if (depth > MAX_BLOCK_DEPTH || !Array.isArray(body)) return '';
  const parts: string[] = [];
  for (const block of body as ContentBlock[]) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as unknown as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    if (Array.isArray(record.content)) {
      for (const node of record.content) {
        const text = (node as { text?: unknown } | null)?.text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    if (Array.isArray(record.children)) parts.push(blockText(record.children, depth + 1));
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * A short plain-text snippet for a result: the sentence around the first match in the excerpt or
 * the body text, else the excerpt, else the start of the body. The theme escapes it when drawing.
 */
export function makeSnippet(content: Content, q: string, length = SNIPPET_LENGTH): string {
  const needle = q.toLowerCase();
  const excerpt = (content.excerpt ?? '').replace(/\s+/g, ' ').trim();
  const body = blockText(content.body);
  for (const text of [excerpt, body]) {
    const at = needle === '' ? -1 : text.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    const start = Math.max(0, at - Math.floor((length - needle.length) / 3));
    const cut = text.slice(start, start + length);
    return `${start > 0 ? '…' : ''}${cut.trim()}${start + length < text.length ? '…' : ''}`;
  }
  return toDescription(excerpt || body, length);
}

function validQuery(value: unknown): value is SearchQuery {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.q === 'string' &&
    Array.isArray(v.types) &&
    v.types.length <= 10 &&
    v.types.every((t) => typeof t === 'string' && TYPE_NAME.test(t)) &&
    Number.isInteger(v.page) &&
    (v.page as number) >= 1 &&
    (v.page as number) <= MAX_PAGE &&
    Number.isInteger(v.perPage) &&
    (v.perPage as number) >= 1 &&
    (v.perPage as number) <= MAX_PER_PAGE
  );
}

function validOutcome(value: unknown): value is SearchOutcome {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    Array.isArray(v.items) &&
    v.items.every((item) => typeof item === 'object' && item !== null) &&
    typeof v.total === 'number' &&
    Number.isSafeInteger(v.total) &&
    v.total >= 0
  );
}

export interface RunSearchOptions {
  content: SearchableContent;
  hooks: Pick<HookRegistry, 'applyFilters'>;
  /** Address of a content item (its permalink). */
  urlFor: (content: Content) => Promise<string>;
  /** Raw `?q=` and `?page=` values. */
  q: unknown;
  page: unknown;
  perPage?: number;
  /** Content types searched, default posts and pages. */
  types?: string[];
  path?: string;
}

/**
 * Run a front-end search and describe the page to draw. Only published items are searched (the
 * status is fixed here, not part of the filterable query), text is matched in the title, excerpt
 * and body, case-insensitively and literally; title matches come first, then newest first. An empty
 * query finds nothing and asks the database nothing.
 */
export async function runSearch(options: RunSearchOptions): Promise<SearchPageData> {
  const { content, hooks } = options;
  const initial: SearchQuery = {
    q: cleanQuery(options.q),
    types: options.types ?? ['post', 'page'],
    page: parsePage(options.page),
    perPage: options.perPage ?? DEFAULT_PER_PAGE,
  };
  const filtered = await hooks.applyFilters('search:query', initial, {
    path: options.path ?? '/search',
  });
  const query = validQuery(filtered) ? { ...filtered, q: cleanQuery(filtered.q) } : initial;

  let outcome: SearchOutcome = { items: [], total: 0 };
  if (query.q !== '' && query.types.length > 0) {
    const where = {
      types: query.types,
      status: 'published' as const,
      search: query.q,
      searchIn: ['title', 'excerpt', 'body'] as Array<'title' | 'excerpt' | 'body'>,
    };
    const [items, total] = await Promise.all([
      content.list({
        ...where,
        orderBy: 'publishedAt',
        direction: 'desc',
        rankTitleFirst: true,
        limit: query.perPage,
        offset: (query.page - 1) * query.perPage,
      }),
      content.count(where),
    ]);
    outcome = { items, total };
    const changed = await hooks.applyFilters('search:results', outcome, { query });
    if (validOutcome(changed)) outcome = changed;
  }

  // Whatever a plugin did, drafts, scheduled and trashed items never reach the page.
  const items = outcome.items.filter((item) => item.status === 'published');
  const pages = outcome.total === 0 ? 0 : Math.ceil(outcome.total / query.perPage);
  const results = await Promise.all(
    items.map(async (item) => ({
      content: item,
      url: await options.urlFor(item),
      snippet: makeSnippet(item, query.q),
    })),
  );
  return {
    query: query.q,
    total: outcome.total,
    page: query.page,
    pages,
    results,
    ...(query.page > 1 && pages > 0
      ? { prevUrl: searchUrl(query.q, Math.min(query.page - 1, pages)) }
      : {}),
    ...(query.page < pages ? { nextUrl: searchUrl(query.q, query.page + 1) } : {}),
  };
}

/** Who is searching: the connection's address, or `X-Forwarded-For` when the proxy is trusted. */
export function searchClientKey(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (forwarded) return forwarded;
  }
  const env = c.env as unknown as
    { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

/**
 * Plain markup for the search page, used when there is no active theme (or its template fails)
 * and for the "too many searches" answer. `data` is unset for that answer.
 */
export function builtinSearchPage(
  siteName: string,
  data: SearchPageData | undefined,
  notice?: string,
): string {
  const query = data?.query ?? '';
  const list =
    data && data.results.length > 0
      ? `<ol>${data.results
          .map(
            (r) =>
              `<li><a href="${escapeHtml(r.url)}">${escapeHtml(r.content.title)}</a>` +
              (r.snippet ? `<p>${escapeHtml(r.snippet)}</p>` : '') +
              '</li>',
          )
          .join('')}</ol>`
      : data && query !== ''
        ? `<p>No results for "${escapeHtml(query)}".</p>`
        : '';
  const nav = data
    ? [
        data.prevUrl ? `<a rel="prev" href="${escapeHtml(data.prevUrl)}">Previous</a>` : '',
        data.nextUrl ? `<a rel="next" href="${escapeHtml(data.nextUrl)}">Next</a>` : '',
      ].join(' ')
    : '';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, follow" />
    <title>Search | ${escapeHtml(siteName)}</title>
  </head>
  <body>
    <h1>Search</h1>
    <form role="search" action="/search" method="get">
      <label for="q">Search</label>
      <input type="search" id="q" name="q" value="${escapeHtml(query)}" maxlength="${MAX_QUERY_LENGTH}" />
      <button type="submit">Search</button>
    </form>
    ${notice ? `<p>${escapeHtml(notice)}</p>` : ''}
    ${list}
    ${nav}
  </body>
</html>`;
}
