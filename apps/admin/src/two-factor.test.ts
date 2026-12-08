import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.js';
import {
  factorChoices,
  groupSecret,
  recoveryCodesText,
  validateCode,
} from './two-factor-form.js';
import {
  beginSetup,
  describeTwoFactorError,
  disableTwoFactor,
  fetchTwoFactorStatus,
  isSetupRequired,
  resetUserTwoFactor,
  submitSecondStep,
} from './two-factor.js';

function stubFetch(body: unknown, status = 200) {
  const fn = vi.fn(
    async (_input: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('two-factor form helpers', () => {
  it('wants six digits from an authenticator app, spaces allowed', () => {
    expect(validateCode('totp', ' 123 456 ')).toBeNull();
    expect(validateCode('totp', '12345')).toMatch(/6 digits/);
    expect(validateCode('totp', 'abcdef')).toMatch(/6 digits/);
  });

  it('wants ten letters or digits for a recovery code, hyphens and case ignored', () => {
    expect(validateCode('recovery', 'k7m2p-9xq4t')).toBeNull();
    expect(validateCode('recovery', 'K7M2P')).toMatch(/recovery code/);
  });

  it('only asks a plugin factor for something of a sendable length', () => {
    expect(validateCode('sms', 'anything')).toBeNull();
    expect(validateCode('sms', '  ')).toBe('Enter the code.');
    expect(validateCode('sms', 'x'.repeat(65))).toMatch(/at most 64/);
  });

  it('starts with the app code and offers the others', () => {
    expect(factorChoices(['totp', 'recovery'])).toEqual({
      initial: 'totp',
      recovery: true,
      others: [],
    });
    expect(factorChoices(['sms', 'totp'])).toEqual({
      initial: 'totp',
      recovery: false,
      others: ['sms'],
    });
    expect(factorChoices(['email'])).toEqual({ initial: 'email', recovery: false, others: [] });
    expect(factorChoices(['recovery']).initial).toBe('recovery');
  });

  it('groups the text key in fours', () => {
    expect(groupSecret('JBSWY3DPEHPK3PXPAB')).toBe('JBSW Y3DP EHPK 3PXP AB');
  });

  it('writes the recovery codes as a text file naming the account', () => {
    const text = recoveryCodesText(['AAAAA-BBBBB', 'CCCCC-DDDDD'], 'ada@example.com');
    expect(text).toContain('ada@example.com');
    expect(text).toContain('AAAAA-BBBBB\nCCCCC-DDDDD\n');
  });
});

describe('two-factor API client', () => {
  it('reads the status, and null when the site has the feature off', async () => {
    const status = { enabled: false, recoveryCodesRemaining: 0, setupRequired: true };
    stubFetch(status);
    expect(await fetchTwoFactorStatus()).toEqual(status);
    stubFetch({ error: 'not_implemented' }, 501);
    expect(await fetchTwoFactorStatus()).toBeNull();
  });

  it('sends the password and CSRF token to start set-up', async () => {
    const fetchFn = stubFetch({ secret: 'ABC', otpauthUri: 'otpauth://totp/x' });
    await beginSetup('pw', 'csrf1');
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('/api/v1/auth/2fa/setup');
    expect(init?.body).toBe(JSON.stringify({ currentPassword: 'pw' }));
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('csrf1');
  });

  it('sends the factor with the second login step and when disabling', async () => {
    const user = { id: 1, email: 'a@example.test', displayName: 'A', role: 'editor' };
    let fetchFn = stubFetch({ user, csrfToken: 'c', expiresAt: 'x' });
    expect(await submitSecondStep('ticket', 'recovery', 'AAAAA-BBBBB')).toEqual({
      user,
      csrfToken: 'c',
    });
    expect(fetchFn.mock.calls[0]?.[0]).toBe('/api/v1/auth/login/2fa');
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toEqual({
      challenge: 'ticket',
      factor: 'recovery',
      code: 'AAAAA-BBBBB',
    });
    fetchFn = stubFetch({ enabled: false });
    await disableTwoFactor({ currentPassword: 'pw', factor: 'totp', code: '123456' }, 'c');
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toEqual({
      currentPassword: 'pw',
      factor: 'totp',
      code: '123456',
    });
  });

  it("resets another user's two-factor", async () => {
    const fetchFn = stubFetch({ twoFactorReset: true });
    expect(await resetUserTwoFactor(7, 'c')).toBe(true);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('/api/v1/users/7/2fa');
    expect(fetchFn.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('explains errors and recognises the set-up gate', async () => {
    stubFetch({ error: 'invalid_code', message: 'That code is not valid' }, 400);
    const error = await beginSetup('pw', 'c').catch((e: unknown) => e);
    expect(describeTwoFactorError(error)).toMatch(/code is not valid/);
    expect(describeTwoFactorError(new ApiError(403, 'invalid_credentials'))).toMatch(/password/);
    expect(describeTwoFactorError(new ApiError(429, 'rate_limited'))).toMatch(/Too many/);
    expect(describeTwoFactorError(new Error('x'))).toMatch(/went wrong/);
    expect(isSetupRequired(new ApiError(403, 'two_factor_setup_required'))).toBe(true);
    expect(isSetupRequired(new ApiError(403, 'forbidden'))).toBe(false);
  });
});
