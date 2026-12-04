import {
  base32Decode,
  createCapabilities,
  createNodePress,
  createSessionsService,
  createTwoFactorService,
  createUsersService,
  RateLimiter,
  silentLogger,
  totpCode,
  type PasswordHasher,
  type SessionsService,
  type TwoFactorService,
  type UsersService,
} from '@nodepress/core';
import {
  createDatabase,
  createSessionsStore,
  createTwoFactorStore,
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
const SERVER_SECRET = 'a server secret that is long enough to use';
const JSON_HEADERS = { 'content-type': 'application/json' };
const BASE = 'http://localhost/api/v1';

let database: DatabaseHandle;
let users: UsersService;
let sessions: SessionsService;
let np: ReturnType<typeof createNodePress>;
let twoFactor: TwoFactorService;
let clock: { ms: number };
let requireForAdmins: boolean;

beforeEach(async () => {
  clock = { ms: 1_800_000_000_000 };
  requireForAdmins = false;
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  np = createNodePress({ logger: silentLogger });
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
  twoFactor = createTwoFactorService({
    store: createTwoFactorStore(database),
    hooks: np.hooks,
    serverSecret: SERVER_SECRET,
    issuer: () => 'Test Site',
    now: () => new Date(clock.ms),
  });
  await users.create({ email: 'ann@example.com', password: PASSWORD, role: 'author' });
  await users.create({ email: 'bob@example.com', password: PASSWORD, role: 'author' });
  await users.create({ email: 'root@example.com', password: PASSWORD, role: 'administrator' });
});

afterEach(async () => {
  await database.close();
});

function build(options: { configured?: boolean; loginLimitByEmail?: RateLimiter } = {}) {
  return createApp(np, database, {
    auth: {
      users,
      sessions,
      ...(options.configured === false
        ? {}
        : { twoFactor: { service: twoFactor, requireForAdmins: () => requireForAdmins } }),
      ...(options.loginLimitByEmail ? { loginLimitByEmail: options.loginLimitByEmail } : {}),
    },
    users: { service: users, capabilities: createCapabilities(np.hooks), sessions },
  });
}

type App = ReturnType<typeof build>;
type Session = { cookie: string; csrfToken: string };
type Json = Record<string, unknown>;

const post = (app: App, path: string, body: unknown, session?: Session) =>
  app.request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      ...JSON_HEADERS,
      ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrfToken } : {}),
    },
    body: JSON.stringify(body),
  });

const get = (app: App, path: string, session?: Session) =>
  app.request(`${BASE}${path}`, { headers: session ? { cookie: session.cookie } : {} });

async function signIn(app: App, email: string, password = PASSWORD): Promise<Session> {
  const res = await post(app, '/auth/login', { email, password });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { csrfToken: string };
  return {
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!,
    csrfToken: body.csrfToken,
  };
}

/** Sign in, run set-up to the end, and return the key and recovery codes. */
async function enable(app: App, email: string) {
  const session = await signIn(app, email);
  const setup = await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, session);
  expect(setup.status).toBe(200);
  const { secret } = (await setup.json()) as { secret: string };
  const key = base32Decode(secret);
  const confirm = await post(app, '/auth/2fa/confirm', { code: totpCode(key, clock.ms) }, session);
  expect(confirm.status).toBe(200);
  const { recoveryCodes } = (await confirm.json()) as { recoveryCodes: string[] };
  return { session, key, secret, recoveryCodes };
}

/** The password step of a login for a user with 2FA: returns the challenge. */
async function passwordStep(app: App, email: string, password = PASSWORD) {
  const res = await post(app, '/auth/login', { email, password });
  return { res, body: (await res.clone().json()) as Json };
}

