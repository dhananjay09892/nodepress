import { errorFromResponse, NodePressError } from './errors.js';
import type {
  ContentField,
  ContentInput,
  ContentItem,
  ContentType,
  FetchLike,
  ListQuery,
  Media,
  Page,
  Taxonomy,
  Term,
} from './types.js';

export type TokenSource = string | (() => string | undefined | Promise<string | undefined>);

export interface ClientOptions {
  /** The site address, for example `https://example.com`. A trailing slash is fine. */
  baseUrl: string;
  /** An API token (sent as `Authorization: Bearer`), or a function that returns one per request. */
  token?: TokenSource;
  /** Defaults to the global `fetch`. Frameworks can pass their own, such as SvelteKit's `load` fetch. */
  fetch?: FetchLike;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

/** Fields that were asked for, and only those. */
export type Selected<T, K extends keyof T> = Pick<T, K>;

type Json = unknown;

interface Call {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  /** Send no credentials, whatever the client's token. */
  anonymous?: boolean;
  signal?: AbortSignal | undefined;
}

const API = '/api/v1';

function id(value: number): string {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`id must be a positive integer, got ${String(value)}`);
  }
  return String(value);
}

function listParams(query: ListQuery | undefined): Record<string, string | undefined> {
  if (!query) return {};
  const status = query.status === undefined ? undefined : [query.status].flat().join(',');
  return {
    status,
    author: query.author === undefined ? undefined : String(query.author),
    slug: query.slug,
    q: query.q,
    sort: query.sort,
    limit: query.limit === undefined ? undefined : String(query.limit),
    offset: query.offset === undefined ? undefined : String(query.offset),
    fields: query.fields === undefined ? undefined : query.fields.join(','),
  };
}

/** Reads and writes of one content type. */
export interface ContentApi<TMeta extends object> {
  list<K extends ContentField = ContentField>(
    query?: ListQuery<K> & RequestOptions,
  ): Promise<Page<Selected<ContentItem<TMeta>, K>>>;
  /** One item by id. Throws a `NodePressError` with status 404 when it does not exist. */
  get<K extends ContentField = ContentField>(
    itemId: number,
    options?: { fields?: readonly K[] } & RequestOptions,
  ): Promise<Selected<ContentItem<TMeta>, K>>;
  /** One item by slug, or `null`. */
  getBySlug<K extends ContentField = ContentField>(
    slug: string,
    options?: Pick<ListQuery<K>, 'fields' | 'status'> & RequestOptions,
  ): Promise<Selected<ContentItem<TMeta>, K> | null>;
  /** Every match, one page after the other (100 per request by default). */
  all<K extends ContentField = ContentField>(
    query?: Omit<ListQuery<K>, 'offset'> & RequestOptions,
  ): AsyncGenerator<Selected<ContentItem<TMeta>, K>, void, undefined>;
  create(input: ContentInput<TMeta>, options?: RequestOptions): Promise<ContentItem<TMeta>>;
  update(
    itemId: number,
    input: ContentInput<TMeta>,
    options?: RequestOptions,
  ): Promise<ContentItem<TMeta>>;
  /** Moves the item to the trash; deleting a trashed item (or `force`) removes it for good. */
  remove(
    itemId: number,
    options?: { force?: boolean } & RequestOptions,
  ): Promise<ContentItem<TMeta> | null>;
}

export class NodePressClient {
  readonly baseUrl: string;
  readonly #token: TokenSource | undefined;
  readonly #fetch: FetchLike;
  readonly #headers: Record<string, string>;

