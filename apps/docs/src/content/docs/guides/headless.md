---
title: Use NodePress as a headless CMS
description: Read and write content from Next.js, Astro or SvelteKit with the typed @nodepress/client.
---

`@nodepress/client` is a small typed client for the `/api/v1` REST API. It has no runtime dependencies, uses only `fetch`, and runs in Node, browsers and edge runtimes.

```bash
npm install @nodepress/client
```

## Connect

```ts
import { createClient } from '@nodepress/client';

export const np = createClient({
  baseUrl: 'https://cms.example.com',
  // Needed for drafts, writes, content types, terms and media.
  // A string, or a function that returns one for each request.
  token: process.env.NODEPRESS_TOKEN,
});
```

Create the token on the Profile screen. Keep it on the server: never ship a token to the browser. For a public site, switch on the `api_public_read` setting and leave the token out; anonymous visitors can then read published items. `await np.publicReadEnabled()` tells you whether the site allows it.

## Read content

```ts
const posts = np.content('post');

// A page of items.
const { items, total } = await posts.list({
  status: 'published',
  sort: '-publishedAt',
  limit: 10,
  offset: 0,
  q: 'launch', // the title contains this text
  fields: ['id', 'title', 'slug', 'excerpt'], // only these, and the result type follows
});

const post = await posts.getBySlug('hello-world'); // the item, or null
const same = await posts.get(12); // throws a NodePressError with status 404 if missing

// Every match, one page after the other.
for await (const item of posts.all({ status: 'published' })) {
  console.log(item.title);
}
```

Items carry their `terms` (taxonomy name to terms) and custom fields in `meta`. `np.terms('category')` lists the terms of a taxonomy and needs a token. `np.media.get(id)` and `np.media.list()` read media, and `np.mediaUrl(media, 'medium')` returns an absolute address for a file or one of its variants.

## Write content

```ts
const draft = await posts.create({ title: 'Hello', body: [], status: 'draft' });
await posts.update(draft.id, { status: 'published', meta: { subtitle: null } });
await posts.remove(draft.id); // to the trash; `{ force: true }` deletes for good
```

## Errors

Every failure is a `NodePressError` with `status` (0 when no response arrived), `code` (`not_found`, `unauthorized`, `invalid_request`, `network_error` ...), `message`, and for a rejected write `issues`, the invalid custom fields with their paths.

```ts
import { isNodePressError } from '@nodepress/client';

try {
  await posts.create({ title: '' });
} catch (error) {
  if (isNodePressError(error) && error.status === 400) console.log(error.issues);
  else throw error;
}
```

## Types for your custom fields

The site describes its custom fields in `/api/v1/openapi.json`. Generate TypeScript from it once, and again when the fields change:

```ts
// scripts/np-types.ts
import { writeFile } from 'node:fs/promises';
import { createClient, generateTypes } from '@nodepress/client';

const client = createClient({ baseUrl: 'https://cms.example.com' });
await writeFile('src/nodepress-types.ts', generateTypes(await client.openapi()));
```

Then pass the interface for a content type:

```ts
import type { PostMeta } from './nodepress-types';

const post = await np.content<PostMeta>('post').getBySlug('hello-world');
post?.meta?.subtitle; // string | undefined
```

## Example: an Astro page

```astro
---
// src/pages/blog/[slug].astro
import { np } from '../../nodepress';

export async function getStaticPaths() {
  const paths = [];
  for await (const post of np.content('post').all({ status: 'published', fields: ['slug'] })) {
    paths.push({ params: { slug: post.slug } });
  }
  return paths;
}

const post = await np.content('post').getBySlug(Astro.params.slug!, { status: 'published' });
if (!post) return Astro.redirect('/404');
---

<article>
  <h1>{post.title}</h1>
  <p>{post.excerpt}</p>
</article>
```

In SvelteKit pass the `fetch` of the `load` function (`createClient({ baseUrl, fetch })`); in Next.js the default global `fetch` works, including its caching options through a custom `fetch`.
