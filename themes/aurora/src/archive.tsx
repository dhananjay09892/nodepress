import type { TemplateProps } from '@nodepress/core';
import { PostDate } from './date.js';
import { Layout } from './layout.js';

/**
 * Category, tag, custom taxonomy and author archives (the `taxonomy-{name}`, `taxonomy`, `author`
 * and `archive` templates all end up here). Shows the display name only, never an email.
 */
export default function Archive(page: TemplateProps) {
  const archive = page.archive;
  if (!archive) {
    return (
      <Layout page={page} title={page.siteName}>
        <p>Nothing to show here.</p>
      </Layout>
    );
  }
  const kicker = archive.kind === 'author' ? 'Author' : (archive.taxonomyLabel ?? 'Archive');
  return (
    <Layout page={page} title={archive.title}>
      <header class="np-aurora-archive-head">
        <p class="np-aurora-kicker">{kicker}</p>
        <h1>{archive.title}</h1>
        {archive.description ? <p class="np-aurora-lead">{archive.description}</p> : null}
      </header>
      {archive.posts.length === 0 ? (
        <p>No posts yet.</p>
      ) : (
        <ul class="np-aurora-posts">
          {archive.posts.map(({ content, url }) => (
            <li>
              <article>
                <h2 class="np-aurora-post-title">
                  <a href={url}>{content.title}</a>
                </h2>
                <PostDate date={content.publishedAt} />
                {content.excerpt ? <p>{content.excerpt}</p> : null}
              </article>
            </li>
          ))}
        </ul>
      )}
      {archive.prevUrl || archive.nextUrl ? (
        <nav class="np-aurora-pager" aria-label="Pages">
          {archive.prevUrl ? (
            <a href={archive.prevUrl} rel="prev">
              Newer posts
            </a>
          ) : (
            <span />
          )}
          <span>
            Page {archive.page} of {archive.pages}
          </span>
          {archive.nextUrl ? (
            <a href={archive.nextUrl} rel="next">
              Older posts
            </a>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </Layout>
  );
}
