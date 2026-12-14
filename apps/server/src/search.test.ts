import type { Content } from '@nodepress/core';
import { describe, expect, it } from 'vitest';
import {
  MAX_QUERY_LENGTH,
  blockText,
  builtinSearchPage,
  cleanQuery,
  makeSnippet,
  parsePage,
  runSearch,
  searchUrl,
  type SearchableContent,
} from './search.js';

const item = (extra: Partial<Content> = {}): Content =>
  ({
    id: 1,
    type: 'post',
    status: 'published',
    title: 'A title',
    slug: 'a-title',
    body: [],
    excerpt: null,
    ...extra,
  }) as Content;

describe('cleanQuery', () => {
  it('trims, collapses whitespace and removes control characters', () => {
    expect(cleanQuery('  hello \n\t  world\u0000 ')).toBe('hello world');
    expect(cleanQuery('')).toBe('');
  });

  it('takes the first of a repeated value and ignores non-strings', () => {
    expect(cleanQuery(['a', 'b'])).toBe('a');
    expect(cleanQuery(undefined)).toBe('');
    expect(cleanQuery(42)).toBe('');
    expect(cleanQuery({})).toBe('');
  });

  it('caps the length without cutting a character in half', () => {
    expect(cleanQuery('x'.repeat(1000))).toHaveLength(MAX_QUERY_LENGTH);
    const emoji = cleanQuery('😀'.repeat(300));
    expect(Array.from(emoji)).toHaveLength(MAX_QUERY_LENGTH);
    expect(emoji.endsWith('😀')).toBe(true);
  });
});

describe('parsePage', () => {
  it('accepts whole numbers and falls back to 1', () => {
    expect(parsePage('3')).toBe(3);
    expect(parsePage('0')).toBe(1);
    expect(parsePage('-2')).toBe(1);
    expect(parsePage('2.5')).toBe(1);
    expect(parsePage('abc')).toBe(1);
    expect(parsePage(undefined)).toBe(1);
    expect(parsePage('1e3')).toBe(1);
    expect(parsePage('99999999999')).toBe(1);
    expect(parsePage('999999')).toBe(1000);
  });
});

describe('searchUrl', () => {
  it('encodes the query and leaves page 1 out', () => {
    expect(searchUrl('a b&c')).toBe('/search?q=a+b%26c');
    expect(searchUrl('x', 3)).toBe('/search?q=x&page=3');
    expect(searchUrl('')).toBe('/search');
  });
});

describe('blockText and makeSnippet', () => {
  it('reads text from stored blocks, editor text nodes and children', () => {
    const body = [
      { type: 'paragraph', text: 'One' },
      { type: 'core/heading', content: [{ text: 'Two' }, { text: 'and' }] },
      { type: 'list', children: [{ type: 'item', text: 'Three' }] },
      null,
    ];
    expect(blockText(body)).toBe('One Two and Three');
    expect(blockText('nope')).toBe('');
  });

  it('shows the text around the first match, with ellipses when cut', () => {
    const long = `${'before '.repeat(40)}needle${' after'.repeat(40)}`;
    const snippet = makeSnippet(item({ body: [{ type: 'paragraph', text: long }] }), 'NEEDLE', 60);
    expect(snippet).toContain('needle');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(62);
  });

  it('prefers the excerpt when it matches, else falls back to the excerpt or body start', () => {
    const post = item({ excerpt: 'About cats', body: [{ type: 'paragraph', text: 'Dogs too' }] });
    expect(makeSnippet(post, 'cats')).toBe('About cats');
    expect(makeSnippet(post, 'dogs')).toBe('Dogs too');
    expect(makeSnippet(post, 'zzz')).toBe('About cats');
    expect(makeSnippet(item({ body: [{ type: 'paragraph', text: 'Body only' }] }), 'zzz')).toBe(
      'Body only',
    );
    expect(makeSnippet(item(), 'x')).toBe('');
  });
});

