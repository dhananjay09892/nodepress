import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.js';
import {
  confirmPasswordReset,
  describeResetError,
  fetchResetAvailable,
  requestPasswordReset,
  tokenFromSearch,
  validateNewPassword,
} from './password-reset.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('password reset client', () => {
  it('reads availability and treats any failure as unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ passwordReset: true })),
    );
    expect(await fetchResetAvailable()).toBe(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ passwordReset: false })),
    );
    expect(await fetchResetAvailable()).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({}, 404)),
    );
    expect(await fetchResetAvailable()).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    expect(await fetchResetAvailable()).toBe(false);
  });

  it('posts the email and the confirmation as JSON', async () => {
    const fn = vi.fn(async (_i: string, _init?: RequestInit) => json({}, 202));
    vi.stubGlobal('fetch', fn);
    await requestPasswordReset('a@example.test');
    expect(fn.mock.calls[0]?.[0]).toBe('/api/v1/auth/password-reset');
    expect(JSON.parse(String(fn.mock.calls[0]?.[1]?.body))).toEqual({ email: 'a@example.test' });
    await confirmPasswordReset('npr_x', 'pw');
    expect(fn.mock.calls[1]?.[0]).toBe('/api/v1/auth/password-reset/confirm');
    expect(JSON.parse(String(fn.mock.calls[1]?.[1]?.body))).toEqual({
      token: 'npr_x',
      password: 'pw',
    });
  });

  it('throws an ApiError with the server code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: 'invalid_token' }, 400)),
    );
    await expect(confirmPasswordReset('t', 'p')).rejects.toMatchObject({ code: 'invalid_token' });
  });
});

describe('form helpers', () => {
  it('reads the token from a query string', () => {
    expect(tokenFromSearch('?token=npr_abc')).toBe('npr_abc');
    expect(tokenFromSearch('')).toBe('');
    expect(tokenFromSearch('?other=1')).toBe('');
  });

  it('validates the new password pair', () => {
    expect(validateNewPassword('', '')).toMatch(/Enter/);
    expect(validateNewPassword('a', 'b')).toMatch(/do not match/);
    expect(validateNewPassword('x'.repeat(1025), 'x'.repeat(1025))).toMatch(/too long/);
    expect(validateNewPassword('good one', 'good one')).toBeNull();
  });

  it('describes errors in plain words', () => {
    expect(describeResetError(new ApiError(400, 'invalid_token'))).toMatch(/expired/);
    expect(describeResetError(new ApiError(429, 'rate_limited'))).toMatch(/Too many/);
    expect(describeResetError(new ApiError(501, 'not_implemented'))).toMatch(/not set up/);
    expect(describeResetError(new Error('x'))).toMatch(/Something went wrong/);
  });
});