  constructor(options: ClientOptions) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch (error) {
      throw new TypeError(`baseUrl must be an absolute URL, got "${options.baseUrl}"`, {
        cause: error,
      });
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new TypeError('baseUrl must start with http:// or https://');
    }
    this.baseUrl = url.origin + url.pathname.replace(/\/+$/, '');
    this.#token = options.token;
    this.#headers = { ...options.headers };
    const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
    const impl = options.fetch ?? globalFetch;
    if (!impl) throw new TypeError('No fetch available: pass the `fetch` option');
    this.#fetch = impl;
  }

  async #request(call: Call): Promise<Json> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(call.query ?? {})) {
      if (value !== undefined) params.set(key, value);
    }
    const search = params.size > 0 ? `?${params.toString()}` : '';
    const headers: Record<string, string> = { Accept: 'application/json', ...this.#headers };
    if (call.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = call.anonymous
      ? undefined
      : typeof this.#token === 'function'
        ? await this.#token()
        : this.#token;
    if (token) headers.Authorization = `Bearer ${token}`;

    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await this.#fetch(`${this.baseUrl}${call.path}${search}`, {
        method: call.method,
        headers,
        ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
        ...(call.signal ? { signal: call.signal } : {}),
      });
    } catch (error) {
      throw new NodePressError(0, 'network_error', `Request failed: ${describe(error)}`, {
        cause: error,
      });
    }

    const text = response.status === 204 ? '' : await response.text();
    let body: Json;
    if (text !== '') {
      try {
        body = JSON.parse(text);
      } catch (error) {
        if (response.ok) {
          throw new NodePressError(
            response.status,
            'invalid_response',
            'The response is not JSON',
            {
              cause: error,
            },
          );
        }
        body = undefined;
      }
    }
    if (!response.ok) throw errorFromResponse(response.status, body);
    return body;
  }

  /** The registered content types and their custom fields. Needs a token. */
  async contentTypes(options: RequestOptions = {}): Promise<ContentType[]> {
    const body = (await this.#request({
      method: 'GET',
      path: `${API}/content-types`,
      signal: options.signal,
    })) as { types: ContentType[] };
    return body.types;
  }

  /**
   * Reads and writes of one content type. Pass the type of its custom fields as `TMeta`, for
   * example one generated by `generateTypes()`.
   */
  content<TMeta extends object = Record<string, unknown>>(type: string): ContentApi<TMeta> {
    const base = `${API}/content/${encodeURIComponent(type)}`;
    const list = async (query?: ListQuery & RequestOptions) =>
      (await this.#request({
        method: 'GET',
        path: base,
        query: listParams(query),
        signal: query?.signal,
      })) as Page<ContentItem<TMeta>>;

    async function* all(query: Omit<ListQuery, 'offset'> & RequestOptions = {}) {
      const limit = query.limit ?? 100;
      let offset = 0;
      for (;;) {
        const page = await list({ ...query, limit, offset });
        yield* page.items;
        offset += page.items.length;
        if (page.items.length === 0 || offset >= page.total) return;
      }
    }

    const api: ContentApi<TMeta> = {
      list: list as ContentApi<TMeta>['list'],
      get: (async (
        itemId: number,
        options: { fields?: readonly ContentField[] } & RequestOptions = {},
      ) =>
        this.#request({
          method: 'GET',
          path: `${base}/${id(itemId)}`,
          query: { fields: options.fields?.join(',') },
          signal: options.signal,
        })) as ContentApi<TMeta>['get'],
      getBySlug: (async (
        slug: string,
        options: Pick<ListQuery, 'fields' | 'status'> & RequestOptions = {},
      ) => {
        const page = await list({ ...options, slug, limit: 1 });
        return page.items[0] ?? null;
      }) as ContentApi<TMeta>['getBySlug'],
      all: all as ContentApi<TMeta>['all'],
      create: (input, options = {}) =>
        this.#request({
          method: 'POST',
          path: base,
          body: input,
          signal: options.signal,
        }) as Promise<ContentItem<TMeta>>,
      update: (itemId, input, options = {}) =>
        this.#request({
          method: 'PATCH',
          path: `${base}/${id(itemId)}`,
          body: input,
          signal: options.signal,
        }) as Promise<ContentItem<TMeta>>,
      remove: async (itemId, options = {}) => {
        const result = await this.#request({
          method: 'DELETE',
          path: `${base}/${id(itemId)}`,
          query: { force: options.force ? 'true' : undefined },
          signal: options.signal,
        });
        return (result ?? null) as ContentItem<TMeta> | null;
      },
    };
    return api;
  }

  /**
   * The terms of a taxonomy (`category`, `tag` ...). Needs a token with the
   * `manage_categories` capability; public pages usually read `item.terms` instead.
   */
  async terms(
    taxonomy: string,
    options: RequestOptions = {},
  ): Promise<{ taxonomy: Taxonomy; terms: Term[] }> {
    return (await this.#request({
      method: 'GET',
      path: `${API}/taxonomies/${encodeURIComponent(taxonomy)}/terms`,
      signal: options.signal,
    })) as { taxonomy: Taxonomy; terms: Term[] };
  }

  /** Media files, newest first. Needs a token. */
  readonly media = {
    list: async (
      query: { limit?: number; offset?: number } & RequestOptions = {},
    ): Promise<Media[]> => {
      const body = (await this.#request({
        method: 'GET',
        path: `${API}/media`,
        query: {
          limit: query.limit === undefined ? undefined : String(query.limit),
          offset: query.offset === undefined ? undefined : String(query.offset),
        },
        signal: query.signal,
      })) as { media: Media[] };
      return body.media;
    },
    get: async (mediaId: number, options: RequestOptions = {}): Promise<Media> => {
      const body = (await this.#request({
        method: 'GET',
        path: `${API}/media/${id(mediaId)}`,
        signal: options.signal,
      })) as { media: Media };
      return body.media;
    },
  };

  /**
   * An absolute address for a media file. Takes a media item (with an optional variant such as
   * `thumbnail`, `medium` or `large`; the original when the variant does not exist) or a path or
   * URL string. Addresses that are already absolute are returned as they are.
   */
  mediaUrl(media: Pick<Media, 'url' | 'variants'> | string, variant?: string): string {
    const raw =
      typeof media === 'string'
        ? media
        : ((variant ? media.variants[variant] : undefined) ?? media.url);
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return raw;
    return `${this.baseUrl}${raw.startsWith('/') ? '' : '/'}${raw}`;
  }

  /** The OpenAPI document of this site, with one `ContentMeta_<type>` schema per content type. */
  async openapi(options: RequestOptions = {}): Promise<OpenApiDocument> {
    return (await this.#request({
      method: 'GET',
      path: `${API}/openapi.json`,
      anonymous: true,
      signal: options.signal,
    })) as OpenApiDocument;
  }

  /**
   * Whether anonymous visitors may read published items (the `api_public_read` setting), checked
   * without the client's token. Resolves to `false` when the site refuses anonymous reads.
   */
  async publicReadEnabled(type = 'post', options: RequestOptions = {}): Promise<boolean> {
    try {
      await this.#request({
        method: 'GET',
        path: `${API}/content/${encodeURIComponent(type)}`,
        query: { limit: '1', fields: 'id' },
        anonymous: true,
        signal: options.signal,
      });
      return true;
    } catch (error) {
      if (error instanceof NodePressError && (error.status === 401 || error.status === 403)) {
        return false;
      }
      throw error;
    }
  }
}

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  paths: Record<string, unknown>;
  components?: { schemas?: Record<string, JsonSchema> };
}

export interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
  description?: string;
  $ref?: string;
  /** Keywords the generator ignores (`minimum`, `format` ...). */
  [keyword: string]: unknown;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createClient(options: ClientOptions): NodePressClient {
  return new NodePressClient(options);
}
