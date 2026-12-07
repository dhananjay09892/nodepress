import { describe, expect, it } from 'vitest';
import { createClient, isNodePressError, NodePressError } from './index.js';
import type { FetchLike } from './index.js';

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function fake(
  respond: (seen: Seen, n: number) => { status?: number; body?: unknown; raw?: string },
): { fetch: FetchLike; calls: Seen[] } {
  const calls: Seen[] = [];
  const fetch: FetchLike = async (url, init) => {
    const seen: Seen = {
      url,
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: init?.body,
    };
    calls.push(seen);
    const r = respond(seen, calls.length - 1);
    const status = r.status ?? 200;
    const text = r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => text,
    };
  };
  return { fetch, calls };
}

const item = (id: number) => ({ id, type: 'post', title: `Post ${id}`, slug: `post-${id}` });

describe('createClient', () => {
  it('needs an absolute http(s) base URL', () => {
    const { fetch } = fake(() => ({}));
    expect(() => createClient({ baseUrl: '/api', fetch })).toThrow(TypeError);
    expect(() => createClient({ baseUrl: 'ftp://example.com', fetch })).toThrow(TypeError);
  });

  it('trims trailing slashes from the base URL', async () => {
    const { fetch, calls } = fake(() => ({ body: { types: [] } }));
    const client = createClient({ baseUrl: 'https://example.com/cms//', fetch });
    expect(client.baseUrl).toBe('https://example.com/cms');
    await client.contentTypes();
    expect(calls[0]?.url).toBe('https://example.com/cms/api/v1/content-types');
  });
});

describe('list', () => {
  it('builds the query string and returns the page', async () => {
    const page = { items: [item(1)], total: 1, limit: 5, offset: 10 };
    const { fetch, calls } = fake(() => ({ body: page }));
    const client = createClient({ baseUrl: 'https://example.com', fetch });
    const result = await client.content('post').list({
      status: ['draft', 'published'],
      author: 'me',
      q: 'hello world',
      sort: '-publishedAt',
      limit: 5,
      offset: 10,
      fields: ['id', 'title'],
    });
    expect(result).toEqual(page);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/api/v1/content/post');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      status: 'draft,published',
      author: 'me',
      q: 'hello world',
      sort: '-publishedAt',
      limit: '5',
      offset: '10',
      fields: 'id,title',
    });
  });

  it('sends no query string without a query, and no credentials without a token', async () => {
    const { fetch, calls } = fake(() => ({ body: { items: [], total: 0, limit: 20, offset: 0 } }));
    await createClient({ baseUrl: 'https://example.com', fetch }).content('post').list();
    expect(calls[0]?.url).toBe('https://example.com/api/v1/content/post');
    expect(calls[0]?.headers.Authorization).toBeUndefined();
    expect(calls[0]?.headers.Accept).toBe('application/json');
  });

  it('encodes the content type in the path', async () => {
    const { fetch, calls } = fake(() => ({ body: { items: [], total: 0, limit: 20, offset: 0 } }));
    await createClient({ baseUrl: 'https://example.com', fetch }).content('a/b c').list();
    expect(new URL(calls[0]!.url).pathname).toBe('/api/v1/content/a%2Fb%20c');
  });

  it('passes the abort signal on', async () => {
    let signal: AbortSignal | undefined;
    const fetch: FetchLike = async (_url, init) => {
      signal = init?.signal;
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
    };
    const controller = new AbortController();
    await createClient({ baseUrl: 'https://example.com', fetch })
      .content('post')
      .list({ signal: controller.signal });
    expect(signal).toBe(controller.signal);
  });
});

