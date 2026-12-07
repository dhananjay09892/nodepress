/** A rich text block, as the API returns it. */
export interface Block {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  children?: Block[];
}

export type ContentStatus = 'draft' | 'scheduled' | 'published' | 'private' | 'trash';

export interface Term {
  id: number;
  name: string;
  slug: string;
  parentId: number | null;
}

/**
 * An item as the API returns it. `TMeta` describes its custom fields (see `generateTypes`);
 * `meta` and `terms` are present only when the server has custom fields and taxonomies enabled.
 * Dates are ISO strings.
 */
export interface ContentItem<TMeta extends object = Record<string, unknown>> {
  id: number;
  type: string;
  status: ContentStatus;
  title: string;
  slug: string;
  body: Block[];
  excerpt: string | null;
  authorId: number | null;
  parentId: number | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  meta?: Partial<TMeta>;
  terms?: Record<string, Term[]>;
}

export type ContentField = keyof ContentItem;

/** The values `sort` accepts; a leading `-` sorts descending. */
export type SortField = 'id' | 'title' | 'createdAt' | 'updatedAt' | 'publishedAt';
export type Sort = SortField | `-${SortField}`;

export interface ListQuery<K extends ContentField = ContentField> {
  /** One status or several. The server defaults to `published` for readers who cannot edit. */
  status?: ContentStatus | readonly ContentStatus[];
  /** A user id, or `me`. */
  author?: number | 'me';
  slug?: string;
  /** Text the title must contain. */
  q?: string;
  sort?: Sort;
  /** 1 to 100; the server default is 20. */
  limit?: number;
  offset?: number;
  /** Return only these fields. */
  fields?: readonly K[];
}

export interface Page<T> {
  items: T[];
  /** Matches across all pages. */
  total: number;
  limit: number;
  offset: number;
}

export interface FieldDefinition {
  name: string;
  type: string;
  label?: string;
  description?: string;
  required?: boolean;
  options?: string[];
  multiple?: boolean;
  [key: string]: unknown;
}

export interface ContentType {
  name: string;
  label: string;
  labelPlural: string;
  hierarchical: boolean;
  fields: FieldDefinition[];
}

export interface Taxonomy {
  name: string;
  label: string;
  hierarchical: boolean;
  contentTypes: string[] | null;
}

export interface Media {
  id: number;
  /** Absolute or site-relative; pass it to `client.mediaUrl()` to get an absolute address. */
  url: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  variants: Record<string, string>;
  uploadedBy: number | null;
  createdAt: string;
}

/** The fields a write may send. */
export interface ContentInput<TMeta extends object = Record<string, unknown>> {
  title?: string;
  slug?: string;
  status?: Exclude<ContentStatus, 'trash'>;
  body?: Block[];
  excerpt?: string | null;
  authorId?: number | null;
  parentId?: number | null;
  publishedAt?: string | null;
  /** On update, `null` clears a field that is not required. */
  meta?: { [K in keyof TMeta]?: TMeta[K] | null };
  /** Taxonomy name to term ids. */
  terms?: Record<string, number[]>;
}

/** A minimal `fetch`, so the client runs on Node, browsers and edge runtimes alike. */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;
