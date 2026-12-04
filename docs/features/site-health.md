# Site health

The admin **Site health** screen (`manage_options`; the sidebar entry is hidden when the API answers 403) lists checks of the running site. Each shows a status word (**OK**, **Warning** or **Failing**, never colour alone), one sentence on what was found and, unless it is OK, a short "How to fix" hint. The summary line is a `role="status"` region; **Run checks again** repeats all checks. The public `/api/health` stays minimal.

`GET /api/v1/health/details` (`manage_options`, never cached) returns `{ status, checks: [{ id, label, status, message, hint?, durationMs }], checkedAt }`; `status` is the worst one of the checks.

## Built-in checks

| id           | what it looks at                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `database`   | answers a query; all migrations shipped with this version are applied (failing otherwise)                       |
| `jobs`       | oldest due job waiting (warning over 10 minutes, failing over 1 hour) and failed jobs of the last day (warning) |
| `mail`       | `MAIL_URL` and `MAIL_FROM` set (warning when mail is only logged); failing when the last send failed            |
| `media`      | local: a test file is written and removed in `MEDIA_DIR`; S3: a harmless read of a key that does not exist      |
| `disk`       | free space of `MEDIA_DIR` (local storage only): warning under 1 GiB or 5 %, failing under 100 MiB               |
| `plugins`    | plugins that failed to activate (warning, the site keeps running)                                               |
| `site-url`   | `SITE_URL` set, valid and HTTPS (warning for http or unset)                                                     |
| `secret`     | length of `CONTACT_SECRET` (warning when unset or under 32 characters); only the length is shown                |
| `page-cache` | which adapter is in use (off, memory or disk)                                                                   |
| `node`       | Node.js 22 or newer                                                                                             |

## Extending it

Plugins add checks with the `health:checks` filter (typed in `FilterMap`):

```ts
hooks.addFilter('health:checks', (checks) => [
  ...checks,
  {
    id: 'my-plugin:api',
    label: 'My service',
    timeoutMs: 2000, // optional, default 5000
    run: async () => ({ status: 'ok', message: 'Reachable.', hint: undefined }),
  },
]);
```

All checks run in parallel, each with its own timeout. A check that throws, hangs, is malformed or returns a wrong shape is shown as **Failing** with the reason; a throwing filter keeps the built-in checks. The runner (`runHealthChecks` in `@nodepress/core`) has no dependencies.

## Secrets

Every text goes through a redaction step before it is sent: connection strings (`scheme://…`) and the values of `CONTACT_SECRET`, `MAIL_URL`, `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, the S3 keys and `ADMIN_PASSWORD` are replaced by `[redacted]`, and texts are cut at 300 characters. The built-in checks never include a value in the first place; storage and database error details stay in the server log, not in the answer.

## Notes

- The S3 check uses a `GET` of a missing key (the storage adapter has no `HEAD`); it needs no extra permission beyond reading.
- "Failed jobs in the last day" uses the job's last run time, because the queue does not store when a job failed.
- Mail "last send" is remembered in memory since the server started.
