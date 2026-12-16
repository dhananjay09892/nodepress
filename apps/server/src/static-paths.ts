import type { Content, ContentService, PermalinkService } from '@nodepress/core';
import type { Archives } from './archives.js';

const BATCH = 100;

export interface StaticPathsOptions {
  content: Pick<ContentService, 'list'>;
  /** Names of the content types whose published items have pages. */
  types: string[];
  permalinks: Pick<PermalinkService, 'pathFor'>;
  archives?: Pick<Archives, 'sitemapPaths'>;
}

/**
 * Where a static export starts: the front page, the sitemap, the feed, every published item and
 * every archive with content. Anything else is found by following links.
 */
export async function collectStaticPaths(
  options: StaticPathsOptions,
): Promise<{ paths: string[]; pagedPaths: string[] }> {
  const paths = ['/', '/sitemap.xml', '/feed.xml'];
  for (const type of options.types) {
    for (let offset = 0; ; offset += BATCH) {
      const items: Content[] = await options.content.list({
        type,
        status: 'published',
        orderBy: 'id',
        direction: 'asc',
        limit: BATCH,
        offset,
      });
      for (const item of items) paths.push(await options.permalinks.pathFor(item));
      if (items.length < BATCH) break;
    }
  }
  return { paths, pagedPaths: (await options.archives?.sitemapPaths()) ?? [] };
}
