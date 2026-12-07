import { request, toError } from './api.js';

export type HealthStatus = 'ok' | 'warning' | 'failing';

export interface HealthCheck {
  id: string;
  label: string;
  status: HealthStatus;
  message: string;
  hint?: string;
  durationMs: number;
}

export interface HealthDetails {
  status: HealthStatus;
  checks: HealthCheck[];
  checkedAt: string;
}

const STATUS_WORDS: Record<HealthStatus, string> = {
  ok: 'OK',
  warning: 'Warning',
  failing: 'Failing',
};

/** The word shown for a status (status is never shown by colour alone). */
export function statusWord(status: HealthStatus): string {
  return STATUS_WORDS[status] ?? 'Failing';
}

/** One sentence for the summary line, for example "2 warnings, 1 failing, 9 OK". */
export function summarizeHealth(checks: readonly Pick<HealthCheck, 'status'>[]): string {
  const count = (status: HealthStatus) => checks.filter((c) => c.status === status).length;
  const failing = count('failing');
  const warnings = count('warning');
  if (failing === 0 && warnings === 0) return `All ${checks.length} checks are OK.`;
  const parts: string[] = [];
  if (failing) parts.push(`${failing} failing`);
  if (warnings) parts.push(`${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`);
  parts.push(`${count('ok')} OK`);
  return `${parts.join(', ')}.`;
}

/** The details, or `null` when the user may not see them (403) or the API is off (404). */
export async function fetchHealth(): Promise<HealthDetails | null> {
  const res = await request('/api/v1/health/details');
  if (res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  return (await res.json()) as HealthDetails;
}
