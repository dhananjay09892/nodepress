import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHealth, statusWord, summarizeHealth } from './health.js';

afterEach(() => vi.unstubAllGlobals());

describe('summarizeHealth', () => {
  it('says all is well', () => {
    expect(summarizeHealth([{ status: 'ok' }, { status: 'ok' }])).toBe('All 2 checks are OK.');
  });
  it('counts failures and warnings', () => {
    expect(summarizeHealth([{ status: 'ok' }, { status: 'warning' }, { status: 'failing' }])).toBe(
      '1 failing, 1 warning, 1 OK.',
    );
  });
});

describe('statusWord', () => {
  it('uses words', () => {
    expect(statusWord('ok')).toBe('OK');
    expect(statusWord('warning')).toBe('Warning');
    expect(statusWord('failing')).toBe('Failing');
  });
});

describe('fetchHealth', () => {
  it('returns null on 403 and the details on 200', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 403 }));
    expect(await fetchHealth()).toBeNull();
    const body = { status: 'ok', checks: [], checkedAt: 'now' };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 200 }));
    expect(await fetchHealth()).toEqual(body);
  });
  it('throws on a server error', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
    await expect(fetchHealth()).rejects.toBeDefined();
  });
});