describe('set-up', () => {
  it('needs a session, a CSRF token and the current password', async () => {
    const app = build();
    expect((await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD })).status).toBe(401);
    expect((await get(app, '/auth/2fa')).status).toBe(401);
    const session = await signIn(app, 'ann@example.com');
    expect(
      (
        await post(
          app,
          '/auth/2fa/setup',
          { currentPassword: PASSWORD },
          { ...session, csrfToken: 'x' },
        )
      ).status,
    ).toBe(403);
    expect((await post(app, '/auth/2fa/setup', {}, session)).status).toBe(400);
    const wrong = await post(app, '/auth/2fa/setup', { currentPassword: 'nope' }, session);
    expect(wrong.status).toBe(403);
    expect(((await wrong.json()) as Json).field).toBe('currentPassword');
  });

  it('returns the key and URI, keeps the secret only encrypted, and does not turn on before a valid code', async () => {
    const app = build();
    const session = await signIn(app, 'ann@example.com');
    const res = await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, session);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { secret, otpauthUri } = (await res.json()) as { secret: string; otpauthUri: string };
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(otpauthUri).toContain(`secret=${secret}`);
    expect(otpauthUri).toContain('ann%40example.com');

    const ann = (await users.findByEmail('ann@example.com'))!;
    const stored = await createTwoFactorStore(database).find(ann.id);
    expect(stored!.enabledAt).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(stored!.secretEnc).not.toContain(base32Decode(secret).toString('base64url'));

    const status = (await (await get(app, '/auth/2fa', session)).json()) as Json;
    expect(status).toMatchObject({ enabled: false, recoveryCodesRemaining: 0 });
    // Without a confirmed code, logging in does not ask for one.
    expect((await passwordStep(app, 'ann@example.com')).body.twoFactorRequired).toBeUndefined();
  });

  it('rejects a wrong code, then activates with a valid one and returns 10 recovery codes once', async () => {
    const app = build();
    const session = await signIn(app, 'ann@example.com');
    const setup = await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, session);
    const key = base32Decode(((await setup.json()) as { secret: string }).secret);
    const code = totpCode(key, clock.ms);
    const wrongCode = code === '000000' ? '000001' : '000000';
    const bad = await post(app, '/auth/2fa/confirm', { code: wrongCode }, session);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Json).error).toBe('invalid_code');
    expect((await post(app, '/auth/2fa/confirm', {}, session)).status).toBe(400);

    const ok = await post(app, '/auth/2fa/confirm', { code }, session);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { enabled: boolean; recoveryCodes: string[] };
    expect(body.enabled).toBe(true);
    expect(body.recoveryCodes).toHaveLength(10);

    // Nothing secret comes back afterwards: not on status, not on /me, not on a second set-up.
    const status = await get(app, '/auth/2fa', session);
    const statusText = await status.text();
    expect(JSON.parse(statusText)).toEqual({
      enabled: true,
      recoveryCodesRemaining: 10,
      setupRequired: false,
    });
    const me = await (await get(app, '/auth/me', session)).text();
    for (const text of [statusText, me]) {
      expect(text).not.toContain(body.recoveryCodes[0]!);
      expect(text).not.toMatch(/secret|otpauth/i);
    }
    const again = await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, session);
    expect(again.status).toBe(409);
    expect(await again.text()).not.toMatch(/otpauth|"secret"/);
    // The recovery codes are stored hashed.
    const ann = (await users.findByEmail('ann@example.com'))!;
    expect(await createTwoFactorStore(database).countRecoveryCodes(ann.id)).toBe(10);
  });
});

