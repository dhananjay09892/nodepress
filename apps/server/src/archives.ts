import {
  slugify,
  type ArchivePageData,
  type AuthorLink,
  type Content,
  type ContentService,
  type MetaTags,
  type PermalinkService,
  type TaxonomyService,
  type TemplateTarget,
  type TermLink,
  type User,
} from '@nodepress/core';

/** Most items one term archive looks through; older ones are not reachable (keeps a page cheap). */
export const ARCHIVE_MAX_ITEMS = 1000;
const ID_BATCH = 100;
/** Most terms and authors the sitemap lists. */
export const ARCHIVE_SITEMAP_MAX = 2000;
const MAX_SLUG_LENGTH = 200;
export const DEFAULT_ARCHIVES_PER_PAGE = 10;
export const MAX_ARCHIVES_PER_PAGE = 100;

/** What the archives need from the rest of the app. Everything is injected so it can be tested with fakes. */
export interface ArchivesOptions {
  content: Pick<ContentService, 'get' | 'list' | 'count'>;
  taxonomies: Pick<
    TaxonomyService,
    | 'getTaxonomy'
    | 'listTaxonomies'
    | 'getTermBySlug'
    | 'listTerms'
    | 'termCounts'
    | 'listContentIds'
    | 'getContentTerms'
  >;
  permalinks: Pick<PermalinkService, 'pathFor'>;
  /** Without users there are no author archives and no bylines. */
  users?: { list(): Promise<User[]> };
  /** The `author_archives` setting (default on). */
  authorArchives?: () => boolean | Promise<boolean>;
  /** Items per page: the `posts_per_page` setting (default 10). */
  perPage?: () => number | Promise<number>;
  /** Content types listed in author archives (default `post`). */
  authorTypes?: string[];
}

/** A parsed archive address. */
export interface ArchiveAddress {
  /** `category`, `tag`, `author` or a custom taxonomy name: the first path segment. */
  segment: string;
  slug: string;
  page: number;
}

