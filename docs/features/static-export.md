# Static export

`nodepress build --static --out <dir>` writes the public site as plain files, ready for any static host.

```bash
pnpm build
SITE_URL=https://example.com node packages/cli/dist/bin.js build --static --out dist-site
```

Run it from the NodePress folder with the same environment as the server (`DATABASE_URL`, `THEME`, `MEDIA_DIR`, `SITE_NAME`, …). `--database-url` and `--site-url` override the two variables. `SITE_URL` is required, so that canonical links, the sitemap and the feed have the right addresses.

The command starts the site in process: it opens no port and runs no background jobs. Like a normal start it applies pending database migrations and publishes scheduled posts that are due.

## What is written

- The front page, every published post, page and custom-type item, and every archive with its `page/2`, `page/3`, …
- `sitemap.xml`, `feed.xml` and `404.html`.
- Theme assets, stylesheets, scripts and the uploads that pages link to. Files in an S3 bucket with a public address stay there.
- `about` becomes `about/index.html`.

Internal links are followed, so a page reached only by a link is included. Drafts are not: the export sees what an anonymous visitor sees. Nothing under `/admin`, `/api`, `/search`, `/np/preview` or `/install` is requested or written.

## The report

The command prints:

- **Will not work on a static host**: the contact form, search, other forms, links with a query string and scripts from the API (such as the analytics beacon), each with the pages that use them. The pages are written unchanged, so turn those parts off before exporting if they should not appear.
- **Redirects**: a linked address that redirects becomes a small page that forwards the visitor. A redirect rule for an address that nothing links to is not exported; set those up at the static host.
- **Broken internal links**, with the pages they are on.
- **Failed**: pages that answered with an error. The exit code is then 1.

## Exporting again

The output folder must be empty or come from an earlier export. The list of written files is kept in `.nodepress-export.json`; a later successful run removes the files that are no longer part of the site and leaves other files (a `CNAME`, a `.git` folder) alone.

## Limits

- The site must live at the root of its domain: a path in `SITE_URL` is ignored.
- At most 20,000 requests in one run.
