import { request, toError } from './api.js';

/** Whether the server can send reset emails (the "Forgot password?" link is offered only then). */
export async function fetchResetAvailable(): Promise<boolean> {
  try {
    const res = await request('/api/v1/auth/features');
    if (!res.ok) return false;
    const body = (await res.json()) as { passwordReset?: unknown };
    return body.passwordReset === true;
  } catch {
    return false;
  }
}

export async function requestPasswordReset(email: string): Promise<void> {
  const res = await request('/api/v1/auth/password-reset', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw await toError(res);
}

export async function confirmPasswordReset(token: string, password: string): Promise<void> {
  const res = await request('/api/v1/auth/password-reset/confirm', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  });
  if (!res.ok) throw await toError(res);
}

/** The `token` parameter of a reset link's query string, or `''`. */
export function tokenFromSearch(search: string): string {
  return new URLSearchParams(search).get('token')?.trim() ?? '';
}

/** What is wrong with a new password pair, or `null` when it can be sent. */
export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length === 0) return 'Enter a new password.';
  if (password.length > 1024) return 'The password is too long (at most 1024 characters).';
  if (password !== confirm) return 'The two passwords do not match.';
  return null;
}

/** A sentence a person can act on, for an error from the reset endpoints. */
export function describeResetError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case 'invalid_token':
      return 'This reset link is invalid or has expired. Ask for a new one.';
    case 'rate_limited':
      return 'Too many attempts. Wait a while and try again.';
    case 'not_implemented':
      return 'Password reset by email is not set up on this site. Ask the administrator.';
    case 'invalid_request':
      return 'Check the details you entered and try again.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
