import {
  DuplicateEmailError,
  MAX_PASSWORD_LENGTH,
  ROLES,
  UserNotFoundError,
  UserValidationError,
  type Capabilities,
  type RoleName,
  type User,
  type UsersService,
} from '@nodepress/core';
import { Hono, type Context } from 'hono';
import type { Auth, AuthEnv } from './auth.js';

export interface UserRoutesOptions {
  users: Pick<UsersService, 'list' | 'findById' | 'create' | 'update' | 'delete'>;
  capabilities: Capabilities;
  /** Ends every session of a user: after a password reset and when the user is deleted. */
  sessions?: { destroyAllForUser(userId: number): Promise<number> };
  /** Enables `DELETE /:id/2fa`, which switches off another user's two-factor authentication (`edit_users`). */
  twoFactor?: { remove(userId: number): Promise<boolean> };
  /** Moves a user's content to another user (or to nobody) when the user is deleted. */
  reassignContent?: (fromId: number, toId: number | null) => Promise<number>;
}

const MAX_BODY_BYTES = 8 * 1024;

/** A user as the API returns it: never the password hash. */
export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

/**
 * Routes for `/api/v1/users`: list, read, create, edit and delete users. Reading needs `list_users`,
 * creating `create_users`, editing (and setting a new password) `edit_users`, deleting
 * `delete_users`, and setting a role other than the default
 * (creating) or changing one (editing) also needs `promote_users`.
 * Nobody can change their own role (so an administrator cannot lock themselves out); the
 * users service still refuses to demote the last administrator.
 */
