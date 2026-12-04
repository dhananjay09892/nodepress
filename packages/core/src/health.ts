/**
 * The site health check runner. It has no dependencies on the rest of the core so it can be
 * tested on its own: every check runs in parallel with its own timeout, a check that throws,
 * hangs or answers nonsense becomes a failing result, and everything that reaches the output
 * is cleaned of connection strings and of the secret values it is told about.
 */

export type HealthStatus = 'ok' | 'warning' | 'failing';

export interface HealthCheckResult {
  status: HealthStatus;
  /** One short sentence saying what was found. */
  message: string;
  /** A short hint on how to fix it (for warnings and failures). */
  hint?: string;
}

export interface HealthCheckDefinition {
  /** Stable identifier, for example `database`. Plugins should prefix theirs (`my-plugin:cache`). */
  id: string;
  /** Name shown on the screen. */
  label: string;
  /** Overrides the default timeout for this check. */
  timeoutMs?: number;
  run(): HealthCheckResult | Promise<HealthCheckResult>;
}

export interface HealthCheckReport extends HealthCheckResult {
  id: string;
  label: string;
  durationMs: number;
}

export interface HealthReport {
  /** The worst status among the checks. */
  status: HealthStatus;
  checks: HealthCheckReport[];
}

declare module './hooks.js' {
  interface FilterMap {
    /**
     * The site health checks. Add entries (or remove some) to extend the Site health screen;
     * a check that throws or takes too long is shown as failing and never breaks the screen.
     */
    'health:checks': { value: HealthCheckDefinition[]; context: undefined };
  }
}

export const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
export const MAX_HEALTH_TEXT_LENGTH = 300;

const URL_WITH_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]*@\S*/gi;
const URL_ANY = /\b(?:postgres(?:ql)?|libsql|mysql|redis|amqp|smtps?|mongodb(?:\+srv)?):\/\/\S*/gi;

/** Removes connection strings and the given secret values from text meant for the screen. */
export function redactHealthText(text: string, secrets: readonly string[] = []): string {
  let out = String(text).replace(URL_WITH_CREDENTIALS, '[redacted]').replace(URL_ANY, '[redacted]');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4)
      out = out.split(secret).join('[redacted]');
  }
  return out.length > MAX_HEALTH_TEXT_LENGTH ? `${out.slice(0, MAX_HEALTH_TEXT_LENGTH - 1)}…` : out;
}

const STATUSES: readonly string[] = ['ok', 'warning', 'failing'];
const RANK: Record<HealthStatus, number> = { ok: 0, warning: 1, failing: 2 };

export function worstStatus(statuses: readonly HealthStatus[]): HealthStatus {
  return statuses.reduce<HealthStatus>((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok');
}

export interface RunHealthChecksOptions {
  /** Default timeout per check (5 s). */
  timeoutMs?: number;
  /** Values that must never appear in the output (secrets, passwords, tokens). */
  secrets?: readonly string[];
  now?: () => number;
}

async function runOne(
  definition: HealthCheckDefinition,
  index: number,
  options: RunHealthChecksOptions,
): Promise<HealthCheckReport> {
  const now = options.now ?? Date.now;
  const secrets = options.secrets ?? [];
  const clean = (text: unknown): string => redactHealthText(String(text ?? ''), secrets);
  const raw = definition as Partial<HealthCheckDefinition> | null;
  const id = typeof raw?.id === 'string' && raw.id ? clean(raw.id) : `check-${index + 1}`;
  const label = typeof raw?.label === 'string' && raw.label ? clean(raw.label) : id;
  const started = now();
  const finish = (result: HealthCheckResult): HealthCheckReport => ({
    id,
    label,
    status: result.status,
    message: clean(result.message),
    ...(result.hint ? { hint: clean(result.hint) } : {}),
    durationMs: Math.max(0, now() - started),
  });
  const run = raw?.run;
  if (!raw || typeof run !== 'function') {
    return finish({
      status: 'failing',
      message: 'This check is not valid.',
      hint: 'The plugin that added it must give the check an id, a label and a run() function.',
    });
  }
  const limit =
    typeof raw.timeoutMs === 'number' && raw.timeoutMs > 0
      ? raw.timeoutMs
      : (options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${limit} ms`)), limit);
    });
    const result = await Promise.race([Promise.resolve().then(() => run.call(raw)), timeout]);
    if (
      !result ||
      typeof result !== 'object' ||
      !STATUSES.includes(result.status) ||
      typeof result.message !== 'string'
    ) {
      return finish({
        status: 'failing',
        message: 'The check answered in an unknown format.',
        hint: 'A check must return { status: "ok" | "warning" | "failing", message }.',
      });
    }
    return finish(result);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return finish({
      status: 'failing',
      message: `The check could not finish: ${reason}`,
      hint: 'See the server log; if a plugin added this check, it may need an update.',
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Runs all checks in parallel and returns their reports in the order given. Never throws. */
export async function runHealthChecks(
  definitions: readonly HealthCheckDefinition[],
  options: RunHealthChecksOptions = {},
): Promise<HealthReport> {
  const list = Array.isArray(definitions) ? definitions : [];
  const checks = await Promise.all(list.map((definition, i) => runOne(definition, i, options)));
  return { status: worstStatus(checks.map((c) => c.status)), checks };
}
