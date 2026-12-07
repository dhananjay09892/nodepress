# Typed client (`@nodepress/client`)

`packages/client` is a typed client for the `/api/v1` REST API, for headless front ends (Next.js, Astro, SvelteKit). It has no runtime dependencies and uses only `fetch`; it runs in Node, browsers and edge runtimes. A guide with an Astro example is in `apps/docs` (`guides/headless`).

## API

- `createClient({ baseUrl, token?, fetch?, headers? })`. `token` is a string or a (possibly async) function; it is sent as `Authorization: Bearer`. `fetch` defaults to the global one.
- `client.content<TMeta>(type)`: `list`, `get`, `getBySlug`, `all` (async iterator over pages), `create`, `update`, `remove`. List queries take `status`, `author`, `slug`, `q`, `sort`, `limit`, `offset` and `fields`; with `fields` the result type is narrowed to the selected fields.
- `client.contentTypes()`, `client.terms(taxonomy)`, `client.media.list()` / `.get(id)`, `client.mediaUrl(media, variant?)`.
- `client.publicReadEnabled(type?)`: whether anonymous reads work (the `api_public_read` setting), probed without the token.
- `client.openapi()` and `generateTypes(document)`: TypeScript interfaces for the custom fields of each content type, generated from `/api/v1/openapi.json`.
- Every failure is a `NodePressError` (`status`, `code`, `message`, `issues`); status 0 means no response.

## Security notes

Tokens belong on the server. The client never stores a token, sends none for `openapi()` and `publicReadEnabled()`, and encodes types and ids in paths (ids must be positive integers). `generateTypes` output cannot break out of its comments.

## Not built yet

- Typed access to plugin routes and to menus, widgets and settings endpoints.
- Publishing to npm (see N88).
