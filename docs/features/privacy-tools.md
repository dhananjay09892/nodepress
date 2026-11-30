# Privacy tools

Tools for answering personal data requests, for sites that collect contact messages. Everything needs `manage_options`; the admin **Privacy** screen (sidebar entry hidden when the API answers 403) runs all of it.

- `GET /api/v1/privacy/export?email=` returns one JSON file (`Content-Disposition: attachment`) with everything stored about that address: the user account (id, email, display name, role, dates; never the password hash), the content they authored (id, type, status, title, slug), their contact messages (the address is matched ignoring case) and their API token names (never the token or its hash). The sender's hashed IP address is not included. An address with no data gives empty lists.
- `POST /api/v1/privacy/erase` with `{ "email", "confirm" }` needs `confirm` to equal the email (ignoring case and surrounding spaces), otherwise `400 confirmation_mismatch` and nothing changes. It anonymises the account (email becomes `erased-<id>@erased.invalid`, name `Erased user`, role `subscriber`, password replaced by a random one nobody knows), keeps their content with `authorId = null` (as when a user is deleted, N48), ends their sessions, revokes their API tokens and deletes their contact messages. The answer lists the counts. An administrator cannot erase their own account (`409`) and the last administrator cannot be erased (`409`); in both cases nothing is changed. An address with only contact messages (no account) works too.
- `GET /api/v1/privacy/audit?page=` lists the audit log, newest first.
- `GET` and `PUT /api/v1/privacy/retention` read and set `{ "contactRetentionDays" }` (the `contact_retention_days` option). `0` (the default) keeps messages; 1 to 3650 deletes messages older than that many days.

## Retention job

The job `privacy:retention` is queued at start-up and then every 24 hours (`registerJob` in `apps/server/src/main.ts`). It reads `contact_retention_days` and deletes older contact messages; with the option off, or holding an invalid value, it deletes nothing.

## Audit log

Every export, erase and retention run that deleted something writes a row to `privacy_audit_log`: the action, the administrator (`null` for the job), the time, the counts per kind of record, and a SHA-256 hash of the lower-cased address so a request can be matched later. The data and the address itself are never stored in it. An invalid request (bad address, wrong confirmation) writes no row. After each row the action `privacy:action` fires with the entry (counts only).

The hash of an address is not secret from someone who can guess the address; treat the log as admin-only data. Backups of the database contain the log.

## Notes

- Not covered: copies in database backups, server logs, the mail inbox that receives contact messages, revisions' content, and anything plugins store themselves. Plugins can listen to `user:updated` (fired by the anonymisation) and to `privacy:action`.
- The code lives in `packages/core/src/privacy.ts` (dependency-free, takes its stores as ports), `packages/db/src/privacy-audit-store.ts`, `apps/server/src/privacy-api.ts` and `apps/admin/src/screens/Privacy.screen.tsx`.