describe('get and getBySlug', () => {
  it('gets one item by id with field selection', async () => {
    const { fetch, calls } = fake(() => ({ body: item(7) }));
    const client = createClient({ baseUrl: 'https://example.com', fetch });
    expect(await client.content('post').get(7, { fields: ['id', 'slug'] })).toEqual(item(7));
    expect(calls[0]?.url).toBe('https://example.com/api/v1/content/post/7?fields=id%2Cslug');
  });

  it('refuses ids that are not positive integers before sending anything', async () => {
    const { fetch, calls } = fake(() => ({ body: item(1) }));
    const posts = createClient({ baseUrl: 'https://example.com', fetch }).content('post');
    await expect(posts.get(0)).rejects.toThrow(TypeError);
    await expect(posts.get(1.5)).rejects.toThrow(TypeError);
    await expect(posts.get(Number.NaN)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('finds an item by slug, or null', async () => {
    const { fetch, calls } = fake((_seen, n) => ({
      body: { items: n === 0 ? [item(3)] : [], total: n === 0 ? 1 : 0, limit: 1, offset: 0 },
    }));
    const posts = createClient({ baseUrl: 'https://example.com', fetch }).content('post');
    expect(await posts.getBySlug('post-3')).toEqual(item(3));
    expect(await posts.getBySlug('nope', { status: 'published' })).toBeNull();
    const url = new URL(calls[1]!.url);
    expect(url.searchParams.get('slug')).toBe('nope');
    expect(url.searchParams.get('limit')).toBe('1');
    expect(url.searchParams.get('status')).toBe('published');
  });
});

describe('pagination with all()', () => {
  it('follows offsets until the total is reached', async () => {
    const all = [1, 2, 3, 4, 5].map(item);
    const { fetch, calls } = fake((seen) => {
      const url = new URL(seen.url);
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      return { body: { items: all.slice(offset, offset + limit), total: 5, limit, offset } };
    });
    const posts = createClient({ baseUrl: 'https://example.com', fetch }).content('post');
    const ids: number[] = [];
    for await (const post of posts.all({ limit: 2, sort: 'id' })) ids.push(post.id);
    expect(ids).toEqual([1, 2, 3, 4, 5]);
    expect(calls.map((c) => new URL(c.url).searchParams.get('offset'))).toEqual(['0', '2', '4']);
  });

  it('stops on an empty page even when the total is larger', async () => {
    const { fetch, calls } = fake(() => ({
      body: { items: [], total: 99, limit: 100, offset: 0 },
    }));
    const posts = createClient({ baseUrl: 'https://example.com', fetch }).content('post');
    const seen = [];
    for await (const post of posts.all()) seen.push(post);
    expect(seen).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).searchParams.get('limit')).toBe('100');
  });
});

describe('the token', () => {
  it('sends a static token as a Bearer header', async () => {
    const { fetch, calls } = fake(() => ({ body: { types: [] } }));
    await createClient({
      baseUrl: 'https://example.com',
      token: 'np_secret',
      fetch,
    }).contentTypes();
    expect(calls[0]?.headers.Authorization).toBe('Bearer np_secret');
  });

  it('asks a token function on every request', async () => {
    const { fetch, calls } = fake(() => ({ body: { types: [] } }));
    let n = 0;
    const client = createClient({
      baseUrl: 'https://example.com',
      token: async () => `t${++n}`,
      fetch,
    });
    await client.contentTypes();
    await client.contentTypes();
    expect(calls.map((c) => c.headers.Authorization)).toEqual(['Bearer t1', 'Bearer t2']);
  });

  it('sends no header when the function returns nothing', async () => {
    const { fetch, calls } = fake(() => ({ body: { types: [] } }));
    await createClient({
      baseUrl: 'https://example.com',
      token: () => undefined,
      fetch,
    }).contentTypes();
    expect(calls[0]?.headers.Authorization).toBeUndefined();
  });

  it('adds custom headers', async () => {
    const { fetch, calls } = fake(() => ({ body: { types: [] } }));
    await createClient({
      baseUrl: 'https://example.com',
      headers: { 'X-Site': 'blog' },
      fetch,
    }).contentTypes();
    expect(calls[0]?.headers['X-Site']).toBe('blog');
  });
});

describe('errors', () => {
  it('turns an error body into a NodePressError', async () => {
    const { fetch } = fake(() => ({ status: 404, body: { error: 'not_found' } }));
    const error = await createClient({ baseUrl: 'https://example.com', fetch })
      .content('post')
      .get(9)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NodePressError);
    expect(isNodePressError(error)).toBe(true);
    const e = error as NodePressError;
    expect(e.status).toBe(404);
    expect(e.code).toBe('not_found');
    expect(e.isNotFound).toBe(true);
    expect(e.isAuthError).toBe(false);
    expect(e.name).toBe('NodePressError');
  });

  it('keeps the message and the field paths of a rejected write', async () => {
    const issues = [{ path: 'links[2].url', message: 'must be text' }];
    const { fetch } = fake(() => ({
      status: 400,
      body: { error: 'invalid_request', message: 'meta: links[2].url: must be text', issues },
    }));
    const e = (await createClient({ baseUrl: 'https://example.com', token: 't', fetch })
      .content('post')
      .create({ title: 'x' })
      .catch((err: unknown) => err)) as NodePressError;
    expect(e.code).toBe('invalid_request');
    expect(e.message).toBe('meta: links[2].url: must be text');
    expect(e.issues).toEqual(issues);
  });

  it('flags 401 and 403 as auth errors', async () => {
    for (const status of [401, 403]) {
      const { fetch } = fake(() => ({ status, body: { error: 'unauthorized' } }));
      const e = (await createClient({ baseUrl: 'https://example.com', fetch })
        .contentTypes()
        .catch((err: unknown) => err)) as NodePressError;
      expect(e.isAuthError).toBe(true);
    }
  });

  it('copes with error responses that are not JSON', async () => {
    const { fetch } = fake(() => ({ status: 502, raw: '<html>Bad gateway</html>' }));
    const e = (await createClient({ baseUrl: 'https://example.com', fetch })
      .contentTypes()
      .catch((err: unknown) => err)) as NodePressError;
    expect(e.status).toBe(502);
    expect(e.code).toBe('http_502');
  });

  it('rejects a success response that is not JSON', async () => {
    const { fetch } = fake(() => ({ raw: 'oops' }));
    const e = (await createClient({ baseUrl: 'https://example.com', fetch })
      .contentTypes()
      .catch((err: unknown) => err)) as NodePressError;
    expect(e.code).toBe('invalid_response');
  });

  it('reports network failures with status 0 and the cause', async () => {
    const cause = new Error('connect ECONNREFUSED');
    const fetch: FetchLike = async () => {
      throw cause;
    };
    const e = (await createClient({ baseUrl: 'https://example.com', fetch })
      .contentTypes()
      .catch((err: unknown) => err)) as NodePressError;
    expect(e.status).toBe(0);
    expect(e.code).toBe('network_error');
    expect(e.cause).toBe(cause);
  });
});