describe('login with a second step', () => {
  it('asks for a code after the password, gives no session yet, and signs in with a valid code', async () => {
    const app = build();
    const { key } = await enable(app, 'ann@example.com');
    clock.ms += 30_000;
    const { res, body } = await passwordStep(app, 'ann@example.com');
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ twoFactorRequired: true, factors: ['totp', 'recovery'] });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(body.csrfToken).toBeUndefined();
    const challenge = body.challenge as string;

    const wrong = await post(app, '/auth/login/2fa', { challenge, code: '000000' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();

    const ok = await post(app, '/auth/login/2fa', { challenge, code: totpCode(key, clock.ms) });
    expect(ok.status).toBe(200);
    const cookie = (ok.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toContain('np_session');
    const session = (await ok.json()) as Json;
    expect(session.user).toMatchObject({ email: 'ann@example.com' });
    expect((await get(app, '/auth/me', { cookie, csrfToken: '' })).status).toBe(200);
  });

  it('does not ask users without 2FA', async () => {
    const app = build();
    await enable(app, 'ann@example.com');
    const { body } = await passwordStep(app, 'bob@example.com');
    expect(body.twoFactorRequired).toBeUndefined();
    expect(body.csrfToken).toBeDefined();
  });

  it('accepts a code only once, and the previous and next step for drift', async () => {
    const app = build();
    const { key } = await enable(app, 'ann@example.com');
    const login = async (code: string) => {
      const { body } = await passwordStep(app, 'ann@example.com');
      return post(app, '/auth/login/2fa', { challenge: body.challenge, code });
    };
    clock.ms += 60_000;
    const code = totpCode(key, clock.ms);
    expect((await login(code)).status).toBe(200);
    expect((await login(code)).status).toBe(401);
    // A phone running 30 s ahead (the next step) is fine; the previous step is now used up.
    expect((await login(totpCode(key, clock.ms + 30_000))).status).toBe(200);
    expect((await login(totpCode(key, clock.ms - 30_000))).status).toBe(401);
    // Two steps away is refused.
    expect((await login(totpCode(key, clock.ms + 90_000))).status).toBe(401);
  });

  it('accepts each recovery code once', async () => {
    const app = build();
    const { recoveryCodes } = await enable(app, 'ann@example.com');
    const login = async (code: string, factor = 'recovery') => {
      const { body } = await passwordStep(app, 'ann@example.com');
      return post(app, '/auth/login/2fa', { challenge: body.challenge, code, factor });
    };
    expect((await login(recoveryCodes[0]!.toLowerCase())).status).toBe(200);
    expect((await login(recoveryCodes[0]!)).status).toBe(401);
    expect((await login(recoveryCodes[1]!)).status).toBe(200);
    // A recovery code is not a TOTP code.
    expect((await login(recoveryCodes[2]!, 'totp')).status).toBe(401);
    const session = await signInWithRecovery(app, recoveryCodes[3]!);
    const status = (await (await get(app, '/auth/2fa', session)).json()) as Json;
    expect(status.recoveryCodesRemaining).toBe(7);
  });

  async function signInWithRecovery(app: App, code: string): Promise<Session> {
    const { body } = await passwordStep(app, 'ann@example.com');
    const res = await post(app, '/auth/login/2fa', {
      challenge: body.challenge,
      code,
      factor: 'recovery',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { csrfToken: string };
    return {
      cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!,
      csrfToken: json.csrfToken,
    };
  }

  it('refuses a missing, forged, expired or foreign challenge', async () => {
    const app = build();
    const { key } = await enable(app, 'ann@example.com');
    clock.ms += 30_000;
    const code = totpCode(key, clock.ms);
    expect((await post(app, '/auth/login/2fa', { code })).status).toBe(400);
    expect((await post(app, '/auth/login/2fa', { challenge: 'x.y', code })).status).toBe(401);
    // A challenge for another user cannot be combined with this user's code.
    const bobChallenge = twoFactor.issueChallenge((await users.findByEmail('bob@example.com'))!.id);
    expect((await post(app, '/auth/login/2fa', { challenge: bobChallenge, code })).status).toBe(
      400,
    );
    const { body } = await passwordStep(app, 'ann@example.com');
    clock.ms += 5 * 60 * 1000 + 1;
    const expired = await post(app, '/auth/login/2fa', {
      challenge: body.challenge,
      code: totpCode(key, clock.ms),
    });
    expect(expired.status).toBe(401);
    expect(((await expired.json()) as Json).error).toBe('invalid_challenge');
  });

  it('counts code failures together with password failures', async () => {
    const limiter = new RateLimiter({ max: 3, windowMs: 60_000 });
    const app = build({ loginLimitByEmail: limiter });
    const { key } = await enable(app, 'ann@example.com');
    clock.ms += 30_000;
    // Two wrong passwords, then the right one: still no reset, the code step starts at 2 of 3.
    for (let i = 0; i < 2; i++) {
      expect(
        (await post(app, '/auth/login', { email: 'ann@example.com', password: 'x' })).status,
      ).toBe(401);
    }
    const { body } = await passwordStep(app, 'ann@example.com');
    const challenge = body.challenge as string;
    expect((await post(app, '/auth/login/2fa', { challenge, code: '000000' })).status).toBe(401);
    // Three failures in all: even the right code is refused now.
    const blocked = await post(app, '/auth/login/2fa', {
      challenge,
      code: totpCode(key, clock.ms),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    // And the password step is blocked as well.
    expect(
      (await post(app, '/auth/login', { email: 'ann@example.com', password: PASSWORD })).status,
    ).toBe(429);
  });

  it('limits guesses at the code per client even with a correct password each time', async () => {
    const limiter = new RateLimiter({ max: 4, windowMs: 60_000 });
    const app = build({ loginLimitByEmail: limiter });
    await enable(app, 'ann@example.com');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const { body } = await passwordStep(app, 'ann@example.com');
      if (body.challenge === undefined) {
        statuses.push(429);
        continue;
      }
      statuses.push(
        (await post(app, '/auth/login/2fa', { challenge: body.challenge, code: '000000' })).status,
      );
    }
    expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(statuses.slice(4)).toEqual([429, 429]);
  });
});

describe('disable', () => {
  it('needs the password and a valid code, and then logins stop asking', async () => {
    const app = build();
    const { session, key } = await enable(app, 'ann@example.com');
    clock.ms += 30_000;
    const code = totpCode(key, clock.ms);
    expect((await post(app, '/auth/2fa/disable', { code }, session)).status).toBe(400);
    expect(
      (await post(app, '/auth/2fa/disable', { currentPassword: 'nope', code }, session)).status,
    ).toBe(403);
    expect(
      (await post(app, '/auth/2fa/disable', { currentPassword: PASSWORD, code: '000000' }, session))
        .status,
    ).toBe(403);
    expect(
      (await post(app, '/auth/2fa/disable', { currentPassword: PASSWORD, code }, session)).status,
    ).toBe(200);
    expect((await passwordStep(app, 'ann@example.com')).body.twoFactorRequired).toBeUndefined();
    expect(
      (await post(app, '/auth/2fa/disable', { currentPassword: PASSWORD, code }, session)).status,
    ).toBe(409);
  });

  it('accepts a recovery code in place of a code', async () => {
    const app = build();
    const { session, recoveryCodes } = await enable(app, 'ann@example.com');
    const res = await post(
      app,
      '/auth/2fa/disable',
      { currentPassword: PASSWORD, code: recoveryCodes[0], factor: 'recovery' },
      session,
    );
    expect(res.status).toBe(200);
  });
});

describe('administrator reset', () => {
  it("lets an administrator switch off another user's 2FA, and nobody else", async () => {
    const app = build();
    await enable(app, 'ann@example.com');
    const ann = (await users.findByEmail('ann@example.com'))!;
    const reset = (session: Session | undefined, id: number | string = ann.id) =>
      app.request(`${BASE}/users/${id}/2fa`, {
        method: 'DELETE',
        headers: session ? { cookie: session.cookie, 'x-csrf-token': session.csrfToken } : {},
      });

    expect((await reset(undefined)).status).toBe(401);
    const bob = await signIn(app, 'bob@example.com');
    expect((await reset(bob)).status).toBe(403);
    expect((await passwordStep(app, 'ann@example.com')).body.twoFactorRequired).toBe(true);

    const root = await signIn(app, 'root@example.com');
    expect((await reset(root, 9999)).status).toBe(404);
    const res = await reset(root);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).twoFactorReset).toBe(true);
    // Ann signs in with the password alone and may set 2FA up again.
    const annSession = await passwordStep(app, 'ann@example.com');
    expect(annSession.body.twoFactorRequired).toBeUndefined();
    expect(await createTwoFactorStore(database).countRecoveryCodes(ann.id)).toBe(0);
    expect(((await (await reset(root)).json()) as Json).twoFactorReset).toBe(false);
  });

  it('is not offered when 2FA is not configured', async () => {
    const app = build({ configured: false });
    const root = await signIn(app, 'root@example.com');
    const res = await app.request(`${BASE}/users/1/2fa`, {
      method: 'DELETE',
      headers: { cookie: root.cookie, 'x-csrf-token': root.csrfToken },
    });
    expect(res.status).toBe(404);
  });
});

describe('require_2fa_for_admins', () => {
  const adminRoute = (app: App, session: Session) => get(app, '/users', session);

  it('keeps an administrator without 2FA to the set-up routes until it is on', async () => {
    const app = build();
    requireForAdmins = true;
    const root = await signIn(app, 'root@example.com');
    const blocked = await adminRoute(app, root);
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as Json).error).toBe('two_factor_setup_required');
    const status = (await (await get(app, '/auth/2fa', root)).json()) as Json;
    expect(status.setupRequired).toBe(true);

    const setup = await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, root);
    expect(setup.status).toBe(200);
    const key = base32Decode(((await setup.json()) as { secret: string }).secret);
    expect(
      (await post(app, '/auth/2fa/confirm', { code: totpCode(key, clock.ms) }, root)).status,
    ).toBe(200);
    expect((await adminRoute(app, root)).status).toBe(200);

    // It cannot be switched off again while the setting is on.
    clock.ms += 30_000;
    const off = await post(
      app,
      '/auth/2fa/disable',
      { currentPassword: PASSWORD, code: totpCode(key, clock.ms) },
      root,
    );
    expect(off.status).toBe(403);
    expect(((await off.json()) as Json).error).toBe('two_factor_required');
  });

  it('does not affect other roles or a site where the setting is off', async () => {
    const app = build();
    requireForAdmins = true;
    const ann = await signIn(app, 'ann@example.com');
    // Refused for her role, but not by the two-factor gate.
    const refused = await adminRoute(app, ann);
    expect(((await refused.json()) as Json).error).toBe('forbidden');
    requireForAdmins = false;
    const root = await signIn(app, 'root@example.com');
    expect((await adminRoute(app, root)).status).toBe(200);
  });
});

