import type { Content, Term, User } from '@nodepress/core';
import { describe, expect, it } from 'vitest';
import {
  archiveMeta,
  builtinArchivePage,
  createArchives,
  parseArchivePath,
  type ArchivesOptions,
} from './archives.js';

function item(id: number, extra: Partial<Content> = {}): Content {
  return {
    id,
    type: 'post',
    status: 'published',
    title: `Post ${id}`,
    slug: `post-${id}`,
    body: [],
    excerpt: null,
    authorId: 1,
    parentId: null,
    publishedAt: new Date(Date.UTC(2026, 0, id)),
    createdAt: new Date(Date.UTC(2026, 0, id)),
    updatedAt: new Date(Date.UTC(2026, 0, id)),
    ...extra,
  };
}

function user(id: number, displayName: string): User {
  return {
    id,
    email: `user${id}@secret.example`,
    displayName,
    role: 'author',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

const terms: Term[] = [
  {
    id: 1,
    taxonomy: 'category',
    name: 'News',
    slug: 'news',
    description: 'All the news',
    parentId: null,
  },
  { id: 2, taxonomy: 'category', name: 'Empty', slug: 'empty', description: null, parentId: null },
  { id: 3, taxonomy: 'tag', name: 'Fun & Games', slug: 'fun', description: null, parentId: null },
  { id: 4, taxonomy: 'genre', name: 'Jazz', slug: 'jazz', description: null, parentId: null },
];

interface World {
  items: Content[];
  /** term id → content ids */
  relations: Record<number, number[]>;
  users: User[];
  authorArchives: boolean;
  perPage: number;
}

function world(overrides: Partial<World> = {}): World {
  const items = [
    ...Array.from({ length: 5 }, (_, i) => item(i + 1)),
    item(6, { status: 'draft' }),
    item(7, { status: 'scheduled' }),
    item(8, { status: 'trash' }),
    item(9, { authorId: 2 }),
  ];
  return {
    items,
    relations: { 1: [1, 2, 3, 4, 5, 6, 7, 8], 2: [6], 3: [2], 4: [9] },
    users: [user(1, 'Ada Lovelace'), user(2, 'Grace Hopper'), user(3, 'Quiet Person')],
    authorArchives: true,
    perPage: 2,
    ...overrides,
  };
}

/** Arguments of every paged term query, so tests can see that archives ask for one page only. */
const calls: Array<{ termId: number; limit?: number; offset?: number }> = [];

function make(w: World): ReturnType<typeof createArchives> {
  const taxonomies = new Map([
    [
      'category',
      {
        name: 'category',
        label: 'Categories',
        hierarchical: true,
        contentTypes: null,
        builtin: true,
      },
    ],
    ['tag', { name: 'tag', label: 'Tags', hierarchical: false, contentTypes: null, builtin: true }],
    [
      'genre',
      { name: 'genre', label: 'Genres', hierarchical: false, contentTypes: null, builtin: false },
    ],
  ]);
  const options: ArchivesOptions = {
    content: {
      get: async (id: number) => w.items.find((i) => i.id === id),
      list: async (o = {}) => {
        let list = w.items.filter((i) => (o.status ? i.status === o.status : true));
        if (o.type) list = list.filter((i) => i.type === o.type);
        if (o.authorId !== undefined) list = list.filter((i) => i.authorId === o.authorId);
        list = list.sort((a, b) => b.publishedAt!.getTime() - a.publishedAt!.getTime());
        return list.slice(o.offset ?? 0, (o.offset ?? 0) + (o.limit ?? 20));
      },
      count: async (o = {}) =>
        w.items.filter(
          (i) =>
            (!o.status || i.status === o.status) &&
            (!o.type || i.type === o.type) &&
            (o.authorId === undefined || i.authorId === o.authorId),
        ).length,
    } as ArchivesOptions['content'],
    taxonomies: {
      getTaxonomy: (name: string) => taxonomies.get(name),
      listTaxonomies: () => [...taxonomies.values()],
      getTermBySlug: async (taxonomy: string, slug: string) =>
        terms.find((t) => t.taxonomy === taxonomy && t.slug === slug),
      listTerms: async (taxonomy: string) => terms.filter((t) => t.taxonomy === taxonomy),
      listPublishedContent: async (termId: number, o: { limit?: number; offset?: number } = {}) => {
        calls.push({ termId, ...o });
        const all = (w.relations[termId] ?? [])
          .map((id) => w.items.find((i) => i.id === id)!)
          .filter((i) => i.status === 'published')
          .sort((a, b) => b.publishedAt!.getTime() - a.publishedAt!.getTime() || b.id - a.id);
        const offset = o.offset ?? 0;
        return {
          ids: all.slice(offset, offset + (o.limit ?? 20)).map((i) => i.id),
          total: all.length,
        };
      },
      termsWithPublishedContent: async (taxonomy: string) =>
        new Set(
          terms
            .filter(
              (t) =>
                t.taxonomy === taxonomy &&
                (w.relations[t.id] ?? []).some(
                  (id) => w.items.find((i) => i.id === id)?.status === 'published',
                ),
            )
            .map((t) => t.id),
        ),
      getContentTerms: async (contentId: number) =>
        terms.filter((t) => (w.relations[t.id] ?? []).includes(contentId)),
    } as unknown as ArchivesOptions['taxonomies'],
    permalinks: { pathFor: async (c: Content) => `/blog/${c.slug}` },
    users: { list: async () => w.users },
    authorArchives: () => w.authorArchives,
    perPage: () => w.perPage,
  };
  return createArchives(options);
}

describe('parseArchivePath', () => {
  it('reads term paths, paging and trailing slashes', () => {
    expect(parseArchivePath('/category/news')).toEqual({
      segment: 'category',
      slug: 'news',
      page: 1,
    });
    expect(parseArchivePath('/category/news/')).toEqual({
      segment: 'category',
      slug: 'news',
      page: 1,
    });
    expect(parseArchivePath('/tag/a%20b/page/3')).toEqual({ segment: 'tag', slug: 'a b', page: 3 });
  });

  it('refuses other shapes', () => {
    for (const path of [
      '/',
      '/category',
      '/category/a/b',
      '/category/a/page/0',
      '/category/a/page/x',
      '/category/a/pages/2',
      '/category/%E0%A4%A',
      '/category/a%2Fb',
      '/category/%00',
    ]) {
      expect(parseArchivePath(path), path).toBeUndefined();
    }
  });
});

describe('term archives', () => {
  it('lists published items only, newest first, with their URLs', async () => {
    const result = await make(world({ perPage: 10 })).resolve('/category/news');
    expect(result.kind).toBe('archive');
    if (result.kind !== 'archive') return;
    expect(result.target).toEqual({ kind: 'taxonomy', taxonomy: 'category', slug: 'news' });
    expect(result.data.title).toBe('News');
    expect(result.data.description).toBe('All the news');
    expect(result.data.total).toBe(5);
    expect(result.data.posts.map((p) => p.content.id)).toEqual([5, 4, 3, 2, 1]);
    expect(result.data.posts[0]!.url).toBe('/blog/post-5');
    expect(result.data.taxonomyLabel).toBe('Categories');
  });

  it('pages the list and links previous and next', async () => {
    const archives = make(world());
    const first = await archives.resolve('/category/news');
    const second = await archives.resolve('/category/news/page/2');
    const last = await archives.resolve('/category/news/page/3');
    if (first.kind !== 'archive' || second.kind !== 'archive' || last.kind !== 'archive') {
      throw new Error('expected archives');
    }
    expect(first.data.pages).toBe(3);
    expect(first.data.posts.map((p) => p.content.id)).toEqual([5, 4]);
    expect(first.data.prevUrl).toBeUndefined();
    expect(first.data.nextUrl).toBe('/category/news/page/2');
    expect(second.data.posts.map((p) => p.content.id)).toEqual([3, 2]);
    expect(second.data.prevUrl).toBe('/category/news');
    expect(second.data.nextUrl).toBe('/category/news/page/3');
    expect(last.data.posts.map((p) => p.content.id)).toEqual([1]);
    expect(last.data.nextUrl).toBeUndefined();
  });

  it('is a 404 past the last page and for an unknown term', async () => {
    const archives = make(world());
    expect(await archives.resolve('/category/news/page/4')).toEqual({ kind: 'not_found' });
    expect(await archives.resolve('/category/nope')).toEqual({ kind: 'not_found' });
    expect(await archives.resolve('/tag/nope')).toEqual({ kind: 'not_found' });
  });

  it('shows a term without published items as an empty page, not a 404', async () => {
    const result = await make(world()).resolve('/category/empty');
    expect(result.kind).toBe('archive');
    if (result.kind === 'archive') {
      expect(result.data.total).toBe(0);
      expect(result.data.pages).toBe(1);
      expect(result.data.posts).toEqual([]);
    }
  });

  it('serves tags and custom taxonomies, and lets unknown custom terms fall through', async () => {
    const archives = make(world());
    const tag = await archives.resolve('/tag/fun');
    expect(tag.kind === 'archive' && tag.target).toEqual({
      kind: 'taxonomy',
      taxonomy: 'tag',
      slug: 'fun',
    });
    const genre = await archives.resolve('/genre/jazz');
    expect(genre.kind === 'archive' && genre.target).toEqual({
      kind: 'taxonomy',
      taxonomy: 'genre',
      slug: 'jazz',
    });
    expect(await archives.resolve('/genre/unknown')).toEqual({ kind: 'none' });
    expect(await archives.resolve('/blog/hello')).toEqual({ kind: 'none' });
    expect(await archives.resolve('/')).toEqual({ kind: 'none' });
  });
});

describe('large terms', () => {
  it('asks the store for one page, never for the whole term', async () => {
    const many = Array.from({ length: 300 }, (_, i) => item(i + 100));
    const w = world({
      items: many,
      relations: { 1: many.map((i) => i.id), 2: [], 3: [], 4: [] },
      perPage: 10,
    });
    calls.length = 0;
    const result = await make(w).resolve('/category/news/page/4');
    if (result.kind !== 'archive') throw new Error('expected an archive');
    expect(calls).toEqual([{ termId: 1, limit: 10, offset: 30 }]);
    expect(result.data.total).toBe(300);
    expect(result.data.pages).toBe(30);
    expect(result.data.posts).toHaveLength(10);
    expect(result.data.posts[0]!.content.id).toBe(399 - 30);
  });

  it('keeps unpublished items out of the total and the sitemap', async () => {
    const sitemap = await make(world()).sitemapPaths();
    expect(sitemap).toContain('/category/news');
    expect(sitemap).not.toContain('/category/empty');
  });
});

describe('author archives', () => {
  it('resolves by display-name slug or id and shows the display name only', async () => {
    const archives = make(world());
    for (const path of ['/author/ada-lovelace', '/author/1']) {
      const result = await archives.resolve(path);
      expect(result.kind, path).toBe('archive');
      if (result.kind !== 'archive') continue;
      expect(result.target).toEqual({ kind: 'author' });
      expect(result.data.title).toBe('Ada Lovelace');
      expect(result.data.author).toEqual({ id: 1, name: 'Ada Lovelace' });
      expect(result.data.total).toBe(5);
      expect(result.data.posts.map((p) => p.content.id)).toEqual([5, 4]);
      expect(result.data.nextUrl).toBe('/author/ada-lovelace/page/2');
      expect(JSON.stringify(result.data)).not.toContain('@');
      expect(JSON.stringify(result.data)).not.toContain('secret.example');
    }
  });

  it('is a 404 for an unknown author and past the last page, empty for an author without posts', async () => {
    const archives = make(world());
    expect(await archives.resolve('/author/nobody')).toEqual({ kind: 'not_found' });
    expect(await archives.resolve('/author/99')).toEqual({ kind: 'not_found' });
    expect(await archives.resolve('/author/ada-lovelace/page/9')).toEqual({ kind: 'not_found' });
    const quiet = await archives.resolve('/author/quiet-person');
    expect(quiet.kind === 'archive' && quiet.data.posts).toEqual([]);
  });

  it('is off (404) when the author_archives setting is off', async () => {
    const archives = make(world({ authorArchives: false }));
    expect(await archives.resolve('/author/ada-lovelace')).toEqual({ kind: 'not_found' });
    expect(await archives.resolve('/author/1')).toEqual({ kind: 'not_found' });
    expect(await archives.sitemapPaths()).not.toContain('/author/ada-lovelace');
    const byline = await archives.byline(item(1));
    expect(byline.author).toEqual({ id: 1, name: 'Ada Lovelace' });
  });

  it('addresses people who share a name, or have no letters in it, by id', async () => {
    const archives = make(world({ users: [user(1, 'Sam'), user(2, 'Sam'), user(3, '你好')] }));
    expect((await archives.byline(item(1))).author?.url).toBe('/author/1');
    expect((await archives.resolve('/author/sam')).kind).toBe('not_found');
    expect((await archives.resolve('/author/2')).kind).toBe('archive');
  });
});

describe('sitemap paths', () => {
  it('lists terms and authors that have published content, and no others', async () => {
    const paths = await make(world()).sitemapPaths();
    expect(paths).toContain('/category/news');
    expect(paths).toContain('/tag/fun');
    expect(paths).toContain('/genre/jazz');
    expect(paths).toContain('/author/ada-lovelace');
    expect(paths).toContain('/author/grace-hopper');
    // "Empty" only has a draft; "Quiet Person" has no posts.
    expect(paths).not.toContain('/category/empty');
    expect(paths).not.toContain('/author/quiet-person');
  });
});

describe('byline', () => {
  it('gives term links and the author link of an item', async () => {
    const byline = await make(world()).byline(item(2));
    expect(byline.terms).toEqual([
      {
        taxonomy: 'category',
        taxonomyLabel: 'Categories',
        name: 'News',
        slug: 'news',
        url: '/category/news',
      },
      { taxonomy: 'tag', taxonomyLabel: 'Tags', name: 'Fun & Games', slug: 'fun', url: '/tag/fun' },
    ]);
    expect(byline.author).toEqual({ id: 1, name: 'Ada Lovelace', url: '/author/ada-lovelace' });
  });

  it('never throws: a failing lookup just leaves the part out', async () => {
    const archives = createArchives({
      content: {} as ArchivesOptions['content'],
      taxonomies: {
        getContentTerms: async () => {
          throw new Error('boom');
        },
      } as unknown as ArchivesOptions['taxonomies'],
      permalinks: { pathFor: async () => '/' },
      users: {
        list: async () => {
          throw new Error('boom');
        },
      },
    });
    expect(await archives.byline(item(1))).toEqual({});
  });
});

describe('archiveMeta and the built-in page', () => {
  const meta = {
    description: 'x',
    canonical: 'https://example.com/category/news',
    og: { title: 'x', description: 'x', type: 'article' as const, siteName: 'S' },
  };

  it('describes the archive and keeps the canonical URL', async () => {
    const result = await make(world()).resolve('/category/news/page/2');
    if (result.kind !== 'archive') throw new Error('expected archive');
    const tags = archiveMeta(meta, result.data, 'S');
    expect(tags.canonical).toBe(meta.canonical);
    expect(tags.og.title).toBe('News (page 2)');
    expect(tags.og.type).toBe('website');
    expect(tags.description).toBe('All the news');
  });

  it('escapes text in the built-in page', async () => {
    const result = await make(world({ perPage: 10 })).resolve('/tag/fun');
    if (result.kind !== 'archive') throw new Error('expected archive');
    const html = builtinArchivePage('<Site>', result.data);
    expect(html).toContain('Fun &amp; Games | &lt;Site&gt;');
    expect(html).toContain('<a href="/blog/post-2">Post 2</a>');
  });
});
