import { createMemoryMailAdapter, runHealthChecks } from '@nodepress/core';
import { describe, expect, it } from 'vitest';
import { buildHealthChecks, recordMailResults, type HealthChecksDeps } from './health-checks.js';

const NOW = new Date('2026-01-10T12:00:00Z');
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);

function baseDeps(overrides: Partial<HealthChecksDeps> = {}): HealthChecksDeps {
  return {
    database: {
      ping: async () => true,
      migrations: async () => ({ total: 3, applied: 3, current: true }),
    },
    now: () => NOW,
    ...overrides,
  };
}

async function run(deps: HealthChecksDeps, id: string) {
  const report = await runHealthChecks(buildHealthChecks(deps));
  const found = report.checks.find((c) => c.id === id);
  expect(found, `check ${id}`).toBeDefined();
  return found!;
}

describe('database check', () => {
  it('is ok when it answers and migrations are current', async () => {
    expect((await run(baseDeps(), 'database')).status).toBe('ok');
  });
  it('fails when the database does not answer', async () => {
    const c = await run(
      baseDeps({
        database: {
          ping: async () => false,
          migrations: async () => ({ total: 1, applied: 1, current: true }),
        },
      }),
      'database',
    );
    expect(c.status).toBe('failing');
    expect(c.hint).toContain('DATABASE_URL');
  });
  it('fails when migrations are pending', async () => {
    const c = await run(
      baseDeps({
        database: {
          ping: async () => true,
          migrations: async () => ({ total: 5, applied: 3, current: false }),
        },
      }),
      'database',
    );
    expect(c.status).toBe('failing');
    expect(c.message).toContain('2 of 5');
  });
});

describe('job queue check', () => {
  const jobs = (pending: Date[], failed: Date[]) => ({
    list: async ({ status }: { status: 'pending' | 'failed' }) =>
      (status === 'pending' ? pending : failed).map((runAt) => ({ runAt })),
  });
  it('is ok with a short queue', async () => {
    expect((await run(baseDeps({ jobs: jobs([minutesAgo(1)], []) }), 'jobs')).status).toBe('ok');
  });
  it('ignores jobs that are not due yet', async () => {
    const later = new Date(NOW.getTime() + 3_600_000);
    expect((await run(baseDeps({ jobs: jobs([later], []) }), 'jobs')).status).toBe('ok');
  });
  it('warns about a job waiting more than 10 minutes and about failures in the last day', async () => {
    expect((await run(baseDeps({ jobs: jobs([minutesAgo(30)], []) }), 'jobs')).status).toBe(
      'warning',
    );
    expect((await run(baseDeps({ jobs: jobs([], [minutesAgo(60)]) }), 'jobs')).status).toBe(
      'warning',
    );
    expect((await run(baseDeps({ jobs: jobs([], [minutesAgo(60 * 30)]) }), 'jobs')).status).toBe(
      'ok',
    );
  });
  it('fails when a job has waited over an hour', async () => {
    expect((await run(baseDeps({ jobs: jobs([minutesAgo(120)], []) }), 'jobs')).status).toBe(
      'failing',
    );
  });
});

describe('mail check', () => {
  it('warns when mail is not set up', async () => {
    const c = await run(baseDeps({ mail: { configured: false, last: () => undefined } }), 'mail');
    expect(c.status).toBe('warning');
  });
  it('is ok when configured, with or without a send', async () => {
    expect(
      (await run(baseDeps({ mail: { configured: true, last: () => undefined } }), 'mail')).status,
    ).toBe('ok');
    const c = await run(
      baseDeps({ mail: { configured: true, last: () => ({ at: NOW, ok: true }) } }),
      'mail',
    );
    expect(c.status).toBe('ok');
    expect(c.message).toContain('2026-01-10');
  });
  it('fails when the last send failed', async () => {
    const c = await run(
      baseDeps({ mail: { configured: true, last: () => ({ at: NOW, ok: false }) } }),
      'mail',
    );
    expect(c.status).toBe('failing');
  });
  it('records the result of the wrapped adapter', async () => {
    const good = recordMailResults(createMemoryMailAdapter(), () => NOW);
    expect(good.last()).toBeUndefined();
    await good.adapter.send({ to: 'a@example.com', subject: 's', text: 't' });
    expect(good.last()).toEqual({ at: NOW, ok: true });
    const bad = recordMailResults(
      {
        send: async () => {
          throw new Error('smtp down');
        },
      },
      () => NOW,
    );
    await expect(
      bad.adapter.send({ to: 'a@example.com', subject: 's', text: 't' }),
    ).rejects.toThrow('smtp down');
    expect(bad.last()).toEqual({ at: NOW, ok: false });
  });
});

