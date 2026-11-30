import type {
  Capabilities,
  Content,
  ContentService,
  ContentTypeRegistry,
  User,
} from '@nodepress/core';
import { Hono, type Context } from 'hono';
import type { Auth, AuthEnv } from './auth.js';
import {
  DEFAULT_PREVIEW_TTL_SECONDS,
  signPreviewToken,
  verifyPreviewToken,
} from './preview-token.js';

export interface DraftPreviewOptions {
  content: Pick<ContentService, 'get'>;
  types: Pick<ContentTypeRegistry, 'has'>;
  capabilities: Capabilities;
  /** The server secret the tokens are signed with (16+ characters). Never stored or logged. */
  secret: string;
  /** Lifetime of a link in seconds. Default 24 hours. */
  ttlSeconds?: number;
  /** Clock, for tests. */
  now?: () => number;
}

/** The path (and query) of the preview of one item. */
export function previewPath(type: string, id: number, token: string): string {
  return `/np/preview/${encodeURIComponent(type)}/${id}?token=${encodeURIComponent(token)}`;
}

function parseId(raw: string | undefined): number | null {
  return raw !== undefined && /^[0-9]{1,15}$/.test(raw) ? Number(raw) : null;
}

/** The capabilities that let a user edit an item of this type (pages have their own set). */
function editCapabilities(type: string): { edit: string; editOthers: string } {
  return type === 'page'
    ? { edit: 'edit_pages', editOthers: 'edit_others_pages' }
    : { edit: 'edit_posts', editOthers: 'edit_others_posts' };
}

async function mayEdit(
  capabilities: Capabilities,
  user: User,
  item: Content,
): Promise<boolean> {
  const caps = editCapabilities(item.type);
  if (!(await capabilities.can(user, caps.edit))) return false;
  return item.authorId === user.id || (await capabilities.can(user, caps.editOthers));
}

/**
 * `POST /content/:type/:id/preview-link` (mount at `/api/v1`): for a user who may edit that item,
 * answers `{ url, expiresAt }`, a link to the item on the real front end that works for
 * `ttlSeconds` and only for the revision that exists now. Anyone else gets a 404.
 */
export function createPreviewLinkRoutes(auth: Auth, options: DraftPreviewOptions): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  const path = '/content/:type/:id/preview-link';
  routes.use(path, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use(path, auth.originGuard);
  routes.use(path, auth.authenticate);
  routes.post(path, async (c) => {
    const type = c.req.param('type');
    const id = parseId(c.req.param('id'));
    const user = c.get('principal')!.user;
    const item = id !== null && options.types.has(type) ? await options.content.get(id) : null;
    if (!item || item.type !== type || !(await mayEdit(options.capabilities, user, item))) {
      return c.json({ error: 'not_found' }, 404);
    }
    const { token, expiresAt } = signPreviewToken(
      options.secret,
      { type, id: item.id, revision: item.updatedAt.getTime() },
      {
        ttlSeconds: options.ttlSeconds ?? DEFAULT_PREVIEW_TTL_SECONDS,
        ...(options.now ? { now: options.now() } : {}),
      },
    );
    return c.json({
      url: previewPath(type, item.id, token),
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    });
  });
  return routes;
}

/**
 * Looks up the item a `/np/preview/:type/:id?token=` request names. Returns `undefined` for any
 * problem (bad id, unknown item, wrong type, invalid, expired or mismatched token), so the caller
 * falls through to the normal 404.
 */
export async function resolvePreview(
  options: Pick<DraftPreviewOptions, 'content' | 'types' | 'secret' | 'now'>,
  type: string,
  rawId: string | undefined,
  token: string | undefined,
): Promise<Content | undefined> {
  const id = parseId(rawId);
  if (id === null || token === undefined || !options.types.has(type)) return undefined;
  const item = await options.content.get(id);
  if (!item || item.type !== type) return undefined;
  const ok = verifyPreviewToken(
    options.secret,
    { type, id: item.id, revision: item.updatedAt.getTime() },
    token,
    options.now?.(),
  );
  return ok ? item : undefined;
}

/** The headers every preview response carries: never stored, never indexed, no referrer leak. */
export function applyPreviewHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Referrer-Policy', 'no-referrer');
}