describe('runSearch', () => {
  const hooks = {
    applyFilters: async (_name: string, value: unknown) => value,
  } as never;

  function fake(all: Content[]): SearchableContent & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
      calls,
      async list(options) {
        calls.push(options);
        return all.slice(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 10));
      },
      async count(options) {
        calls.push(options);
        return all.length;
      },
    };
  }

  const urlFor = async (c: Content) => `/p/${c.slug}`;

  it('asks only for published items of the searched types, in title, excerpt and body', async () => {
    const content = fake([item()]);
    await runSearch({ content, hooks, urlFor, q: 'cat', page: undefined });
    expect(content.calls[0]).toMatchObject({
      types: ['post', 'page'],
      status: 'published',
      search: 'cat',
      searchIn: ['title', 'excerpt', 'body'],
      orderBy: 'publishedAt',
      direction: 'desc',
      rankTitleFirst: true,
      limit: 10,
      offset: 0,
    });
  });

  it('does not touch the content service for an empty query', async () => {
    const content = fake([item()]);
    const data = await runSearch({ content, hooks, urlFor, q: '   ', page: '2' });
    expect(content.calls).toEqual([]);
    expect(data).toMatchObject({ query: '', total: 0, pages: 0, results: [] });
  });

  it('computes pages and the previous and next links', async () => {
    const all = Array.from({ length: 5 }, (_, n) => item({ id: n + 1, slug: `s${n + 1}` }));
    const content = fake(all);
    const data = await runSearch({ content, hooks, urlFor, q: 'a b', page: '2', perPage: 2 });
    expect(data).toMatchObject({
      total: 5,
      page: 2,
      pages: 3,
      prevUrl: '/search?q=a+b',
      nextUrl: '/search?q=a+b&page=3',
    });
    expect(data.results.map((r) => r.url)).toEqual(['/p/s3', '/p/s4']);
    expect(content.calls[0]).toMatchObject({ limit: 2, offset: 2 });
  });

  it('drops anything that is not published, even if a filter added it', async () => {
    const draft = item({ id: 9, status: 'draft', title: 'Secret' });
    const filtering = {
      applyFilters: async (name: string, value: unknown) =>
        name === 'search:results'
          ? { total: 2, items: [...(value as { items: Content[] }).items, draft] }
          : value,
    } as never;
    const data = await runSearch({
      content: fake([item()]),
      hooks: filtering,
      urlFor,
      q: 'a',
      page: '1',
    });
    expect(data.results.map((r) => r.content.title)).toEqual(['A title']);
  });

  it('falls back to the original query when a filter returns something invalid', async () => {
    const bad = {
      applyFilters: async (name: string, value: unknown) =>
        name === 'search:query' ? { q: 5, types: 'post', page: 0, perPage: 9999 } : value,
    } as never;
    const content = fake([item()]);
    await runSearch({ content, hooks: bad, urlFor, q: 'cat', page: '1' });
    expect(content.calls[0]).toMatchObject({ search: 'cat', limit: 10 });
  });

  it('re-cleans a query changed by a filter and rejects odd type names', async () => {
    const long = {
      applyFilters: async (name: string, value: unknown) =>
        name === 'search:query' ? { ...(value as object), q: `  ${'z'.repeat(500)} ` } : value,
    } as never;
    const content = fake([item()]);
    await runSearch({ content, hooks: long, urlFor, q: 'cat', page: '1' });
    expect((content.calls[0] as { search: string }).search).toHaveLength(MAX_QUERY_LENGTH);

    const oddType = {
      applyFilters: async (name: string, value: unknown) =>
        name === 'search:query' ? { ...(value as object), types: ["post'; drop table"] } : value,
    } as never;
    const other = fake([item()]);
    await runSearch({ content: other, hooks: oddType, urlFor, q: 'cat', page: '1' });
    expect(other.calls[0]).toMatchObject({ types: ['post', 'page'] });
  });
});

describe('builtinSearchPage', () => {
  it('has a search form and escapes everything it prints', () => {
    const html = builtinSearchPage('My <Site>', {
      query: '"><script>',
      total: 1,
      page: 1,
      pages: 1,
      results: [{ content: item({ title: '<i>x</i>' }), url: '/p/"x', snippet: '<b>' }],
    });
    expect(html).toContain('<form role="search" action="/search" method="get">');
    expect(html).toContain('My &lt;Site&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<i>x');
    expect(html).toContain('href="/p/&quot;x"');
  });

  it('says so when nothing matched', () => {
    const html = builtinSearchPage('S', { query: 'zzz', total: 0, page: 1, pages: 0, results: [] });
    expect(html).toContain('No results for "zzz".');
  });
});