describe('writes', () => {
  it('creates, updates and trashes items', async () => {
    const { fetch, calls } = fake((seen) =>
      seen.method === 'DELETE'
        ? { body: item(4) }
        : { status: seen.method === 'POST' ? 201 : 200, body: item(4) },
    );
    const posts = createClient({ baseUrl: 'https://example.com', token: 't', fetch }).content<{
      subtitle: string;
    }>('post');
    await posts.create({ title: 'New', status: 'draft', meta: { subtitle: 'Hi' } });
    await posts.update(4, { meta: { subtitle: null } });
    await posts.remove(4);
    expect(
      calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`),
    ).toEqual([
      'POST /api/v1/content/post',
      'PATCH /api/v1/content/post/4',
      'DELETE /api/v1/content/post/4',
    ]);
    expect(calls[0]?.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      title: 'New',
      status: 'draft',
      meta: { subtitle: 'Hi' },
    });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ meta: { subtitle: null } });
    expect(calls[2]?.body).toBeUndefined();
  });

  it('removes permanently with force and returns null on 204', async () => {
    const { fetch, calls } = fake(() => ({ status: 204 }));
    const result = await createClient({ baseUrl: 'https://example.com', token: 't', fetch })
      .content('post')
      .remove(4, { force: true });
    expect(result).toBeNull();
    expect(calls[0]?.url).toBe('https://example.com/api/v1/content/post/4?force=true');
  });
});

describe('terms, media and the OpenAPI document', () => {
  it('reads the terms of a taxonomy', async () => {
    const body = {
      taxonomy: { name: 'category', label: 'Categories', hierarchical: true, contentTypes: null },
      terms: [{ id: 1, name: 'News', slug: 'news', parentId: null }],
    };
    const { fetch, calls } = fake(() => ({ body }));
    const result = await createClient({ baseUrl: 'https://example.com', token: 't', fetch }).terms(
      'category',
    );
    expect(result).toEqual(body);
    expect(calls[0]?.url).toBe('https://example.com/api/v1/taxonomies/category/terms');
  });

  it('lists and gets media', async () => {
    const media = { id: 2, url: '/uploads/a.jpg', variants: {} };
    const { fetch, calls } = fake((seen) =>
      seen.url.endsWith('/2') ? { body: { media } } : { body: { media: [media] } },
    );
    const client = createClient({ baseUrl: 'https://example.com', token: 't', fetch });
    expect(await client.media.list({ limit: 10, offset: 20 })).toEqual([media]);
    expect(await client.media.get(2)).toEqual(media);
    expect(calls[0]?.url).toBe('https://example.com/api/v1/media?limit=10&offset=20');
  });

  it('turns media paths into absolute URLs, preferring a variant', () => {
    const { fetch } = fake(() => ({}));
    const client = createClient({ baseUrl: 'https://cms.example.com/', fetch });
    const media = {
      url: '/uploads/a.jpg',
      variants: { thumbnail: '/uploads/a-thumb.jpg', large: 'https://cdn.example.com/a-large.jpg' },
    };
    expect(client.mediaUrl(media)).toBe('https://cms.example.com/uploads/a.jpg');
    expect(client.mediaUrl(media, 'thumbnail')).toBe('https://cms.example.com/uploads/a-thumb.jpg');
    expect(client.mediaUrl(media, 'large')).toBe('https://cdn.example.com/a-large.jpg');
    expect(client.mediaUrl(media, 'missing')).toBe('https://cms.example.com/uploads/a.jpg');
    expect(client.mediaUrl('uploads/b.png')).toBe('https://cms.example.com/uploads/b.png');
    expect(client.mediaUrl('//cdn.example.com/c.png')).toBe('//cdn.example.com/c.png');
  });

  it('fetches the OpenAPI document without the token', async () => {
    const doc = { openapi: '3.1.0', info: { title: 't', version: '1' }, paths: {} };
    const { fetch, calls } = fake(() => ({ body: doc }));
    const client = createClient({ baseUrl: 'https://example.com', token: 'secret', fetch });
    expect(await client.openapi()).toEqual(doc);
    expect(calls[0]?.url).toBe('https://example.com/api/v1/openapi.json');
    expect(calls[0]?.headers.Authorization).toBeUndefined();
  });
});

describe('publicReadEnabled', () => {
  const page = { items: [], total: 0, limit: 1, offset: 0 };

  it('is true when anonymous reads work, and ignores the token', async () => {
    const { fetch, calls } = fake(() => ({ body: page }));
    const client = createClient({ baseUrl: 'https://example.com', token: 'secret', fetch });
    expect(await client.publicReadEnabled()).toBe(true);
    expect(calls[0]?.headers.Authorization).toBeUndefined();
    expect(new URL(calls[0]!.url).searchParams.get('limit')).toBe('1');
  });

  it('is false when the site answers 401 or 403', async () => {
    for (const status of [401, 403]) {
      const { fetch } = fake(() => ({ status, body: { error: 'unauthorized' } }));
      expect(
        await createClient({ baseUrl: 'https://example.com', fetch }).publicReadEnabled(),
      ).toBe(false);
    }
  });

  it('rethrows other failures', async () => {
    const { fetch } = fake(() => ({ status: 500, body: { error: 'internal' } }));
    await expect(
      createClient({ baseUrl: 'https://example.com', fetch }).publicReadEnabled(),
    ).rejects.toMatchObject({ status: 500 });
  });
});
