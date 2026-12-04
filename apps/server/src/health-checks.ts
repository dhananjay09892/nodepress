import type { HealthCheckDefinition, HealthCheckResult, MailAdapter } from '@nodepress/core';

/** What the mail check knows about the last attempt to send. */
export interface MailSendRecord {
  at: Date;
  ok: boolean;
}

/** Wraps a mail adapter and remembers whether the last send worked (for the health screen). */
export function recordMailResults(adapter: MailAdapter, now: () => Date = () => new Date()) {
  let last: MailSendRecord | undefined;
  const wrapped: MailAdapter = {
    async send(message) {
      try {
        await adapter.send(message);
        last = { at: now(), ok: true };
      } catch (error) {
        last = { at: now(), ok: false };
        throw error;
      }
    },
  };
  return { adapter: wrapped, last: (): MailSendRecord | undefined => last };
}

interface QueueJob {
  runAt: Date;
}

/** Everything the built-in checks look at. Each part is optional so a minimal site still works. */
export interface HealthChecksDeps {
  database: {
    ping(): Promise<boolean>;
    migrations(): Promise<{ total: number; applied: number; current: boolean }>;
  };
  jobs?: {
    list(query: { status: 'pending' | 'failed'; limit: number }): Promise<QueueJob[]>;
  };
  mail?: { configured: boolean; last(): MailSendRecord | undefined };
  media?: {
    kind: 'local' | 's3';
    /** Throws when the storage cannot be used (a write for local disk, a harmless read for S3). */
    probe(): Promise<void>;
  };
  plugins?: () => Array<{ name: string; status: string; error?: string | undefined }>;
  siteUrl?: string | undefined;
  /** The signing secret (only its length is looked at, and never printed). */
  secret?: string | undefined;
  pageCache?: 'off' | 'memory' | 'disk';
  nodeVersion?: string;
  /** Free space of the folder that holds local uploads. Not used with S3. */
  disk?: { free(): Promise<{ freeBytes: number; totalBytes: number }> };
  now?: () => Date;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

const ok = (message: string): HealthCheckResult => ({ status: 'ok', message });
const warn = (message: string, hint: string): HealthCheckResult => ({
  status: 'warning',
  message,
  hint,
});
const fail = (message: string, hint: string): HealthCheckResult => ({
  status: 'failing',
  message,
  hint,
});

function describeAge(ms: number): string {
  if (ms < 2 * MINUTE) return 'under 2 minutes';
  if (ms < 2 * HOUR) return `${Math.round(ms / MINUTE)} minutes`;
  return `${Math.round(ms / HOUR)} hours`;
}

/** The checks NodePress ships. Plugins add more through the `health:checks` filter. */
export function buildHealthChecks(deps: HealthChecksDeps): HealthCheckDefinition[] {
  const now = deps.now ?? (() => new Date());
  const checks: HealthCheckDefinition[] = [];

  checks.push({
    id: 'database',
    label: 'Database',
    async run() {
      if (!(await deps.database.ping())) {
        return fail(
          'The database does not answer.',
          'Check that the database is running and that DATABASE_URL is right.',
        );
      }
      const migrations = await deps.database.migrations();
      return migrations.current
        ? ok(`The database answers and all ${migrations.total} migrations are applied.`)
        : fail(
            `${migrations.total - migrations.applied} of ${migrations.total} migrations are not applied.`,
            'Restart the server so it runs its migrations, and read the log if it keeps failing.',
          );
    },
  });

  if (deps.jobs) {
    const jobs = deps.jobs;
    checks.push({
      id: 'jobs',
      label: 'Job queue',
      async run() {
        const at = now().getTime();
        const [pending, failed] = await Promise.all([
          jobs.list({ status: 'pending', limit: 500 }),
          jobs.list({ status: 'failed', limit: 500 }),
        ]);
        const due = pending.filter((j) => j.runAt.getTime() <= at);
        const oldest = due.length ? Math.min(...due.map((j) => j.runAt.getTime())) : undefined;
        const waiting = oldest === undefined ? 0 : at - oldest;
        const failedToday = failed.filter((j) => j.runAt.getTime() >= at - 24 * HOUR).length;
        const summary = `${due.length} waiting${
          oldest === undefined ? '' : ` (the oldest for ${describeAge(waiting)})`
        }, ${failedToday} failed in the last day.`;
        if (waiting > HOUR) {
          return fail(
            summary,
            'Jobs are not being picked up. Check that the server process is running and read its log.',
          );
        }
        if (waiting > 10 * MINUTE || failedToday > 0) {
          return warn(
            summary,
            'Look at the server log for the failing job; failed jobs can be retried from the jobs API.',
          );
        }
        return ok(summary);
      },
    });
  }

  if (deps.mail) {
    const mail = deps.mail;
    checks.push({
      id: 'mail',
      label: 'Email',
      run() {
        if (!mail.configured) {
          return warn(
            'Email is not set up: messages are only written to the log.',
            'Set MAIL_URL and MAIL_FROM to send contact messages and password mail.',
          );
        }
        const last = mail.last();
        if (!last) return ok('Email is set up. Nothing has been sent since the server started.');
        return last.ok
          ? ok(`Email is set up and the last message was sent at ${last.at.toISOString()}.`)
          : fail(
              `Email is set up but the last message could not be sent (${last.at.toISOString()}).`,
              'Check MAIL_URL, the mail server and its login; the server log has the reason.',
            );
      },
    });
  }

  if (deps.media) {
    const media = deps.media;
    checks.push({
      id: 'media',
      label: media.kind === 's3' ? 'Media storage (S3)' : 'Media storage',
      async run() {
        try {
          await media.probe();
        } catch {
          return media.kind === 's3'
            ? fail(
                'The S3 bucket could not be reached.',
                'Check S3_BUCKET, the access keys, S3_ENDPOINT and the bucket permissions.',
              )
            : fail(
                'The media folder is not writable.',
                'Make MEDIA_DIR exist and be writable for the server user (mount a volume there in Docker).',
              );
        }
        return ok(
          media.kind === 's3' ? 'The S3 bucket answers.' : 'The media folder can be written to.',
        );
      },
    });
  }

  if (deps.disk) {
    const disk = deps.disk;
    checks.push({
      id: 'disk',
      label: 'Disk space',
      async run() {
        const { freeBytes, totalBytes } = await disk.free();
        const free = `${(freeBytes / GIB).toFixed(1)} GiB free`;
        const share = totalBytes > 0 ? freeBytes / totalBytes : 1;
        if (freeBytes < 100 * MIB) {
          return fail(
            `Only ${free} for uploads.`,
            'Free up space or move MEDIA_DIR to a bigger disk.',
          );
        }
        if (freeBytes < GIB || share < 0.05) {
          return warn(
            `${free} for uploads.`,
            'Free up space soon or move MEDIA_DIR to a bigger disk.',
          );
        }
        return ok(`${free} for uploads.`);
      },
    });
  }

  if (deps.plugins) {
    const plugins = deps.plugins;
    checks.push({
      id: 'plugins',
      label: 'Plugins',
      run() {
        const list = plugins();
        const failed = list.filter((p) => p.status === 'failed');
        if (failed.length === 0) return ok(`${list.length} plugins, none failed to activate.`);
        return warn(
          `Failed to activate: ${failed.map((p) => `${p.name}${p.error ? ` (${p.error})` : ''}`).join(', ')}.`,
          'Update or remove the plugin; the site keeps running without it.',
        );
      },
    });
  }

  checks.push({
    id: 'site-url',
    label: 'Site address',
    run() {
      if (!deps.siteUrl) {
        return warn(
          'SITE_URL is not set.',
          'Set SITE_URL (for example https://example.com) for correct links in the sitemap and feeds.',
        );
      }
      let url: URL;
      try {
        url = new URL(deps.siteUrl);
      } catch {
        return fail(
          'SITE_URL is not a valid address.',
          'Use a full address like https://example.com.',
        );
      }
      if (url.protocol === 'https:') return ok(`The site address uses HTTPS (${url.host}).`);
      if (url.protocol === 'http:') {
        return warn(
          `The site address (${url.host}) does not use HTTPS.`,
          'Serve the site over HTTPS and set SITE_URL to the https:// address.',
        );
      }
      return fail(
        'SITE_URL must start with http:// or https://.',
        'Use a full address like https://example.com.',
      );
    },
  });

  checks.push({
    id: 'secret',
    label: 'Signing secret',
    run() {
      const length = deps.secret?.length ?? 0;
      if (length === 0) {
        return warn(
          'No signing secret is set; a random one is made at every start.',
          'Set CONTACT_SECRET to a random value of at least 32 characters.',
        );
      }
      return length >= 32
        ? ok(`The signing secret is long enough (${length} characters).`)
        : warn(
            `The signing secret is short (${length} characters).`,
            'Use at least 32 random characters, for example from `openssl rand -hex 32`.',
          );
    },
  });

  if (deps.pageCache) {
    const kind = deps.pageCache;
    checks.push({
      id: 'page-cache',
      label: 'Page cache',
      run() {
        return kind === 'off'
          ? ok('The page cache is off, every page view is rendered.')
          : ok(`The page cache keeps pages ${kind === 'disk' ? 'on disk' : 'in memory'}.`);
      },
    });
  }

  checks.push({
    id: 'node',
    label: 'Node.js version',
    run() {
      const version = deps.nodeVersion ?? process.versions.node;
      const major = Number(version.split('.')[0]);
      if (!Number.isFinite(major))
        return warn('The Node.js version is unknown.', 'Use Node.js 22 or newer.');
      if (major >= 22) return ok(`Node.js ${version}.`);
      return fail(`Node.js ${version} is too old.`, 'Upgrade to Node.js 22 or newer.');
    },
  });

  return checks;
}
