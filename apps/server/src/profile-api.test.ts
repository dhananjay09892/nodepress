import {
  createApiTokensService,
  createNodePress,
  createSessionsService,
  createUsersService,
  RateLimiter,
  silentLogger,
  type PasswordHasher,
  type SessionsService,
  type UsersService,
} from '@nodepress/core';
import {
  createApiTokensStore,
  createDatabase,
  createSessionsStore,
  createUsersStore,
  type DatabaseHandle,
} from '@nodepress/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const fakeHasher: PasswordHasher = {
  hash: async (password) => `fake$${password}`,
  verify: async (hash, password) => hash === `fake$${password}`,
};

const PASSWORD = 'correct horse battery staple';
const JSON_HEADERS = { 'content-type': 'application/json' };
const BASE = 'http://localhost';

let database: DatabaseHandle;
let users: UsersService;
let sessions: SessionsService;

beforeEach(async () => {
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  const np = createNodePress({ logger: silentLogger });
  users = createUsersService({
    store: createUsersStore(database),
    hooks: np.hooks,
    hasher: fakeHasher,
  });
  sessions = createSessionsService({
    store: createSessionsStore(database),
    users,
    hooks: np.hooks,
  });
  await users.create({ email: 'ann@example.com', password: PASSWORD, role: 'author' });
  await users.create({ email: 'bob@example.com', password: PASSWORD, role: 'author' });
});

afterEach(async () => {
  await database.close();
});

function build(loginLimitByEmail?: RateLimiter) {
  const np = createNodePress({ logger: silentLogger });
  const apiTokens = createApiTokensService({
    store: createApiTokensStore(database),
    users,
    hooks: np.hooks,
  });
  return createApp(np, database, {
    auth: { users, sessions, apiTokens, ...(loginLimitByEmail ? { loginLimitByEmail } : {}) },
  });
}

type App = ReturnType<typeof build>;

async function signIn(app: App, email = 'ann@example.com', password = PASSWORD) {
  const res = await app.request(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email, password }),
  });
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!, csrfToken };
}

function patchMe(
  app: App,
  session: { cookie: string; csrfToken: string },
  body: Record<string, unknown>,
) {
  return app.request(`${BASE}/api/v1/auth/me`, {
    method: 'PATCH',
    headers: { ...JSON_HEADERS, cookie: session.cookie, 'x-csrf-token': session.csrfToken },
    body: JSON.stringify(body),
  });
}

describe('PATCH /api/v1/auth/me', () => {
  it('needs a session and a CSRF token', async () => {
    const app = build();
    const anon = await app.request(`${BASE}/api/v1/auth/me`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: '{}',
    });
    expect(anon.status).toBe(401);
    const session = await signIn(app);
    const res = await patchMe(app, { ...session, csrfToken: 'wrong' }, { displayName: 'X' });
    expect(res.status).toBe(403);
  });

  it('changes the display name without asking for the password', async () => {
    const app = build();
    const session = await signIn(app);
    const res = await patchMe(app, session, { displayName: '  Ann Lee ' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { displayName: string }; csrfToken: string };
    expect(body.user.displayName).toBe('Ann Lee');
    expect(body.csrfToken).toBe(session.csrfToken);
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect((await users.findByEmail('ann@example.com'))!.displayName).toBe('Ann Lee');
  });

  it('refuses an empty display name and non-string fields', async () => {
    const app = build();
    const session = await signIn(app);
    const empty = await patchMe(app, session, { displayName: '  ' });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { field?: string }).field).toBe('displayName');
    expect((await patchMe(app, session, { displayName: 5 })).status).toBe(400);
  });

  it('changes the email only with the current password', async () => {
    const app = build();
    const session = await signIn(app);
    const missing = await patchMe(app, session, { email: 'new@example.com' });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { field: string }).field).toBe('currentPassword');

    const wrong = await patchMe(app, session, {
      email: 'new@example.com',
      currentPassword: 'not it',
    });
    expect(wrong.status).toBe(403);
    expect(await users.findByEmail('new@example.com')).toBeUndefined();

    const ok = await patchMe(app, session, {
      email: 'New@Example.com',
      currentPassword: PASSWORD,
    });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { user: { email: string } }).user.email).toBe('new@example.com');
  });

  it('refuses an email that another user has, and an invalid one', async () => {
    const app = build();
    const session = await signIn(app);
    const taken = await patchMe(app, session, {
      email: 'bob@example.com',
      currentPassword: PASSWORD,
    });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { field: string }).field).toBe('email');
    const bad = await patchMe(app, session, { email: 'nope', currentPassword: PASSWORD });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { field: string }).field).toBe('email');
  });

  it('rejects a wrong current password for a new password and changes nothing', async () => {
    const app = build();
    const session = await signIn(app);
    const res = await patchMe(app, session, {
      newPassword: 'brand new pass',
      currentPassword: 'x',
    });
    expect(res.status).toBe(403);
    expect(await users.authenticate('ann@example.com', PASSWORD)).not.toBeNull();
    const me = await app.request(`${BASE}/api/v1/auth/me`, { headers: { cookie: session.cookie } });
    expect(me.status).toBe(200);
  });

  it('changes the password, ends other sessions and keeps this browser signed in', async () => {
    const app = build();
    const here = await signIn(app);
    const elsewhere = await signIn(app);
    const bobs = await signIn(app, 'bob@example.com');

    const res = await patchMe(app, here, {
      newPassword: 'brand new pass',
      currentPassword: PASSWORD,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { csrfToken: string };
    const newCookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(newCookie).not.toBe(here.cookie);
    expect(body.csrfToken).not.toBe(here.csrfToken);

    expect(await users.authenticate('ann@example.com', PASSWORD)).toBeNull();
    expect(await users.authenticate('ann@example.com', 'brand new pass')).not.toBeNull();

    const status = (cookie: string) =>
      app.request(`${BASE}/api/v1/auth/me`, { headers: { cookie } }).then((r) => r.status);
    expect(await status(elsewhere.cookie)).toBe(401);
    expect(await status(here.cookie)).toBe(401);
    expect(await status(newCookie)).toBe(200);
    expect(await status(bobs.cookie)).toBe(200);
  });

  it('rate limits wrong current passwords together with login attempts', async () => {
    const app = build(new RateLimiter({ max: 2, windowMs: 60_000 }));
    const session = await signIn(app);
    for (let i = 0; i < 2; i++) {
      const res = await patchMe(app, session, { newPassword: 'x', currentPassword: 'bad' });
      expect(res.status).toBe(403);
    }
    const blocked = await patchMe(app, session, { newPassword: 'x', currentPassword: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).not.toBeNull();
  });

  it('does not accept a Bearer token for profile changes', async () => {
    const app = build();
    const session = await signIn(app);
    const created = await app.request(`${BASE}/api/v1/tokens`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie: session.cookie, 'x-csrf-token': session.csrfToken },
      body: JSON.stringify({ name: 'cli' }),
    });
    const { token } = (await created.json()) as { token: string };
    const res = await app.request(`${BASE}/api/v1/auth/me`, {
      method: 'PATCH',
      headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
      body: JSON.stringify({ displayName: 'Hacked' }),
    });
    expect(res.status).toBe(401);
  });
});
