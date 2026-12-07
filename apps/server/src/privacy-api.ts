import {
  parseRetentionDays,
  PrivacyError,
  RETENTION_OPTION,
  UserValidationError,
  type Capabilities,
  type OptionsService,
  type PrivacyService,
} from '@nodepress/core';
import { Hono, type Context } from 'hono';
import type { Auth, AuthEnv } from './auth.js';

export interface PrivacyRoutesOptions {
  privacy: Pick<PrivacyService, 'export' | 'erase' | 'auditLog'>;
  /** Holds the `contact_retention_days` setting. */
  options: Pick<OptionsService, 'get' | 'set'>;
  capabilities: Capabilities;
}

const MAX_BODY_BYTES = 4 * 1024;
const PAGE_SIZE = 50;

/**
 * Routes for `/api/v1/privacy` (every one needs `manage_options`):
 * - `GET /export?email=`: one JSON file with everything stored about that address (the account
 *   without its password hash, authored content, contact messages, API token names).
 * - `POST /erase` (`{ email, confirm }`, `confirm` must equal the email): deletes contact
 *   messages, anonymises the account, keeps its content with no author, ends sessions and tokens.
 * - `GET /audit?page=`: who exported or erased what and when (counts, never the data).
 * - `GET|PUT /retention` (`{ contactRetentionDays }`, 0 = keep messages): the retention setting.
 */
export function createPrivacyRoutes(auth: Auth, options: PrivacyRoutesOptions): Hono<AuthEnv> {
  const { privacy, capabilities } = options;
  const routes = new Hono<AuthEnv>();
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use('*', auth.originGuard);
  routes.use('*', auth.authenticate);
  routes.use('*', async (c, next) => {
    if (!(await capabilities.can(c.get('principal')!.user, 'manage_options'))) {
      return c.json({ error: 'forbidden' }, 403);
    }
    await next();
  });

  const fail = (c: Context<AuthEnv>, error: unknown) => {
    if (error instanceof PrivacyError) {
      if (error.code === 'cannot_erase_self') {
        return c.json({ error: 'conflict', message: error.message }, 409);
      }
      return c.json(
        {
          error: error.code === 'invalid_email' ? 'invalid_request' : error.code,
          field: error.code === 'invalid_email' ? 'email' : 'confirm',
          message: error.message,
        },
        400,
      );
    }
    if (error instanceof UserValidationError) {
      return c.json({ error: 'conflict', message: error.message }, 409);
    }
    throw error;
  };

  routes.get('/export', async (c) => {
    try {
      const data = await privacy.export(c.req.query('email'), c.get('principal')!.user.id);
      // No address in the file name: it may end up in a download folder or a log.
      c.header('Content-Disposition', 'attachment; filename="personal-data-export.json"');
      return c.json(data);
    } catch (error) {
      return fail(c, error);
    }
  });

  routes.post('/erase', async (c) => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const { email, confirm } = body as Record<string, unknown>;
    try {
      return c.json(await privacy.erase(email, confirm, c.get('principal')!.user.id));
    } catch (error) {
      return fail(c, error);
    }
  });

  routes.get('/audit', async (c) => {
    const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? '1')) || 1);
    const { items, total } = await privacy.auditLog({
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    });
    return c.json({
      total,
      page,
      pageSize: PAGE_SIZE,
      entries: items.map((e) => ({
        id: e.id,
        action: e.action,
        actorId: e.actorId,
        // Enough to tell requests apart; the address itself is never stored.
        subject: e.subjectHash?.slice(0, 12) ?? null,
        counts: e.counts,
        createdAt: e.createdAt.toISOString(),
      })),
    });
  });

  const retention = async () =>
    parseRetentionDays(await options.options.get(RETENTION_OPTION, 0)) ?? 0;

  routes.get('/retention', async (c) => c.json({ contactRetentionDays: await retention() }));

  routes.put('/retention', async (c) => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const value =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).contactRetentionDays
        : undefined;
    try {
      if (value === undefined) throw new RangeError('contactRetentionDays is required.');
      const days = parseRetentionDays(value) ?? 0;
      await options.options.set(RETENTION_OPTION, days);
      return c.json({ contactRetentionDays: days });
    } catch (error) {
      if (error instanceof RangeError) {
        return c.json(
          {
            error: 'invalid_request',
            field: 'contactRetentionDays',
            message: error.message,
          },
          400,
        );
      }
      throw error;
    }
  });

  return routes;
}
