import { ApiError, request, toError } from './api.js';

export interface ProfileUser {
  id: number;
  email: string;
  displayName: string;
  role: string;
}

export interface ApiTokenItem {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

/** An API error that may carry the server's `field` and `message`. */
export class ProfileApiError extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly field?: string | undefined,
    readonly detail?: string | undefined,
  ) {
    super(status, code);
  }
}

/** The error for a failed response, with the server's `field` and `message`. */
export async function failure(res: Response): Promise<ProfileApiError> {
  let field: string | undefined;
  let detail: string | undefined;
  try {
    const data = (await res.clone().json()) as { field?: unknown; message?: unknown };
    if (typeof data.field === 'string') field = data.field;
    if (typeof data.message === 'string') detail = data.message;
  } catch {
    // Not JSON; the generic code is enough.
  }
  const error = await toError(res);
  return new ProfileApiError(error.status, error.code, field, detail);
}

/** A sentence for an error from the profile or token routes. */
export function describeProfileError(error: unknown): string {
  if (error instanceof ProfileApiError) {
    if (error.detail && error.status === 400) return error.detail;
    switch (error.code) {
      case 'invalid_credentials':
        return 'The current password is not correct.';
      case 'duplicate_email':
        return 'Another account already uses that email address.';
      case 'rate_limited':
        return 'Too many attempts. Wait a few minutes and try again.';
      case 'unauthenticated':
        return 'Your session has ended. Sign in again.';
    }
  }
  return 'Something went wrong. Please try again.';
}

export interface ProfileChange {
  displayName?: string;
  email?: string;
  newPassword?: string;
  currentPassword?: string;
}

/** Saves profile changes. A new password ends every other session; the reply carries the new CSRF token. */
export async function updateProfile(
  change: ProfileChange,
  csrfToken: string,
): Promise<{ user: ProfileUser; csrfToken: string }> {
  const res = await request('/api/v1/auth/me', {
    method: 'PATCH',
    headers: { 'x-csrf-token': csrfToken },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as { user: ProfileUser; csrfToken: string };
}

/** The user's tokens, or `null` when the server has tokens turned off (404). */
export async function fetchTokens(): Promise<ApiTokenItem[] | null> {
  const res = await request('/api/v1/tokens');
  if (res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  return ((await res.json()) as { tokens: ApiTokenItem[] }).tokens;
}

/** Creates a token. The secret is in the reply only; keep it in memory and never persist it. */
export async function createToken(
  name: string,
  csrfToken: string,
): Promise<{ token: string; record: ApiTokenItem }> {
  const res = await request('/api/v1/tokens', {
    method: 'POST',
    headers: { 'x-csrf-token': csrfToken },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as { token: string; record: ApiTokenItem };
}

export async function revokeToken(id: number, csrfToken: string): Promise<void> {
  const res = await request(`/api/v1/tokens/${id}`, {
    method: 'DELETE',
    headers: { 'x-csrf-token': csrfToken },
  });
  if (!res.ok) throw await toError(res);
}