describe('plugins and configuration', () => {
  it('lets a plugin add a factor through auth:2fa-required and verify it, with errors isolated', async () => {
    np.hooks.addFilter('auth:2fa-required', () => {
      throw new Error('broken plugin');
    });
    np.hooks.addFilter('auth:2fa-required', (value, { user }) =>
      user.email === 'bob@example.com'
        ? { required: true, factors: [...value.factors, 'hardware'] }
        : value,
    );
    np.hooks.addFilter('auth:2fa-verify', (value, { factor, code }) =>
      factor === 'hardware' && code === 'tap' ? true : value,
    );
    const app = build();
    const { body } = await passwordStep(app, 'bob@example.com');
    expect(body).toMatchObject({ twoFactorRequired: true, factors: ['hardware'] });
    const challenge = body.challenge as string;
    expect(
      (await post(app, '/auth/login/2fa', { challenge, code: 'wrong', factor: 'hardware' })).status,
    ).toBe(401);
    // Built-in methods are not offered to a user who has none of them.
    expect((await post(app, '/auth/login/2fa', { challenge, code: '123456' })).status).toBe(400);
    expect(
      (await post(app, '/auth/login/2fa', { challenge, code: 'tap', factor: 'hardware' })).status,
    ).toBe(200);
    // Other users are not affected.
    expect((await passwordStep(app, 'ann@example.com')).body.twoFactorRequired).toBeUndefined();
  });

  it('is off without the service: no step, 501 on the routes, features say so', async () => {
    const app = build({ configured: false });
    expect((await (await get(app, '/auth/features')).json()) as Json).toMatchObject({
      twoFactor: false,
    });
    expect((await post(app, '/auth/login/2fa', { challenge: 'a', code: '1' })).status).toBe(501);
    const session = await signIn(app, 'ann@example.com');
    expect(
      (await post(app, '/auth/2fa/setup', { currentPassword: PASSWORD }, session)).status,
    ).toBe(501);
    expect((await get(app, '/auth/2fa', session)).status).toBe(501);
  });

  it('is on in the features answer when configured', async () => {
    const app = build();
    expect((await (await get(app, '/auth/features')).json()) as Json).toMatchObject({
      twoFactor: true,
    });
  });
});
