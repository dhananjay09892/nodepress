# Draft preview links

An editor can look at a draft, scheduled or private item on the real front end before it is public.

## How it works

- `POST /api/v1/content/:type/:id/preview-link` (needs the edit capability for that item, like saving it; anyone else gets a 404) returns `{ "url": "/np/preview/post/7?token=...", "expiresAt": "..." }`.
- The token is `<expiry>.<HMAC-SHA256>` over the content type, item id, the item's `updatedAt` and the expiry, keyed with the server secret. It is recomputed on every request and compared with `timingSafeEqual`; nothing is stored.
- Because the revision timestamp is part of the token, saving the item ends all older links. The admin's **Preview** button asks for a fresh link each click and opens it in a new tab (the last saved version, not unsaved edits).
- Links last 24 hours by default (`draftPreview.ttlSeconds` in `createApp`, clamped to 1 minute .. 7 days).
- The page `/np/preview/:type/:id?token=...` is drawn by the active theme like the public page. A valid response carries `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`, and never touches the page cache (`/np/preview` is a skipped prefix). An invalid, expired, mismatched or tampered token falls through to the normal 404.

## Configuration

`PREVIEW_SECRET` (32+ characters) signs the links. Without it a random secret is made at start-up, so links stop working after a restart. The option is `draftPreview: { secret, ttlSeconds? }` on `createApp`; the feature needs `auth`, `content` and `permalinks`.

Code: `apps/server/src/preview-token.ts` (sign and verify, no dependencies), `apps/server/src/draft-preview.ts` (routes and lookup).