export function createUserRoutes(auth: Auth, options: UserRoutesOptions): Hono<AuthEnv> {
  const { users, capabilities, sessions, reassignContent } = options;
  const routes = new Hono<AuthEnv>();
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use('*', auth.originGuard);
  routes.use('*', auth.authenticate);

  const allowed = (c: Context<AuthEnv>, capability: string) =>
    capabilities.can(c.get('principal')!.user, capability);

  const parseId = (c: Context<AuthEnv>): number | null => {
    const raw = c.req.param('id') ?? '';
    return /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : null;
  };

  const readJson = async (c: Context<AuthEnv>) => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return { error: c.json({ error: 'unsupported_media_type' }, 415) } as const;
    }
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      return { error: c.json({ error: 'payload_too_large' }, 413) } as const;
    }
    try {
      const body: unknown = JSON.parse(raw);
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return { error: c.json({ error: 'invalid_request' }, 400) } as const;
      }
      return { body: body as Record<string, unknown> } as const;
    } catch {
      return { error: c.json({ error: 'invalid_json' }, 400) } as const;
    }
  };

  const fail = (c: Context<AuthEnv>, error: unknown) => {
    if (error instanceof UserNotFoundError) return c.json({ error: 'not_found' }, 404);
    if (error instanceof DuplicateEmailError) {
      return c.json({ error: 'duplicate_email', message: error.message }, 409);
    }
    if (error instanceof UserValidationError) {
      return c.json({ error: 'invalid_request', message: error.message }, 400);
    }
    throw error;
  };

  /** A string field, or a 400 naming the first field that has another type. */
  const wrongType = (c: Context<AuthEnv>, fields: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(fields)) {
      if (value !== undefined && typeof value !== 'string') {
        return c.json({ error: 'invalid_request', message: `${name} must be a string` }, 400);
      }
    }
    return null;
  };

  routes.get('/', async (c) => {
    if (!(await allowed(c, 'list_users'))) return c.json({ error: 'forbidden' }, 403);
    const all = await users.list();
    all.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id - b.id);
    return c.json({ users: all.map(publicUser), roles: ROLES });
  });

  routes.post('/', async (c) => {
    if (!(await allowed(c, 'create_users'))) return c.json({ error: 'forbidden' }, 403);
    const parsed = await readJson(c);
    if ('error' in parsed) return parsed.error;
    const { email, password, displayName, role } = parsed.body;
    const typeError = wrongType(c, { email, password, displayName, role });
    if (typeError) return typeError;
    if (typeof email !== 'string' || typeof password !== 'string') {
      return c.json({ error: 'invalid_request', message: 'email and password are required' }, 400);
    }
    if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
      return c.json(
        {
          error: 'invalid_request',
          message: `password must be 1 to ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }
    if (role !== undefined && role !== 'subscriber' && !(await allowed(c, 'promote_users'))) {
      return c.json({ error: 'forbidden' }, 403);
    }
    try {
      const created = await users.create({
        email,
        password,
        ...(displayName !== undefined ? { displayName: displayName as string } : {}),
        ...(role !== undefined ? { role: role as RoleName } : {}),
      });
      return c.json({ user: publicUser(created) }, 201);
    } catch (error) {
      return fail(c, error);
    }
  });

  routes.get('/:id', async (c) => {
    if (!(await allowed(c, 'list_users'))) return c.json({ error: 'forbidden' }, 403);
    const id = parseId(c);
    const user = id === null ? undefined : await users.findById(id);
    return user ? c.json({ user: publicUser(user) }) : c.json({ error: 'not_found' }, 404);
  });

  // For someone who lost their device and recovery codes. Their sessions stay; they sign in
  // with the password alone and can set 2FA up again.
  routes.delete('/:id/2fa', async (c) => {
    if (!options.twoFactor) return c.json({ error: 'not_found' }, 404);
    if (!(await allowed(c, 'edit_users'))) return c.json({ error: 'forbidden' }, 403);
    const id = parseId(c);
    const user = id === null ? undefined : await users.findById(id);
    if (id === null || !user) return c.json({ error: 'not_found' }, 404);
    const hadTwoFactor = await options.twoFactor.remove(id);
    return c.json({ user: publicUser(user), twoFactorReset: hadTwoFactor });
  });

  routes.patch('/:id', async (c) => {
    if (!(await allowed(c, 'edit_users'))) return c.json({ error: 'forbidden' }, 403);
    const id = parseId(c);
    if (id === null) return c.json({ error: 'not_found' }, 404);

    const parsed = await readJson(c);
    if ('error' in parsed) return parsed.error;
    const body = parsed.body;

    const { email, displayName, role, password } = body;
    const typeError = wrongType(c, { email, displayName, role, password });
    if (typeError) return typeError;
    if (
      password !== undefined &&
      (password === '' || (password as string).length > MAX_PASSWORD_LENGTH)
    ) {
      return c.json(
        {
          error: 'invalid_request',
          message: `password must be 1 to ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }

    if (role !== undefined) {
      if (!(await allowed(c, 'promote_users'))) return c.json({ error: 'forbidden' }, 403);
      const existing = await users.findById(id);
      if (!existing) return c.json({ error: 'not_found' }, 404);
      if (role !== existing.role && id === c.get('principal')!.user.id) {
        return c.json(
          { error: 'invalid_request', message: 'You cannot change your own role' },
          400,
        );
      }
    }

    try {
      const updated = await users.update(id, {
        ...(email !== undefined ? { email: email as string } : {}),
        ...(displayName !== undefined ? { displayName: displayName as string } : {}),
        ...(role !== undefined ? { role: role as RoleName } : {}),
        ...(password !== undefined ? { password: password as string } : {}),
      });
      // A new password signs that user out everywhere; a stolen session must not outlive it.
      if (password !== undefined) await sessions?.destroyAllForUser(id);
      return c.json({ user: publicUser(updated) });
    } catch (error) {
      return fail(c, error);
    }
  });

  routes.delete('/:id', async (c) => {
    if (!(await allowed(c, 'delete_users'))) return c.json({ error: 'forbidden' }, 403);
    const id = parseId(c);
    if (id === null) return c.json({ error: 'not_found' }, 404);
    if (id === c.get('principal')!.user.id) {
      return c.json({ error: 'invalid_request', message: 'You cannot delete yourself' }, 400);
    }
    const existing = await users.findById(id);
    if (!existing) return c.json({ error: 'not_found' }, 404);

    // Content goes to `reassignTo` when given, otherwise it is kept with no author.
    const rawTarget = c.req.query('reassignTo');
    let target: number | null = null;
    if (rawTarget !== undefined && rawTarget !== '') {
      if (!/^[1-9]\d{0,15}$/.test(rawTarget) || Number(rawTarget) === id) {
        return c.json({ error: 'invalid_request', message: 'reassignTo is not valid' }, 400);
      }
      target = Number(rawTarget);
      if (!(await users.findById(target))) {
        return c.json({ error: 'invalid_request', message: 'reassignTo user does not exist' }, 400);
      }
    }

    // Checked before anything moves, so a refused delete leaves the content where it was.
    if (existing.role === 'administrator') {
      const admins = (await users.list()).filter((u) => u.role === 'administrator');
      if (admins.length <= 1) {
        return c.json(
          { error: 'invalid_request', message: 'The last administrator cannot be removed' },
          400,
        );
      }
    }

    try {
      await sessions?.destroyAllForUser(id);
      await reassignContent?.(id, target);
      if (!(await users.delete(id))) return c.json({ error: 'not_found' }, 404);
      return c.body(null, 204);
    } catch (error) {
      return fail(c, error);
    }
  });

  return routes;
}
