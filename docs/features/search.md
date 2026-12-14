# Front-end search

Visitors search the published posts and pages of the site at `GET /search?q=…&page=…`.

## Behaviour

- Matches the title, the excerpt and the plain text of the body (never block type names or attributes), case-insensitively, also for non-ASCII letters. The query is a plain substring (`LIKE` through Drizzle with bound parameters), so `%`, `_` and `\` in the query are matched literally.
- Only `published` items of the searched types (default `post` and `page`; the `search.types` option changes it) are found. Drafts, scheduled, private and trashed items never are, even if a plugin adds them to the results.
- Title matches first, then the rest; newest first within each. 10 per page (`search.perPage`, at most 50), with `prevUrl` and `nextUrl` for the theme. A bad `page` value is read as 1; the highest page is 1000.
- The query is trimmed, whitespace is collapsed, control characters are removed and the text is cut to 100 characters. An empty query shows the form and asks the database nothing.
- Rate limit: 30 searches per client per minute (`search.limiter` replaces the limiter). Over the limit the answer is `429` with `Retry-After`. Behind a reverse proxy set `TRUST_PROXY=true` so clients are told apart by `X-Forwarded-For`.
- Search pages are never stored in the page cache, are sent with `Cache-Control: no-store` and `X-Robots-Tag: noindex, follow`, and their `meta` has `robots: "noindex, follow"` (kept even if a `meta:tags` plugin removes it), no canonical address and no `og:url`.
- `/search` is checked before content permalinks, so a page with the slug `search` is shadowed.

## Themes

The route is drawn by the `search` template (hierarchy `search` → `index`) and receives the usual props plus `search`: `{ query, total, page, pages, results: [{ content, url, snippet }], prevUrl?, nextUrl? }`. `snippet` is plain text (escape it). Without an active theme, or if the template fails, a built-in page is shown.

Aurora has a `<form role="search" action="/search" method="get">` in its header (works without script, the label is visually hidden only) and a results page with the result count, snippets, paging links and a no-results message.

## Plugins

- `search:query` filter: value `{ q, types, page, perPage }`, context `{ path }`. Change the text, the types or the paging; an invalid result is ignored and the text is cleaned again. The status is not part of it: only published items are searched.
- `search:results` filter: value `{ items, total }`, context `{ query }`. Reorder, add or remove matches; items that are not published are dropped afterwards.

Both are typed through `FilterMap` declaration merging; a failing listener is isolated like any other filter.

## Limits and not built yet

- The text is kept in `content.search_text`, written on every save; rows saved before it existed are filled when the database is migrated at start-up.
- From block attributes only image captions, quote citations and button labels are indexed (not image alt text or the attributes of plugin blocks).
- Ranking only tells title matches apart from other matches; no stemming, no phrase or boolean operators, no highlighting.
- The rate limiter is per process (it is in memory).
