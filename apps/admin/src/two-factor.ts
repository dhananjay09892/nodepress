import { ApiError, request, toError, type Session } from './api.js';
import { failure, ProfileApiError } from './profile.js';

export interface TwoFactorStatus {
  enabled: boolean;
  recoveryCodesRemaining: number;
  /** An administrator who has to turn it on before doing anything else. */
  setupRequired: boolean;
}

/** The signed-in user's status, or `null` when the site has two-factor turned off (501). */
export async function fetchTwoFactorStatus(): Promise<TwoFactorStatus | null> {
  const res = await request('/api/v1/auth/2fa');
  if (res.status === 501) return null;
  if (!res.ok) throw await toError(res);
  return (await res.json()) as TwoFactorStatus;
}

/** Whether the site offers two-factor authentication at all. */
export async function fetchTwoFactorFeature(): Promise<boolean> {
  const res = await request('/api/v1/auth/features');
  if (!res.ok) throw await toError(res);
  return ((await res.json()) as { twoFactor?: boolean }).twoFactor === true;
}

async function send<T>(path: string, method: string, csrfToken: string, body?: object): Promise<T> {
  const res = await request(path, {
    method,
    headers: { 'x-csrf-token': csrfToken },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

/** Starts set-up. The secret is in this reply only; keep it in memory and never persist it. */
export function beginSetup(
  currentPassword: string,
  csrfToken: string,
): Promise<{ secret: string; otpauthUri: string }> {
  return send('/api/v1/auth/2fa/setup', 'POST', csrfToken, { currentPassword });
}

/** Turns it on with a first code; returns the recovery codes, which are shown once. */
export async function confirmSetup(code: string, csrfToken: string): Promise<string[]> {
  const body = await send<{ recoveryCodes: string[] }>(
    '/api/v1/auth/2fa/confirm',
    'POST',
    csrfToken,
    { code },
  );
  return body.recoveryCodes;
}

export async function disableTwoFactor(
  input: { currentPassword: string; factor: string; code: string },
  csrfToken: string,
): Promise<void> {
  await send('/api/v1/auth/2fa/disable', 'POST', csrfToken, input);
}

/** The second login step. */
export async function submitSecondStep(
  challenge: string,
  factor: string,
  code: string,
): Promise<Session> {
  const res = await request('/api/v1/auth/login/2fa', {
    method: 'POST',
    body: JSON.stringify({ challenge, factor, code }),
  });
  if (!res.ok) throw await toError(res);
  const { user, csrfToken } = (await res.json()) as Session;
  return { user, csrfToken };
}

/** For an administrator: switches off another user's two-factor. False when it was not on. */
export async function resetUserTwoFactor(userId: number, csrfToken: string): Promise<boolean> {
  const body = await send<{ twoFactorReset: boolean }>(
    `/api/v1/users/${userId}/2fa`,
    'DELETE',
    csrfToken,
  );
  return body.twoFactorReset;
}

export function isSetupRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'two_factor_setup_required';
}

/** A sentence for an error from the two-factor routes. */
export function describeTwoFactorError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'invalid_code':
        return 'That code is not valid. Check the clock on your phone and try the next one.';
      case 'invalid_credentials':
        return 'The current password is not correct.';
      case 'rate_limited':
        return 'Too many attempts. Wait a few minutes and try again.';
      case 'two_factor_required':
        return 'Administrators must use two-factor authentication on this site.';
      case 'already_enabled':
        return 'Two-factor authentication is already on. Reload the page.';
      case 'forbidden':
        return 'You do not have permission to do that.';
      case 'unauthenticated':
        return 'Your session has ended. Sign in again.';
    }
    if (error instanceof ProfileApiError && error.status === 400 && error.detail) {
      return error.detail;
    }
  }
  return 'Something went wrong. Please try again.';
}
