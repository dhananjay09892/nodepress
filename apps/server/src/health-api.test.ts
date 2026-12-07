import {
  createApiTokensService,
  createCapabilities,
  createNodePress,
  createSessionsService,
  createUsersService,
  silentLogger,
  type HealthCheckDefinition,
  type NodePress,
  type PasswordHasher,
} from '@nodepress/core';
import {
  createApiTokensStore,
  createDatabase,
  createSessionsStore,
  createUsersStore,
  migrationStatus,
  type DatabaseHandle,
} from '@nodepress/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { buildHealthChecks } from './health-checks.js';

const fakeHasher: PasswordHasher = {
  hash: async (password) => `fake$${password}`,
  verify: async (hash, password) => hash === `fake$${password}`,
};

const PASSWORD = 'correct horse battery staple';
const BASE = 'http://localhost';
const SECRET = 'super-secret-signing-value-0123456789';

let database: DatabaseHandle;
let np: NodePress;
let app: ReturnType<typeof createApp>;
let extra: HealthCheckDefinition[];

beforeEach(async () => {
  extra = [];
  database = createDatabase({ url: ':memory:' });
  await database.migrate();
  np = createNodePress({ logger: silentLogger });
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
  const apiTokens = createApiTokensService({
    store: createApiTokensStore(database),
    users,
    hooks: np.hooks,
  });
  for (const [email, role] of [
    ['admin@example.com', 'administrator'],
    ['editor@example.com', 'editor'],
  ] as const) {
    await users.create({ email, password: PASSWORD, role });
  }
  app = createApp(np, database, {
    auth: { users, sessions, apiTokens },
    health: {
      capabilities: createCapabilities(np.hooks),
      timeoutMs: 100,
      secrets: () => [SECRET],
      checks: () => [
        ...buildHealthChecks({
          database: { ping: () => database.ping(), migrations: () => migrationStatus(database) },
          siteUrl: 'https://example.com',
          secret: SECRET,
          pageCache: 'memory',
        }),
        ...extra,
      ],
    },
  });
});

afterEach(async () => {
  await database.close();
});

async function signIn(email: string) {
  const res = await app.request(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  return {
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!,
    'x-csrf-token': csrfToken,
  };
}

interface Report {
  status: string;
  checks: Array<{ id: string; status: string; message: string; hint?: string }>;
}

async function details(email = 'admin@example.com'): Promise<Report> {
  const res = await app.request(`${BASE}/api/v1/health/details`, {
    headers: await signIn(email),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Report;
}

describe('GET /api/v1/health/details', () => {
  it('needs a signed-in administrator', async () => {
    expect((await app.request(`${BASE}/api/v1/health/details`)).status).toBe(401);
    const editor = await signIn('editor@example.com');
    const res = await app.request(`${BASE}/api/v1/health/details`, { headers: editor });
    expect(res.status).toBe(403);
  });

  it('lists the checks with the real database and its migrations', async () => {
    const report = await details();
    const by = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(by.database!.status).toBe('ok');
    expect(by['site-url']!.status).toBe('ok');
    expect(by.secret!.status).toBe('ok');
    expect(by['page-cache']!.status).toBe('ok');
    expect(report.status).toBe('ok');
  });

  it('is not cached', async () => {
    const res = await app.request(`${BASE}/api/v1/health/details`, {
      headers: await signIn('admin@example.com'),
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('adds checks from the health:checks filter', async () => {
    np.hooks.addFilter('health:checks', (checks) => [
      ...checks,
      {
        id: 'my-plugin:cache',
        label: 'My cache',
        run: () => ({ status: 'warning', message: 'cold' }),
      },
    ]);
    const report = await details();
    expect(report.checks.find((c) => c.id === 'my-plugin:cache')!.status).toBe('warning');
    expect(report.status).toBe('warning');
  });

  it('shows a throwing or hanging plugin check as failing and keeps the rest', async () => {
    extra.push(
      {
        id: 'boom',
        label: 'Boom',
        run: () => {
          throw new Error(`broken with ${SECRET}`);
        },
      },
      { id: 'hang', label: 'Hang', run: () => new Promise(() => {}) },
    );
    const report = await details();
    const by = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(by.boom!.status).toBe('failing');
    expect(by.hang!.status).toBe('failing');
    expect(by.hang!.message).toContain('timed out');
    expect(by.database!.status).toBe('ok');
    expect(report.status).toBe('failing');
  });

  it('keeps the built-in checks when a filter listener throws', async () => {
    np.hooks.addFilter('health:checks', () => {
      throw new Error('bad plugin');
    });
    const report = await details();
    expect(report.checks.find((c) => c.id === 'database')).toBeDefined();
  });

  it('never contains a secret value or a connection string', async () => {
    extra.push({
      id: 'leaky',
      label: 'Leaky',
      run: () => ({
        status: 'failing',
        message: `cannot connect to postgres://admin:hunter2-password@db:5432/app with ${SECRET}`,
        hint: `token ${SECRET}`,
      }),
    });
    const res = await app.request(`${BASE}/api/v1/health/details`, {
      headers: await signIn('admin@example.com'),
    });
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('hunter2-password');
    expect(text).toContain('[redacted]');
  });
});

describe('migrationStatus', () => {
  it('reports a migrated database as current', async () => {
    const status = await migrationStatus(database);
    expect(status.total).toBeGreaterThan(0);
    expect(status.current).toBe(true);
    expect(status.applied).toBe(status.total);
  });
});
