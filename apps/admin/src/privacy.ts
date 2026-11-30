import { ApiError, request, toError } from './api.js';

export interface PrivacyExport {
  generatedAt: string;
  email: string;
  user: { id: number; email: string; displayName: string; role: string } | null;
  content: Array<{ id: number; title: string; type: string; status: string }>;
  contactSubmissions: Array<{ id: number; name: string; message: string; createdAt: string }>;
  apiTokens: Array<{ id: number; name: string }>;
  counts: Record<string, number>;
}

export interface PrivacyErasure {
  email: string;
  userAnonymised: boolean;
  contentKept: number;
  contactDeleted: number;
  tokensRevoked: number;
  sessionsEnded: number;
}

export interface AuditEntry {
  id: number;
  action: string;
  actorId: number | null;
  subject: string | null;
  counts: Record<string, number>;
  createdAt: string;
}

export interface AuditPage {
  total: number;
  page: number;
  pageSize: number;
  entries: AuditEntry[];
}

/** An API error that may carry the server's `field` and `message`. */
export class PrivacyApiError extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly field?: string | undefined,
    readonly detail?: string | undefined,
  ) {
    super(status, code);
  }
}

async function failure(res: Response): Promise<PrivacyApiError> {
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
  return new PrivacyApiError(error.status, error.code, field, detail);
}

/** Everything stored about an address: the parsed data and the exact text to save as a file. */
export async function exportPersonalData(
  email: string,
): Promise<{ data: PrivacyExport; text: string }> {
  const res = await request(`/api/v1/privacy/export?email=${encodeURIComponent(email.trim())}`);
  if (!res.ok) throw await failure(res);
  const text = await res.text();
  return { data: JSON.parse(text) as PrivacyExport, text };
}

export async function erasePersonalData(
  email: string,
  confirm: string,
  csrfToken: string,
): Promise<PrivacyErasure> {
  const res = await request('/api/v1/privacy/erase', {
    method: 'POST',
    headers: { 'x-csrf-token': csrfToken },
    body: JSON.stringify({ email: email.trim(), confirm: confirm.trim() }),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as PrivacyErasure;
}

export async function fetchAudit(page = 1): Promise<AuditPage> {
  const res = await request(`/api/v1/privacy/audit?page=${Math.max(1, Math.floor(page))}`);
  if (!res.ok) throw await failure(res);
  return (await res.json()) as AuditPage;
}

/** Days after which contact messages are deleted (0 = kept), or `null` without `manage_options`. */
export async function fetchRetention(): Promise<number | null> {
  const res = await request('/api/v1/privacy/retention');
  if (res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw await failure(res);
  return ((await res.json()) as { contactRetentionDays: number }).contactRetentionDays;
}

export async function saveRetention(days: number, csrfToken: string): Promise<number> {
  const res = await request('/api/v1/privacy/retention', {
    method: 'PUT',
    headers: { 'x-csrf-token': csrfToken },
    body: JSON.stringify({ contactRetentionDays: days }),
  });
  if (!res.ok) throw await failure(res);
  return ((await res.json()) as { contactRetentionDays: number }).contactRetentionDays;
}

/** The retention field's text as a whole number of days (empty means off), or `null` if invalid. */
export function parseDaysInput(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days <= 3650 ? days : null;
}

const COUNT_LABELS: Record<string, [string, string]> = {
  user: ['account', 'accounts'],
  content: ['content item', 'content items'],
  contentKept: ['content item kept', 'content items kept'],
  contactSubmissions: ['contact message', 'contact messages'],
  contactDeleted: ['contact message deleted', 'contact messages deleted'],
  apiTokens: ['API token', 'API tokens'],
  sessions: ['session ended', 'sessions ended'],
};

/** `{ user: 1, contactDeleted: 2 }` as "1 account, 2 contact messages deleted". */
export function describeCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts).map(([key, n]) => {
    const [one, many] = COUNT_LABELS[key] ?? [key, key];
    return `${n} ${n === 1 ? one : many}`;
  });
  return parts.length > 0 ? parts.join(', ') : 'nothing';
}

export function describeAction(action: string): string {
  switch (action) {
    case 'export':
      return 'Exported';
    case 'erase':
      return 'Erased';
    case 'retention':
      return 'Retention job';
    default:
      return action;
  }
}

/** A sentence a person can act on, for an error from the privacy API. */
export function describePrivacyError(error: unknown): string {
  if (error instanceof PrivacyApiError) {
    if (error.detail && (error.status === 400 || error.status === 409)) return error.detail;
    switch (error.status) {
      case 401:
        return 'Sign in again to continue.';
      case 403:
        return 'You need permission to manage site options.';
    }
  }
  return 'Something went wrong. Try again.';
}
