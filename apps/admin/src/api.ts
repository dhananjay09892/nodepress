import { t } from './i18n.js';
export interface SessionUser {
  id: number;
  email: string;
  displayName: string;
  role: string;
}

/** The signed-in user plus the CSRF token to send with every cookie-authenticated write. */
export interface Session {
  user: SessionUser;
  csrfToken: string;
}

/** One rejected custom field value: its path (`links[2].url`) and what is wrong with it. */
export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly issues: FieldIssue[] = [],
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return fetch(path, { ...init, headers, credentials: 'same-origin' });
}

export async function toError(res: Response): Promise<ApiError> {
  let code = 'request_failed';
  let issues: FieldIssue[] = [];
  try {
    const body = (await res.json()) as { error?: unknown; issues?: unknown };
    if (typeof body.error === 'string') code = body.error;
    if (Array.isArray(body.issues)) {
      issues = (body.issues as unknown[]).filter(
        (issue): issue is FieldIssue =>
          typeof (issue as FieldIssue | null)?.path === 'string' &&
          typeof (issue as FieldIssue).message === 'string',
      );
    }
  } catch {
    // Not JSON (for example a proxy error page); keep the generic code.
  }
  return new ApiError(res.status, code, issues);
}

/** The current session, or `null` when nobody is signed in. */
export async function fetchSession(): Promise<Session | null> {
  const res = await request('/api/v1/auth/me');
  if (res.status === 401) return null;
  if (!res.ok) throw await toError(res);
  const body = (await res.json()) as { user: SessionUser; csrfToken: string };
  return { user: body.user, csrfToken: body.csrfToken };
}

/** The password was right but a second step is needed; no session exists yet. */
export interface TwoFactorChallenge {
  /** Factor ids: `totp`, `recovery`, or ones a plugin added. */
  factors: string[];
  challenge: string;
}

export function isChallenge(result: Session | TwoFactorChallenge): result is TwoFactorChallenge {
  return 'challenge' in result;
}

export async function login(
  email: string,
  password: string,
): Promise<Session | TwoFactorChallenge> {
  const res = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw await toError(res);
  const body = (await res.json()) as Session & TwoFactorChallenge & { twoFactorRequired?: boolean };
  if (body.twoFactorRequired === true) {
    return { factors: body.factors, challenge: body.challenge };
  }
  return { user: body.user, csrfToken: body.csrfToken };
}

export async function logout(csrfToken: string): Promise<void> {
  const res = await request('/api/v1/auth/logout', {
    method: 'POST',
    headers: { 'x-csrf-token': csrfToken },
  });
  if (!res.ok) throw await toError(res);
}

/** A sentence a person can act on, for an error from the API. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'invalid_credentials':
        return t('error.invalid_credentials');
      case 'rate_limited':
        return t('error.rate_limited');
      case 'invalid_request':
        return t('error.invalid_request');
      case 'forbidden':
        return t('error.forbidden');
      case 'invalid_code':
        return t('error.invalid_code');
      case 'invalid_challenge':
        return t('error.invalid_challenge');
      default:
        return t('error.generic');
    }
  }
  return t('error.network');
}
