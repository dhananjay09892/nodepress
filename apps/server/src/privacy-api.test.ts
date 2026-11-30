import {
  createApiTokensService,
  createCapabilities,
  createNodePress,
  createOptionsService,
  createPrivacyService,
  createSessionsService,
  createUsersService,
  silentLogger,
  type PasswordHasher,
  type PrivacyService,
} from '@nodepress/core';
import {
  createApiTokensStore,
  createContactSubmissionsStore,
  createContentStore,
  createDatabase,
  createOptionsStore,
  createPrivacyAuditStore,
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
const BASE = 'http://localhost';
const DAY = 24 * 60 * 60 * 1000;

let database: DatabaseHandle;
let app: ReturnType<typeof createApp>;
let privacy: PrivacyService;
let futureClock: number;
let ids: Record<string, number>;
let contactStore: ReturnType<typeof createContactSubmissionsStore>;
let contentStore: ReturnType<typeof createContentStore>;
let apiTokens: ReturnType<typeof createApiTokensService>;

beforeEach(async () => {
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  const np = createNodePress({ logger: silentLogger });
  const users = createUsersService({
    store: createUsersStore(database),
    hooks: np.hooks,
    hasher: fakeHasher,
  });
  const sessions = createSessionsService({
    store: createSessionsStore(database),
    users,
    hooks: np.hooks,
  });
  apiTokens = createApiTokensService({
    store: createApiTokensStore(database),
    users,
    hooks: np.hooks,
  });
  contentStore = createContentStore(database);
  contactStore = createContactSubmissionsStore(database);
  const options = createOptionsService({ store: createOptionsStore(database), hooks: np.hooks });
  ids = {};
  for (const [name, role] of [
    ['admin', 'administrator'],
    ['editor', 'editor'],
    ['author', 'author'],
  ] as const) {
    ids[name] = (await users.create({ email: `${name}@example.com`, password: PASSWORD, role })).id;
  }
  futureClock = Date.now();
  privacy = createPrivacyService({
    users: {
      findByEmail: (email) => users.findByEmail(email),
      anonymise: (id) => users.anonymise(id),
    },
    content: {
      listByAuthor: (userId) => contentStore.list({ authorId: userId, limit: 200, offset: 0 }),
      detachAuthor: (userId) => contentStore.reassignAuthor(userId, null),
    },
    tokens: {
      list: (userId) => apiTokens.list(userId),
      revokeAll: (userId) => apiTokens.revokeAllForUser(userId),
    },
    sessions,
    contact: {
      findByEmail: (email) => contactStore.listByEmail(email),
      deleteByEmail: (email) => contactStore.deleteByEmail(email),
      deleteOlderThan: (before) => contactStore.deleteOlderThan(before),
    },
    audit: createPrivacyAuditStore(database),
    now: () => new Date(futureClock),
  });
  app = createApp(np, database, {
    auth: { users, sessions, apiTokens },
    privacy: { privacy, options, capabilities: createCapabilities(np.hooks) },
  });
});

afterEach(async () => {
  await database.close();
});

async function signIn(name: string) {
  const res = await app.request(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `${name}@example.com`, password: PASSWORD }),
  });
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  return { cookie, 'x-csrf-token': csrfToken };
}

