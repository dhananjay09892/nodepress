import type { TemplateProps } from '@nodepress/core';
import { PostDate } from './date.js';
import { Layout } from './layout.js';

/**
 * The search results page. The search form itself is in the header (see `SearchForm`), so the
 * page shows the heading, the matches with a short snippet, a no-results message and paging.
 */
export default function Search(page: TemplateProps) {
  const search = page.search;
  const query = search?.query ?? '';
  const results = search?.results ?? [];
  const prevUrl = search?.prevUrl;
  const nextUrl = search?.nextUrl;
  const title = query === '' ? 'Search' : `Search results for “${query}”`;
  return (
    <Layout page={page} title={title}>
      <section class="np-aurora-article" aria-labelledby="np-aurora-search-title">
        <h1 id="np-aurora-search-title">{title}</h1>
        {query === '' ? (
          <p>Type a word or phrase in the search box to find posts and pages.</p>
        ) : results.length === 0 ? (
          <p role="status">
            No results found for “{query}”. Try different or fewer words, or{' '}
            <a href="/">go back to the home page</a>.
          </p>
        ) : (
          <>
            <p role="status">
              {search?.total === 1 ? '1 result' : `${search?.total ?? results.length} results`}
              {(search?.pages ?? 1) > 1 ? ` (page ${search?.page} of ${search?.pages})` : ''}
            </p>
            <ol class="np-aurora-results">
              {results.map(({ content, url, snippet }) => (
                <li>
                  <article>
                    <h2>
                      <a href={url}>{content.title}</a>
                    </h2>
                    <PostDate date={content.publishedAt} />
                    {snippet ? <p>{snippet}</p> : null}
                  </article>
                </li>
              ))}
            </ol>
          </>
        )}
        {prevUrl || nextUrl ? (
          <nav class="np-aurora-pager" aria-label="Search results pages">
            {prevUrl ? (
              <a rel="prev" href={prevUrl}>
                Previous results
              </a>
            ) : (
              <span />
            )}
            {nextUrl ? (
              <a rel="next" href={nextUrl}>
                More results
              </a>
            ) : null}
          </nav>
        ) : null}
      </section>
    </Layout>
  );
}
