# Category, tag and author archives

Enabled by the `archives` option of `createApp` (needs `permalinks`; `main.ts` turns it on).

## Routes

| Path                            | Shows                                                |
| ------------------------------- | ---------------------------------------------------- |
| `/category/:slug`, `/tag/:slug` | published items with that term, newest first         |
| `/<taxonomy>/:slug`             | the same for a registered custom taxonomy            |
| `/author/:id-or-name`           | published posts of one author, newest first          |
| any of these plus `/page/N`     | page N (`posts_per_page` items per page, default 10) |

- A category includes items filed under its child categories.
- Only `published` items are listed. Drafts, scheduled, private and trashed items never appear.
- An unknown category, tag or author, or a page past the last one, is the normal 404 page. An unknown term of a custom taxonomy falls through to the content resolver, so a page at the same path still works.
- A known term with no published items is a 200 page that says there is nothing yet.
- An author is addressed by id or by the slug of the display name (`Ada Lovelace` is `/author/ada-lovelace`). Two people with the same name, or a name with no letters or digits, are addressed by id only.
- A term archive asks the store for one page of the term's published items (and its descendants'), newest first, with the total (`TaxonomyService.listPublishedContent`); the page and the count are cut in SQL, so a large term costs the same as a small one. The sitemap uses `termsWithPublishedContent`.

## Author archives and privacy

Author pages show the display name and id only. The email, role and every other user field never reach a template (`ArchivePageData.author` is `{ id, name }`). The `author_archives` setting (default on, `PATCH /api/v1/settings`) turns them off (Settings → Reading in the admin has the switch, and a backup restores it): `/author/...` is then a 404, the sitemap drops the authors and bylines show the name without a link.

## Templates

Term archives try `taxonomy-{name}-{slug}` → `taxonomy-{name}` → `taxonomy` → `archive` → `index` (for example `taxonomy-category`). Author archives try `author` → `archive` → `index`. The `template:resolve` filter can change both lists. Templates receive `archive` (`ArchivePageData`: `title`, `description`, `term` or `author`, `total`, `page`, `pages`, `posts` with their URLs, `prevUrl`, `nextUrl`).

Single pages also receive `terms` (links to the item's categories, tags and other terms) and `author` (`{ id, name, url? }`).

Aurora ships one `archive` template for all of them, a pager, term chips and a byline link on single posts. Without an active theme, or if a template throws, a plain built-in page is shown.

## SEO

Each archive page has a canonical URL (its own path, including `/page/N`), a description (the term's description, else "Posts filed under ..." or "Posts by ...") and Open Graph tags, and goes through the `meta:tags` filter like any other page. `/sitemap.xml` lists every term and author that has published content (first page only, up to 2000).
