import {
  createMemoryMailAdapter,
  createNodePress,
  createPasswordResetService,
  createSessionsService,
  createUsersService,
  hashResetToken,
  RateLimiter,
  silentLogger,
  type PasswordHasher,
  type SessionsService,
  type UsersService,
} from '@nodepress/core';
import {
  createDatabase,
  createPasswordResetsStore,
  createSessionsStore,
  createUsersStore,
  type DatabaseHandle,
} from '@nodepress/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';

/** Deterministic stand-in for Argon2 so tests are fast. */
const fakeHasher: PasswordHasher = {
  hash: async (password) => `fake$${password}`,
  verify: async (hash, password) => hash === `fake$${password}`,
};

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a completely new password';
const JSON_HEADERS = { 'content-type': 'application/json' };
const BASE = 'http://localhost/api/v1/auth';

let database: DatabaseHandle;
let users: UsersService;
let sessions: SessionsService;
let now: Date;

beforeEach(async () => {
  now = new Date('2030-01-01T00:00:00Z');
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
    now: () => now,
  });
  await users.create({ email: 'ada@example.com', password: PASSWORD, role: 'author' });
  await users.create({ email: 'admin@example.com', password: PASSWORD, role: 'administrator' });
});

afterEach(async () => {
  await database.close();
});

function build(options: { configured?: boolean; limitByEmail?: RateLimiter } = {}) {
  const np = createNodePress({ logger: silentLogger });
  const mail = createMemoryMailAdapter();
  const service = createPasswordResetService({
    store: createPasswordResetsStore(database),
    users,
    hooks: np.hooks,
    mail,
    baseUrl: 'https://example.com',
    destroySessions: (id) => sessions.destroyAllForUser(id),
    now: () => now,
  });
  const app = createApp(np, database, {
    auth: {
      users,
      sessions,
      ...(options.configured === false
        ? {}
        : {
            passwordReset: {
              service,
              ...(options.limitByEmail ? { limitByEmail: options.limitByEmail } : {}),
            },
          }),
    },
  });
  return { app, mail };
}