/** `/category/news` or `/category/news/page/2`: split a path, or `undefined` when it is not of that shape. */
export function parseArchivePath(path: string): ArchiveAddress | undefined {
  if (!path.startsWith('/')) return undefined;
  const segments = path.split('/').filter((part) => part !== '');
  if (segments.length !== 2 && segments.length !== 4) return undefined;
  let page = 1;
  if (segments.length === 4) {
    if (segments[2] !== 'page' || !/^[1-9]\d{0,5}$/.test(segments[3]!)) return undefined;
    page = Number(segments[3]);
  }
  let slug: string;
  try {
    slug = decodeURIComponent(segments[1]!);
  } catch {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  if (slug === '' || slug.length > MAX_SLUG_LENGTH || /[\u0000-\u001f/\\]/.test(slug)) {
    return undefined;
  }
  return { segment: segments[0]!, slug, page };
}

/** Result of looking at a path. */
export type ArchiveResult =
  | { kind: 'none' }
  | { kind: 'not_found' }
  | {
      kind: 'archive';
      target: TemplateTarget;
      data: ArchivePageData;
      /** Path of page 1 of this archive. */
      basePath: string;
    };

function newestFirst(a: Content, b: Content): number {
  const at = (a.publishedAt ?? a.createdAt).getTime();
  const bt = (b.publishedAt ?? b.createdAt).getTime();
  return bt - at || b.id - a.id;
}

function clampPerPage(value: unknown): number {
  const n =
    typeof value === 'number' && Number.isInteger(value) ? value : DEFAULT_ARCHIVES_PER_PAGE;
  return Math.min(MAX_ARCHIVES_PER_PAGE, Math.max(1, n));
}

export interface Archives {
  /** Look at a request path: not an archive (`none`), an unknown term or author (`not_found`), or a page. */
  resolve(path: string): Promise<ArchiveResult>;
  /** Site paths of every term and author that has published content (for the sitemap). */
  sitemapPaths(): Promise<string[]>;
  /** Term links and the author of an item, for its single page. Never throws. */
  byline(content: Content): Promise<{ terms?: TermLink[]; author?: AuthorLink }>;
}

/** Category, tag, custom taxonomy and author archives. */
export function createArchives(options: ArchivesOptions): Archives {
  const authorsOn = async () => (options.authorArchives ? await options.authorArchives() : true);
  const perPage = async () => clampPerPage(options.perPage ? await options.perPage() : undefined);
  const authorTypes = options.authorTypes ?? ['post'];

  /** Every user with the slug they are addressed by: the display name, or the id when it is shared or has no letters. */
  async function authors(): Promise<Array<{ user: User; slug: string }>> {
    if (!options.users) return [];
    const users = [...(await options.users.list())].sort((a, b) => a.id - b.id);
    const seen = new Map<string, number>();
    for (const user of users) {
      const slug = slugify(user.displayName);
      if (slug) seen.set(slug, (seen.get(slug) ?? 0) + 1);
    }
    return users.map((user) => {
      const slug = slugify(user.displayName);
      return { user, slug: slug && seen.get(slug) === 1 ? slug : String(user.id) };
    });
  }

  const authorPath = (slug: string) => `/author/${encodeURIComponent(slug)}`;
  const termPath = (taxonomy: string, slug: string) =>
    `/${taxonomy}/${encodeURIComponent(slug)}`;

  async function withUrls(items: Content[]): Promise<Array<{ content: Content; url: string }>> {
    return Promise.all(
      items.map(async (content) => ({
        content,
        url: await options.permalinks.pathFor(content).catch(() => '/'),
      })),
    );
  }

  /** Published items that have the term (or a descendant), newest first. */
  async function termItems(termId: number): Promise<Content[]> {
    const found: Content[] = [];
    for (let offset = 0; offset < ARCHIVE_MAX_ITEMS; offset += ID_BATCH) {
      const ids = await options.taxonomies.listContentIds(termId, { limit: ID_BATCH, offset });
      const batch = await Promise.all(ids.map((id) => options.content.get(id)));
      for (const item of batch) if (item?.status === 'published') found.push(item);
      if (ids.length < ID_BATCH) break;
    }
    return found.sort(newestFirst);
  }

  async function termHasPublished(termId: number): Promise<boolean> {
    for (let offset = 0; offset < ARCHIVE_MAX_ITEMS; offset += ID_BATCH) {
      const ids = await options.taxonomies.listContentIds(termId, { limit: ID_BATCH, offset });
      const batch = await Promise.all(ids.map((id) => options.content.get(id)));
      if (batch.some((item) => item?.status === 'published')) return true;
      if (ids.length < ID_BATCH) break;
    }
    return false;
  }

  function paging(basePath: string, page: number, pages: number) {
    const at = (n: number) => (n <= 1 ? basePath : `${basePath}/page/${n}`);
    return {
      ...(page > 1 ? { prevUrl: at(page - 1) } : {}),
      ...(page < pages ? { nextUrl: at(page + 1) } : {}),
    };
  }

  async function termArchive(address: ArchiveAddress): Promise<ArchiveResult> {
    const taxonomy = options.taxonomies.getTaxonomy(address.segment);
    if (!taxonomy) return { kind: 'none' };
    const term = await options.taxonomies.getTermBySlug(taxonomy.name, address.slug);
    // An unknown term of a custom taxonomy may be a normal page at the same path: let the
    // content resolver decide. `category` and `tag` are always archives.
    if (!term) return taxonomy.builtin ? { kind: 'not_found' } : { kind: 'none' };
    const size = await perPage();
    const all = await termItems(term.id);
    const pages = Math.max(1, Math.ceil(all.length / size));
    if (address.page > pages) return { kind: 'not_found' };
    const basePath = termPath(taxonomy.name, term.slug);
    const slice = all.slice((address.page - 1) * size, address.page * size);
    return {
      kind: 'archive',
      target: { kind: 'taxonomy', taxonomy: taxonomy.name },
      basePath,
      data: {
        kind: 'taxonomy',
        taxonomy: taxonomy.name,
        taxonomyLabel: taxonomy.label,
        title: term.name,
        ...(term.description ? { description: term.description } : {}),
        term: { id: term.id, name: term.name, slug: term.slug },
        total: all.length,
        page: address.page,
        pages,
        posts: await withUrls(slice),
        ...paging(basePath, address.page, pages),
      },
    };
  }

  async function authorArchive(address: ArchiveAddress): Promise<ArchiveResult> {
    if (!(await authorsOn())) return { kind: 'not_found' };
    const list = await authors();
    const wanted = address.slug.toLowerCase();
    const match =
      list.find((entry) => String(entry.user.id) === wanted && /^\d+$/.test(wanted)) ??
      list.find((entry) => entry.slug === wanted);
    if (!match) return { kind: 'not_found' };
    const size = await perPage();
    const filter = { status: 'published' as const, authorId: match.user.id };
    let total = 0;
    for (const type of authorTypes) total += await options.content.count({ ...filter, type });
    const pages = Math.max(1, Math.ceil(total / size));
    if (address.page > pages) return { kind: 'not_found' };
    const offset = (address.page - 1) * size;
    let slice: Content[];
    if (authorTypes.length === 1) {
      slice = await options.content.list({
        ...filter,
        type: authorTypes[0]!,
        orderBy: 'publishedAt',
        direction: 'desc',
        limit: size,
        offset,
      });
    } else {
      // Several types: merge their newest items and cut the page out.
      const merged: Content[] = [];
      for (const type of authorTypes) {
        merged.push(
          ...(await options.content.list({
            ...filter,
            type,
            orderBy: 'publishedAt',
            direction: 'desc',
            limit: Math.min(MAX_ARCHIVES_PER_PAGE, offset + size),
          })),
        );
      }
      slice = merged.sort(newestFirst).slice(offset, offset + size);
    }
    const basePath = authorPath(match.slug);
    return {
      kind: 'archive',
      target: { kind: 'author' },
      basePath,
      data: {
        kind: 'author',
        // Display name and id only: the email never leaves the users service's callers here.
        title: match.user.displayName,
        author: { id: match.user.id, name: match.user.displayName },
        total,
        page: address.page,
        pages,
        posts: await withUrls(slice),
        ...paging(basePath, address.page, pages),
      },
    };
  }

  return {
    async resolve(path) {
      const address = parseArchivePath(path);
      if (!address) return { kind: 'none' };
      if (address.segment === 'author') return authorArchive(address);
      return termArchive(address);
    },

    async sitemapPaths() {
      const paths: string[] = [];
      for (const taxonomy of options.taxonomies.listTaxonomies()) {
        const counts = await options.taxonomies.termCounts(taxonomy.name);
        for (const term of await options.taxonomies.listTerms(taxonomy.name)) {
          if (paths.length >= ARCHIVE_SITEMAP_MAX) return paths;
          if ((counts.get(term.id) ?? 0) === 0) continue;
          if (await termHasPublished(term.id)) paths.push(termPath(taxonomy.name, term.slug));
        }
      }
      if (await authorsOn()) {
        for (const { user, slug } of await authors()) {
          if (paths.length >= ARCHIVE_SITEMAP_MAX) break;
          let count = 0;
          for (const type of authorTypes) {
            count += await options.content.count({
              type,
              status: 'published',
              authorId: user.id,
            });
          }
          if (count > 0) paths.push(authorPath(slug));
        }
      }
      return paths;
    },

    async byline(content) {
      const out: { terms?: TermLink[]; author?: AuthorLink } = {};
      try {
        const terms = await options.taxonomies.getContentTerms(content.id);
        if (terms.length > 0) {
          out.terms = terms.flatMap((term) => {
            const taxonomy = options.taxonomies.getTaxonomy(term.taxonomy);
            if (!taxonomy) return [];
            return [
              {
                taxonomy: taxonomy.name,
                taxonomyLabel: taxonomy.label,
                name: term.name,
                slug: term.slug,
                url: termPath(taxonomy.name, term.slug),
              },
            ];
          });
        }
      } catch {
        // Links to terms are optional.
      }
      try {
        if (content.authorId !== null) {
          const entry = (await authors()).find((a) => a.user.id === content.authorId);
          if (entry) {
            out.author = {
              id: entry.user.id,
              name: entry.user.displayName,
              ...((await authorsOn()) ? { url: authorPath(entry.slug) } : {}),
            };
          }
        }
      } catch {
        // The byline is optional.
      }
      return out;
    },
  };
}

/** SEO tags for an archive page: its own title and description, and the page's address as canonical. */
export function archiveMeta(meta: MetaTags, data: ArchivePageData, siteName: string): MetaTags {
  const description =
    data.description ??
    (data.kind === 'author'
      ? `Posts by ${data.title} on ${siteName}.`
      : `Posts filed under ${data.title} on ${siteName}.`);
  const suffix = data.page > 1 ? ` (page ${data.page})` : '';
  return {
    ...meta,
    description: description.length > 300 ? `${description.slice(0, 299)}…` : description,
    og: {
      ...meta.og,
      title: `${data.title}${suffix}`,
      description: description.length > 300 ? `${description.slice(0, 299)}…` : description,
      type: 'website',
    },
  };
}

function esc(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

/** Plain page used when there is no active theme (or its template fails). */
export function builtinArchivePage(siteName: string, data: ArchivePageData): string {
  const items = data.posts
    .map(({ content, url }) => `<li><a href="${esc(url)}">${esc(content.title)}</a></li>`)
    .join('');
  const nav = [
    data.prevUrl ? `<a href="${esc(data.prevUrl)}" rel="prev">Newer</a>` : '',
    data.nextUrl ? `<a href="${esc(data.nextUrl)}" rel="next">Older</a>` : '',
  ].join(' ');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(data.title)} | ${esc(siteName)}</title>
  </head>
  <body>
    <h1>${esc(data.title)}</h1>
    ${items ? `<ul>${items}</ul>` : '<p>Nothing here yet.</p>'}
    ${nav ? `<nav>${nav}</nav>` : ''}
  </body>
</html>`;
}
