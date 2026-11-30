import { describe, expect, it } from 'vitest';
import { redactHealthText, runHealthChecks, worstStatus } from './health.js';

const ok = (id: string) => ({
  id,
  label: id,
  run: () => ({ status: 'ok' as const, message: 'fine' }),
});

describe('runHealthChecks', () => {
  it('runs checks in parallel and keeps their order', async () => {
    const slow = (id: string) => ({
      id,
      label: id,
      run: () =>
        new Promise<{ status: 'ok'; message: string }>((r) =>
          setTimeout(() => r({ status: 'ok', message: id }), 60),
        ),
    });
    const started = Date.now();
    const report = await runHealthChecks([slow('a'), slow('b'), slow('c')]);
    expect(Date.now() - started).toBeLessThan(150);
    expect(report.checks.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(report.status).toBe('ok');
  });

  it('turns a throw, a timeout and a bad answer into failing checks', async () => {
    const report = await runHealthChecks(
      [
        ok('good'),
        {
          id: 'boom',
          label: 'Boom',
          run: () => {
            throw new Error('exploded');
          },
        },
        { id: 'hang', label: 'Hang', run: () => new Promise(() => {}) },
        { id: 'junk', label: 'Junk', run: () => ({ status: 'great' }) as never },
        { id: 'nofn', label: 'No fn' } as never,
        null as never,
      ],
      { timeoutMs: 30 },
    );
    const by = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(by.good!.status).toBe('ok');
    expect(by.boom!.status).toBe('failing');
    expect(by.boom!.message).toContain('exploded');
    expect(by.hang!.status).toBe('failing');
    expect(by.hang!.message).toContain('timed out');
    expect(by.junk!.status).toBe('failing');
    expect(by.nofn!.status).toBe('failing');
    expect(report.checks).toHaveLength(6);
    expect(report.status).toBe('failing');
  });

  it('lets one check set its own timeout', async () => {
    const report = await runHealthChecks(
      [{ id: 'x', label: 'X', timeoutMs: 10, run: () => new Promise(() => {}) }],
      { timeoutMs: 5000 },
    );
    expect(report.checks[0]!.message).toContain('10 ms');
  });

  it('removes secrets and connection strings from every text', async () => {
    const report = await runHealthChecks(
      [
        {
          id: 'leaky',
          label: 'Leaky',
          run: () => ({
            status: 'warning',
            message: 'cannot reach postgres://user:hunter2pass@db.example.com:5432/app',
            hint: 'the token abcd-secret-1234 is wrong',
          }),
        },
        {
          id: 'throws',
          label: 'Throws',
          run: () => {
            throw new Error('failed with abcd-secret-1234');
          },
        },
      ],
      { secrets: ['abcd-secret-1234'] },
    );
    const text = JSON.stringify(report);
    expect(text).not.toContain('hunter2pass');
    expect(text).not.toContain('abcd-secret-1234');
    expect(text).toContain('[redacted]');
  });

  it('computes the worst status', () => {
    expect(worstStatus([])).toBe('ok');
    expect(worstStatus(['ok', 'warning'])).toBe('warning');
    expect(worstStatus(['warning', 'failing', 'ok'])).toBe('failing');
  });

  it('shortens long texts', () => {
    expect(redactHealthText('x'.repeat(1000)).length).toBeLessThanOrEqual(300);
  });
});