function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  return app.request(`${BASE}/api/v1/privacy${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function seed() {
  await contentStore.insert({
    type: 'post',
    status: 'published',
    title: 'Written by the author',
    slug: 'by-author',
    body: [],
    excerpt: null,
    authorId: ids.author!,
    parentId: null,
    publishedAt: null,
  });
  await apiTokens.create(ids.author!, { name: 'deploy script' });
  for (const [name, email] of [
    ['Author', 'Author@Example.com'],
    ['Someone else', 'other@example.com'],
  ] as const) {
    await contactStore.insert({
      form: 'contact',
      name,
      email,
      message: `Message from ${name}`,
      ipHash: 'iphash-123',
      mailStatus: 'sent',
    });
  }
}

describe('permissions', () => {
  it('needs a signed-in administrator for every route', async () => {
    const editor = await signIn('editor');
    for (const [method, path, body] of [
      ['GET', '/export?email=author@example.com', undefined],
      ['POST', '/erase', { email: 'author@example.com', confirm: 'author@example.com' }],
      ['GET', '/audit', undefined],
      ['GET', '/retention', undefined],
      ['PUT', '/retention', { contactRetentionDays: 30 }],
    ] as const) {
      expect((await call(method, path, {}, body)).status).toBe(401);
      expect((await call(method, path, editor, body)).status).toBe(403);
    }
    expect(await privacy.auditLog({ limit: 10, offset: 0 })).toMatchObject({ total: 0 });
  });
});

describe('GET /api/v1/privacy/export', () => {
  it('returns one JSON file with everything stored, without hashes', async () => {
    await seed();
    const res = await call('GET', '/export?email=Author@example.com', await signIn('admin'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('content-disposition')).not.toContain('author');
    const text = await res.text();
    expect(text).not.toMatch(/passwordHash|tokenHash|ipHash|iphash-123|fake\$/);
    const data = JSON.parse(text) as {
      user: { email: string; role: string };
      content: Array<{ title: string }>;
      contactSubmissions: Array<{ message: string }>;
      apiTokens: Array<{ name: string }>;
    };
    expect(data.user).toMatchObject({ email: 'author@example.com', role: 'author' });
    expect(data.content.map((c) => c.title)).toEqual(['Written by the author']);
    expect(data.contactSubmissions.map((m) => m.message)).toEqual(['Message from Author']);
    expect(data.apiTokens.map((t) => t.name)).toEqual(['deploy script']);
  });

  it('refuses a missing or invalid address', async () => {
    const admin = await signIn('admin');
    const res = await call('GET', '/export', admin);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_request', field: 'email' });
  });
});

describe('POST /api/v1/privacy/erase', () => {
  it('needs the confirmation to equal the email and changes nothing without it', async () => {
    await seed();
    const admin = await signIn('admin');
    for (const confirm of [undefined, '', 'other@example.com']) {
      const res = await call('POST', '/erase', admin, { email: 'author@example.com', confirm });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'confirmation_mismatch', field: 'confirm' });
    }
    expect(await contactStore.count()).toBe(2);
    expect(await privacy.auditLog({ limit: 10, offset: 0 })).toMatchObject({ total: 0 });
  });

  it('erases messages, anonymises the account, keeps content and ends sessions and tokens', async () => {
    await seed();
    const admin = await signIn('admin');
    const author = await signIn('author');
    const token = (await apiTokens.create(ids.author!, { name: 'second' })).token;

    const res = await call('POST', '/erase', admin, {
      email: 'author@example.com',
      confirm: 'author@example.com',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      userAnonymised: true,
      contentKept: 1,
      contactDeleted: 1,
      tokensRevoked: 2,
      sessionsEnded: 1,
    });

    // The other sender's message stays; the author's content stays, with no author.
    expect((await contactStore.list({ limit: 10, offset: 0 })).map((m) => m.name)).toEqual([
      'Someone else',
    ]);
    const posts = await contentStore.list({ slug: 'by-author', limit: 5, offset: 0 });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.authorId).toBeNull();

    // The old session, token and password no longer work; the account row is a placeholder.
    expect((await app.request(`${BASE}/api/v1/auth/me`, { headers: author })).status).toBe(401);
    expect(await apiTokens.authenticate(token)).toBeNull();
    const login = await app.request(`${BASE}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'author@example.com', password: PASSWORD }),
    });
    expect(login.status).toBe(401);
    const after = await call('GET', '/export?email=author@example.com', admin);
    expect(((await after.json()) as { user: unknown }).user).toBeNull();
  });

  it('erases messages of an address that has no account', async () => {
    await seed();
    const res = await call('POST', '/erase', await signIn('admin'), {
      email: 'other@example.com',
      confirm: 'other@example.com',
    });
    expect(await res.json()).toMatchObject({ userAnonymised: false, contactDeleted: 1 });
  });

  it('does not let an administrator erase their own account', async () => {
    const admin = await signIn('admin');
    const res = await call('POST', '/erase', admin, {
      email: 'admin@example.com',
      confirm: 'admin@example.com',
    });
    expect(res.status).toBe(409);
    expect((await call('GET', '/export?email=admin@example.com', admin)).status).toBe(200);
  });

  it('refuses other content types and bad JSON', async () => {
    const admin = await signIn('admin');
    const text = await app.request(`${BASE}/api/v1/privacy/erase`, {
      method: 'POST',
      headers: { ...admin, 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(text.status).toBe(415);
    const bad = await app.request(`${BASE}/api/v1/privacy/erase`, {
      method: 'POST',
      headers: { ...admin, 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(bad.status).toBe(400);
  });
});

describe('audit log', () => {
  it('records who, when and how many, never the data or the address', async () => {
    await seed();
    const admin = await signIn('admin');
    await call('GET', '/export?email=author@example.com', admin);
    await call('POST', '/erase', admin, {
      email: 'author@example.com',
      confirm: 'author@example.com',
    });
    const res = await call('GET', '/audit', admin);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/author@example\.com|Message from|deploy script|Written by/i);
    const body = JSON.parse(text) as {
      total: number;
      entries: Array<{
        action: string;
        actorId: number;
        counts: Record<string, number>;
        createdAt: string;
      }>;
    };
    expect(body.total).toBe(2);
    expect(body.entries.map((e) => e.action)).toEqual(['erase', 'export']);
    expect(body.entries[1]).toMatchObject({
      actorId: ids.admin,
      counts: { user: 1, content: 1, contactSubmissions: 1, apiTokens: 1 },
    });
    expect(Number.isNaN(Date.parse(body.entries[0]!.createdAt))).toBe(false);
    // The raw rows hold no personal data either.
    const rows = await createPrivacyAuditStore(database).list({ limit: 10, offset: 0 });
    expect(JSON.stringify(rows)).not.toMatch(/author@example\.com|Message from/i);
  });
});

describe('retention', () => {
  it('is off by default, validates the value and stores it', async () => {
    const admin = await signIn('admin');
    expect(await (await call('GET', '/retention', admin)).json()).toEqual({
      contactRetentionDays: 0,
    });
    for (const bad of [-1, 1.5, '30', 99999, undefined]) {
      const res = await call('PUT', '/retention', admin, { contactRetentionDays: bad });
      expect(res.status).toBe(400);
    }
    const ok = await call('PUT', '/retention', admin, { contactRetentionDays: 30 });
    expect(await ok.json()).toEqual({ contactRetentionDays: 30 });
    expect(await (await call('GET', '/retention', admin)).json()).toEqual({
      contactRetentionDays: 30,
    });
  });

  it('deletes old messages when the job runs and logs it', async () => {
    await seed();
    expect(await privacy.runRetention(0)).toBe(0);
    expect(await contactStore.count()).toBe(2);
    futureClock += 31 * DAY;
    expect(await privacy.runRetention(30)).toBe(2);
    expect(await contactStore.count()).toBe(0);
    const log = await privacy.auditLog({ limit: 10, offset: 0 });
    expect(log.items[0]).toMatchObject({
      action: 'retention',
      actorId: null,
      counts: { contactDeleted: 2 },
    });
  });
});
