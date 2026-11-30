import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeAction,
  describeCounts,
  describePrivacyError,
  erasePersonalData,
  exportPersonalData,
  fetchRetention,
  parseDaysInput,
  PrivacyApiError,
  saveRetention,
} from './privacy.js';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body?: unknown) {
  const fn = vi.fn(
    async (_path: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body ?? {}), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('exportPersonalData', () => {
  it('encodes the address and returns the data with its exact text', async () => {
    const data = { email: 'a+b@example.com', counts: { user: 0 } };
    const fetchFn = stubFetch(200, data);
    const result = await exportPersonalData(' a+b@example.com ');
    expect(fetchFn.mock.calls[0]![0]).toBe('/api/v1/privacy/export?email=a%2Bb%40example.com');
    expect(result.data).toEqual(data);
    expect(JSON.parse(result.text)).toEqual(data);
  });

  it('throws an error that carries the field and message', async () => {
    stubFetch(400, { error: 'invalid_request', field: 'email', message: 'Enter a valid email.' });
    const error = await exportPersonalData('x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PrivacyApiError);
    expect(error).toMatchObject({ status: 400, field: 'email', detail: 'Enter a valid email.' });
    expect(describePrivacyError(error)).toBe('Enter a valid email.');
  });
});

describe('erasePersonalData', () => {
  it('posts the address and confirmation with the CSRF token', async () => {
    const fetchFn = stubFetch(200, { userAnonymised: false, contactDeleted: 1 });
    await erasePersonalData(' a@example.com ', ' a@example.com ', 'csrf-1');
    const [path, init] = fetchFn.mock.calls[0]!;
    expect(path).toBe('/api/v1/privacy/erase');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('csrf-1');
    expect(JSON.parse(init?.body as string)).toEqual({
      email: 'a@example.com',
      confirm: 'a@example.com',
    });
  });
});

describe('retention', () => {
  it('reads the days, and null without permission', async () => {
    stubFetch(200, { contactRetentionDays: 30 });
    expect(await fetchRetention()).toBe(30);
    stubFetch(403, { error: 'forbidden' });
    expect(await fetchRetention()).toBeNull();
  });

  it('saves the days', async () => {
    const fetchFn = stubFetch(200, { contactRetentionDays: 90 });
    expect(await saveRetention(90, 'csrf-1')).toBe(90);
    expect(fetchFn.mock.calls[0]![1]?.method).toBe('PUT');
  });

  it('reads the field text', () => {
    expect(parseDaysInput('')).toBe(0);
    expect(parseDaysInput(' 30 ')).toBe(30);
    expect(parseDaysInput('0')).toBe(0);
    expect(parseDaysInput('-1')).toBeNull();
    expect(parseDaysInput('1.5')).toBeNull();
    expect(parseDaysInput('4000')).toBeNull();
    expect(parseDaysInput('abc')).toBeNull();
  });
});

describe('wording', () => {
  it('describes counts with singular and plural forms', () => {
    expect(describeCounts({ user: 1, contactDeleted: 2, apiTokens: 0 })).toBe(
      '1 account, 2 contact messages deleted, 0 API tokens',
    );
    expect(describeCounts({})).toBe('nothing');
    expect(describeAction('erase')).toBe('Erased');
  });

  it('gives a readable message for permission errors and unknown failures', () => {
    expect(describePrivacyError(new PrivacyApiError(403, 'forbidden'))).toMatch(/permission/);
    expect(describePrivacyError(new Error('x'))).toBe('Something went wrong. Try again.');
  });
});