const post = (app: ReturnType<typeof build>['app'], path: string, body: unknown) =>
  app.request(`${BASE}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

async function requestReset(built: ReturnType<typeof build>, email: string) {
  const res = await post(built.app, '/password-reset', { email });
  return res;
}

async function tokenFromMail(mail: ReturnType<typeof build>['mail'], index = 0): Promise<string> {
  await vi.waitFor(() => expect(mail.sent.length).toBeGreaterThan(index));
  return /token=(npr_[A-Za-z0-9_-]{43})/.exec(mail.sent[index]!.text)![1]!;
}

describe('POST /api/v1/auth/password-reset', () => {
  it('answers the same for a known and an unknown address, but mails only the known one', async () => {
    const built = build();
    const known = await requestReset(built, 'ada@example.com');
    const unknown = await requestReset(built, 'nobody@example.com');
    const malformed = await requestReset(built, 'not an address');
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(malformed.status).toBe(202);
    const knownBody = await known.text();
    expect(await unknown.text()).toBe(knownBody);
    expect(await malformed.text()).toBe(knownBody);
    await tokenFromMail(built.mail);
    expect(built.mail.sent).toHaveLength(1);
    expect(built.mail.sent[0]!.to).toBe('ada@example.com');
  });

  it('stores only the hash of the token', async () => {
    const built = build();
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);
    const handle = createPasswordResetsStore(database);
    const row = await handle.take(hashResetToken(token));
    expect(row).toBeDefined();
    expect(row!.tokenHash).toBe(hashResetToken(token));
    expect(row!.tokenHash).not.toContain(token);
    // The clear token matches nothing stored.
    expect(await handle.take(token)).toBeUndefined();
  });

  it('answers 429 after too many requests for one address, known or not', async () => {
    const built = build({ limitByEmail: new RateLimiter({ max: 2, windowMs: 60_000 }) });
    for (let i = 0; i < 2; i++) {
      expect((await requestReset(built, 'nobody@example.com')).status).toBe(202);
    }
    const blocked = await requestReset(built, 'nobody@example.com');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    // Another address is not affected.
    expect((await requestReset(built, 'ada@example.com')).status).toBe(202);
  });

  it('rate limits per client address too', async () => {
    const built = build();
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await requestReset(built, `user${i}@example.com`)).status;
    }
    expect(last).toBe(429);
  });

  it('answers 501 with a clear message when no mail is set up', async () => {
    const { app } = build({ configured: false });
    const res = await post(app, '/password-reset', { email: 'ada@example.com' });
    expect(res.status).toBe(501);
    expect(((await res.json()) as { message: string }).message).toContain('MAIL_URL');
    const confirm = await post(app, '/password-reset/confirm', { token: 'x', password: 'y' });
    expect(confirm.status).toBe(501);
  });

  it('reports on /features whether the link should be offered', async () => {
    const on = await build().app.request(`${BASE}/features`);
    expect(await on.json()).toMatchObject({ passwordReset: true });
    const off = await build({ configured: false }).app.request(`${BASE}/features`);
    expect(await off.json()).toMatchObject({ passwordReset: false });
  });

  it('rejects other content types and a missing email', async () => {
    const { app } = build();
    const form = await app.request(`${BASE}/password-reset`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'email=a',
    });
    expect(form.status).toBe(415);
    expect((await post(app, '/password-reset', {})).status).toBe(400);
  });
});

describe('POST /api/v1/auth/password-reset/confirm', () => {
  it('sets the password, ends every session and allows login with the new one only', async () => {
    const built = build();
    const ada = (await users.findByEmail('ada@example.com'))!;
    const session = await sessions.create(ada.id);
    const other = await sessions.create(ada.id);
    await requestReset(built, 'ada@example.com');
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);

    const res = await post(built.app, '/password-reset/confirm', {
      token,
      password: NEW_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(await sessions.validate(session.token)).toBeNull();
    expect(await sessions.validate(other.token)).toBeNull();
    expect(await users.authenticate('ada@example.com', PASSWORD)).toBeNull();
    expect(await users.authenticate('ada@example.com', NEW_PASSWORD)).not.toBeNull();

    // The second link for the same user was deleted with the first.
    const second = await tokenFromMail(built.mail, 1);
    const again = await post(built.app, '/password-reset/confirm', {
      token: second,
      password: 'yet another password',
    });
    expect(again.status).toBe(400);
  });

  it('does not touch other users sessions', async () => {
    const built = build();
    const admin = (await users.findByEmail('admin@example.com'))!;
    const adminSession = await sessions.create(admin.id);
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);
    await post(built.app, '/password-reset/confirm', { token, password: NEW_PASSWORD });
    expect(await sessions.validate(adminSession.token)).not.toBeNull();
  });

  it('works once only', async () => {
    const built = build();
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);
    expect(
      (await post(built.app, '/password-reset/confirm', { token, password: NEW_PASSWORD })).status,
    ).toBe(200);
    const again = await post(built.app, '/password-reset/confirm', {
      token,
      password: 'something else entirely',
    });
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toBe('invalid_token');
    expect(await users.authenticate('ada@example.com', NEW_PASSWORD)).not.toBeNull();
  });

  it('refuses a token after one hour', async () => {
    const built = build();
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);
    now = new Date(now.getTime() + 60 * 60 * 1000 + 1);
    const res = await post(built.app, '/password-reset/confirm', { token, password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(await users.authenticate('ada@example.com', PASSWORD)).not.toBeNull();
  });

  it('refuses unknown tokens and bad passwords without spending a valid token', async () => {
    const built = build();
    await requestReset(built, 'ada@example.com');
    const token = await tokenFromMail(built.mail);
    const unknown = await post(built.app, '/password-reset/confirm', {
      token: `npr_${'a'.repeat(43)}`,
      password: NEW_PASSWORD,
    });
    expect(unknown.status).toBe(400);
    const empty = await post(built.app, '/password-reset/confirm', { token, password: '' });
    expect(empty.status).toBe(400);
    const tooLong = await post(built.app, '/password-reset/confirm', {
      token,
      password: 'x'.repeat(2000),
    });
    expect(tooLong.status).toBe(400);
    // The real token still works.
    const ok = await post(built.app, '/password-reset/confirm', { token, password: NEW_PASSWORD });
    expect(ok.status).toBe(200);
  });

  it('limits repeated wrong tokens from one client', async () => {
    const { app } = build();
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (
        await post(app, '/password-reset/confirm', {
          token: `npr_${'b'.repeat(43)}`,
          password: NEW_PASSWORD,
        })
      ).status;
    }
    expect(last).toBe(429);
  });
});