describe('media storage check', () => {
  it('is ok when the probe works, local and S3', async () => {
    expect(
      (await run(baseDeps({ media: { kind: 'local', probe: async () => {} } }), 'media')).status,
    ).toBe('ok');
    expect(
      (await run(baseDeps({ media: { kind: 's3', probe: async () => {} } }), 'media')).status,
    ).toBe('ok');
  });
  it('fails with a hint per kind, without the underlying error text', async () => {
    const local = await run(
      baseDeps({
        media: {
          kind: 'local',
          probe: async () => Promise.reject(new Error('EACCES /secret/path')),
        },
      }),
      'media',
    );
    expect(local.status).toBe('failing');
    expect(local.hint).toContain('MEDIA_DIR');
    expect(JSON.stringify(local)).not.toContain('EACCES');
    const s3 = await run(
      baseDeps({ media: { kind: 's3', probe: async () => Promise.reject(new Error('403')) } }),
      'media',
    );
    expect(s3.status).toBe('failing');
    expect(s3.hint).toContain('S3_BUCKET');
  });
});

describe('disk check', () => {
  const GIB = 1024 ** 3;
  const disk = (freeBytes: number, totalBytes = 100 * GIB) => ({
    free: async () => ({ freeBytes, totalBytes }),
  });
  it('is ok with plenty of space, warns when low, fails when almost full', async () => {
    expect((await run(baseDeps({ disk: disk(50 * GIB) }), 'disk')).status).toBe('ok');
    expect((await run(baseDeps({ disk: disk(500 * 1024 ** 2) }), 'disk')).status).toBe('warning');
    expect((await run(baseDeps({ disk: disk(10 * 1024 ** 2) }), 'disk')).status).toBe('failing');
  });
});

describe('plugins check', () => {
  it('is ok when none failed and warns naming the ones that did', async () => {
    expect(
      (await run(baseDeps({ plugins: () => [{ name: 'a', status: 'active' }] }), 'plugins')).status,
    ).toBe('ok');
    const c = await run(
      baseDeps({ plugins: () => [{ name: 'broken', status: 'failed', error: 'setup threw' }] }),
      'plugins',
    );
    expect(c.status).toBe('warning');
    expect(c.message).toContain('broken');
  });
});

describe('site address check', () => {
  it('handles unset, http, https and invalid values', async () => {
    expect((await run(baseDeps(), 'site-url')).status).toBe('warning');
    expect((await run(baseDeps({ siteUrl: 'http://example.com' }), 'site-url')).status).toBe(
      'warning',
    );
    expect((await run(baseDeps({ siteUrl: 'https://example.com' }), 'site-url')).status).toBe('ok');
    expect((await run(baseDeps({ siteUrl: 'not a url' }), 'site-url')).status).toBe('failing');
    expect((await run(baseDeps({ siteUrl: 'ftp://example.com' }), 'site-url')).status).toBe(
      'failing',
    );
  });
  it('does not print credentials that are part of the address', async () => {
    const c = await run(baseDeps({ siteUrl: 'https://user:pw12345@example.com' }), 'site-url');
    expect(JSON.stringify(c)).not.toContain('pw12345');
  });
});

describe('secret check', () => {
  it('judges only the length and never prints the value', async () => {
    const long = 'a-very-long-secret-value-0123456789abcdef';
    expect((await run(baseDeps({ secret: long }), 'secret')).status).toBe('ok');
    expect((await run(baseDeps({ secret: 'short-one' }), 'secret')).status).toBe('warning');
    expect((await run(baseDeps(), 'secret')).status).toBe('warning');
    expect(JSON.stringify(await run(baseDeps({ secret: long }), 'secret'))).not.toContain(long);
  });
});

describe('page cache and Node checks', () => {
  it('names the page cache adapter', async () => {
    expect((await run(baseDeps({ pageCache: 'disk' }), 'page-cache')).message).toContain('on disk');
    expect((await run(baseDeps({ pageCache: 'memory' }), 'page-cache')).message).toContain(
      'in memory',
    );
    expect((await run(baseDeps({ pageCache: 'off' }), 'page-cache')).message).toContain('off');
  });
  it('checks the Node version', async () => {
    expect((await run(baseDeps({ nodeVersion: '22.4.0' }), 'node')).status).toBe('ok');
    expect((await run(baseDeps({ nodeVersion: '20.11.0' }), 'node')).status).toBe('failing');
  });
});

describe('a check that throws', () => {
  it('becomes a failing check while the others still run', async () => {
    const report = await runHealthChecks(
      buildHealthChecks(
        baseDeps({
          database: {
            ping: async () => {
              throw new Error('connect ECONNREFUSED postgres://u:pass1234@db:5432/x');
            },
            migrations: async () => ({ total: 1, applied: 1, current: true }),
          },
        }),
      ),
    );
    const db = report.checks.find((c) => c.id === 'database')!;
    expect(db.status).toBe('failing');
    expect(JSON.stringify(db)).not.toContain('pass1234');
    expect(report.checks.find((c) => c.id === 'node')!.status).toBe('ok');
  });
});
