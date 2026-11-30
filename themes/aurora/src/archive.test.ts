import type { ArchivePageData, TemplateProps } from '@nodepress/core';
import { describe, expect, it } from 'vitest';
import Archive from './archive.js';
import Single from './single.js';

type Item = NonNullable<TemplateProps['content']>;
const theme = { name: 'aurora', version: '0.1.0', assetsUrl: '/themes/aurora/assets' };
const base: TemplateProps = { siteName: 'My <Site>', path: '/category/news', status: 200, theme };
const post = (title: string): Item =>
  ({ title, excerpt: 'Short <i>text</i>', publishedAt: new Date('2026-03-04T10:00:00Z') }) as Item;

async function render(node: unknown): Promise<string> {
  return String(await (node as { toString(): string | Promise<string> }).toString());
}

const defaults: ArchivePageData = {
  kind: 'taxonomy',
  taxonomy: 'category',
  taxonomyLabel: 'Categories',
  title: 'News & Views',
  description: 'All the <news>',
  total: 3,
  page: 1,
  pages: 2,
  posts: [{ content: post('First'), url: '/blog/first' }],
  nextUrl: '/category/news/page/2',
};

type DataOverrides = { [K in keyof ArchivePageData]?: ArchivePageData[K] | undefined };

// `undefined` in an override removes the key (the project uses exactOptionalPropertyTypes).
const data = (extra: DataOverrides = {}): ArchivePageData => {
  const merged: Record<string, unknown> = {
    ...defaults,
    ...extra,
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged as unknown as ArchivePageData;
};

describe('Aurora archive template', () => {
  it('draws the term, its posts and paging inside the page frame, escaping text', async () => {
    const html = await render(Archive({ ...base, archive: data() }));
    expect(html).toContain('<h1>News &amp; Views</h1>');
    expect(html).toContain('Categories');
    expect(html).toContain('All the &lt;news&gt;');
    expect(html).toContain('<a href="/blog/first">First</a>');
    expect(html).toContain('Short &lt;i&gt;text&lt;/i&gt;');
    expect(html.match(/<main /g)).toHaveLength(1);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('<nav class="np-aurora-pager" aria-label="Pages">');
    expect(html).toContain('<a href="/category/news/page/2" rel="next">');
    expect(html).not.toContain('rel="prev"');
    expect(html).toContain('Page 1 of 2');
  });

  it('links to the previous page and omits paging when there is one page', async () => {
    const second = await render(
      Archive({ ...base, archive: data({ page: 2, prevUrl: '/category/news' }) }),
    );
    expect(second).toContain('<a href="/category/news" rel="prev">');
    const single = await render(
      Archive({ ...base, archive: data({ pages: 1, nextUrl: undefined }) }),
    );
    expect(single).not.toContain('np-aurora-pager');
  });

  it('shows the author by display name and says when there are no posts', async () => {
    const html = await render(
      Archive({
        ...base,
        path: '/author/ada',
        archive: data({
          kind: 'author',
          title: 'Ada Lovelace',
          author: { id: 1, name: 'Ada Lovelace' },
          posts: [],
          pages: 1,
          nextUrl: undefined,
        }),
      }),
    );
    expect(html).toContain('<h1>Ada Lovelace</h1>');
    expect(html).toContain('Author');
    expect(html).toContain('No posts yet.');
    expect(html).not.toContain('@');
  });

  it('does not fail without archive data', async () => {
    expect(await render(Archive(base))).toContain('Nothing to show here.');
  });
});

describe('Aurora single page links', () => {
  it('links the byline to the author archive and lists the post’s terms', async () => {
    const html = await render(
      Single({
        ...base,
        path: '/blog/hi',
        content: post('Hi'),
        author: { id: 1, name: 'Ada <L>', url: '/author/ada' },
        terms: [
          {
            taxonomy: 'category',
            taxonomyLabel: 'Categories',
            name: 'News',
            slug: 'news',
            url: '/category/news',
          },
        ],
      }),
    );
    expect(html).toContain('By <a href="/author/ada">Ada &lt;L&gt;</a>');
    expect(html).toContain('<ul class="np-aurora-terms" aria-label="Filed under">');
    expect(html).toContain('<a href="/category/news">News</a>');
  });

  it('shows the author name without a link when author archives are off, and nothing without terms', async () => {
    const html = await render(
      Single({ ...base, content: post('Hi'), author: { id: 1, name: 'Ada' } }),
    );
    expect(html).toContain('By Ada');
    expect(html).not.toContain('/author/');
    expect(html).not.toContain('np-aurora-terms');
  });
});
