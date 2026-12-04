import {
  runHealthChecks,
  type Capabilities,
  type HealthCheckDefinition,
  type HookRegistry,
  type Logger,
} from '@nodepress/core';
import { Hono } from 'hono';
import type { Auth, AuthEnv } from './auth.js';

export interface HealthRoutesOptions {
  /** The built-in checks (see `buildHealthChecks`). Called for every request. */
  checks: () => HealthCheckDefinition[];
  capabilities: Capabilities;
  /** Secret values that must never appear in the answer, whatever a check says. */
  secrets?: () => string[];
  /** Per-check timeout in milliseconds (default 5000). */
  timeoutMs?: number;
  logger?: Logger;
}

/**
 * `GET /api/v1/health/details` (`manage_options`): every check with its status, a message and a
 * fix hint. The public `/healthz` stays minimal. Plugins add checks with the `health:checks`
 * filter; a throwing filter keeps the built-in checks, and a throwing check is shown as failing.
 */
export function createHealthRoutes(
  auth: Auth,
  hooks: Pick<HookRegistry, 'applyFilters'>,
  options: HealthRoutesOptions,
): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use('*', auth.originGuard);
  routes.use('*', auth.authenticate);
  routes.use('*', async (c, next) => {
    if (!(await options.capabilities.can(c.get('principal')!.user, 'manage_options'))) {
      return c.json({ error: 'forbidden' }, 403);
    }
    await next();
  });

  routes.get('/details', async (c) => {
    const builtIn = options.checks();
    let definitions = builtIn;
    try {
      const filtered = await hooks.applyFilters('health:checks', builtIn);
      if (Array.isArray(filtered)) definitions = filtered;
    } catch (error) {
      options.logger?.warn(`health:checks filter failed: ${String(error)}`);
    }
    const report = await runHealthChecks(definitions, {
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      secrets: options.secrets?.() ?? [],
    });
    return c.json({ ...report, checkedAt: new Date().toISOString() });
  });

  return routes;
}
