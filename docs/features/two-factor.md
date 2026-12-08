# Two-factor authentication (TOTP)

A user can protect their account with a time-based one-time code from an authenticator app (RFC 6238: HMAC-SHA-1, 30 second steps, 6 digits). It is built with `node:crypto` only; there is no extra dependency.

## Switching it on

Set `SERVER_SECRET` to 32 or more random characters (for example `openssl rand -hex 32`). Keys for the TOTP secrets, the recovery codes and the login challenges are derived from it (HKDF-SHA-256, one key per purpose). Keep it stable: if it changes, existing 2FA secrets can no longer be decrypted and those users are locked out until an administrator resets their 2FA. Without it the feature is off: logins never ask for a code and the routes answer `501`. `GET /api/v1/auth/features` reports `twoFactor: true | false`.

## In the admin

- **Profile → Two-factor authentication**: enter your password, scan the QR code (or type the key), enter the first code. The 10 recovery codes are then shown once, with Copy and Download. Turning it off needs the password and a code or recovery code.
- **Sign in**: after the password, a code field appears, with a switch to a recovery code. A factor added by a plugin gets the same generic code field.
- **Users → Edit**: administrators get "Reset two-factor" for other users.
- **Settings → General**: "Require two-factor authentication for administrators". An administrator who has not set it up is sent to the Profile screen.

These appear only when the site has `SERVER_SECRET` set (the Profile section then says it is not turned on). The QR code is drawn in the browser by `apps/admin/src/qr.ts` (byte mode, level M, no package), so the secret never goes to another service. The rest of this page is the API.

## Setting up (cookie session, CSRF token required)

1. `POST /api/v1/auth/2fa/setup` with `{ "currentPassword" }` answers `{ "secret", "otpauthUri" }`. This is the only response that ever contains the secret. Starting again replaces an unconfirmed secret; if 2FA is already on the answer is `409`.
2. `POST /api/v1/auth/2fa/confirm` with `{ "code" }` turns it on after one valid code and answers `{ "enabled": true, "recoveryCodes": [10 codes] }`. The codes are shown once.
3. `GET /api/v1/auth/2fa` answers `{ enabled, recoveryCodesRemaining, setupRequired }`.
4. `POST /api/v1/auth/2fa/disable` with `{ "currentPassword", "code" }` (or `"factor": "recovery"` and a recovery code) turns it off. It is refused (`403 two_factor_required`) for an administrator while `require_2fa_for_admins` is on.

## Signing in

`POST /api/v1/auth/login` with a correct password for a user with 2FA answers `200 { "twoFactorRequired": true, "factors": ["totp", "recovery"], "challenge" }` and sets no cookie. The challenge is a signed ticket (HMAC) that expires after 5 minutes. Then `POST /api/v1/auth/login/2fa` with `{ "challenge", "code" }` (`"factor": "recovery"` for a recovery code) answers like a normal login and starts the session. A wrong or expired challenge is `401`, a wrong code `401 invalid_code`.

- A code is accepted for the current step and one step before and after (clock drift). Each time step works once: the last accepted step is stored and updated in one statement, so two requests with the same code cannot both succeed, and earlier steps are refused afterwards.
- Recovery codes look like `K7M2P-9XQ4T` (50 bits). Only an HMAC-SHA-256 under a derived key is stored; case, spaces and hyphens do not matter when typing one. Each works once (the delete is one statement).
- Code attempts count with the password attempts: the same limits (5 failures per address per 15 minutes, 20 per client) apply to both. A correct password does not reset the count while a code is pending, so a stolen password does not give unlimited guesses.
- TOTP codes are compared with `timingSafeEqual` over every step in the window.

## Storage

The `two_factor` table holds one row per user: the secret encrypted with AES-256-GCM (the user id is authenticated, so a copied value does not decrypt for another user), `enabled_at` (null until confirmed) and the last accepted step. `two_factor_recovery_codes` holds the code hashes. Both are in the SQLite and PostgreSQL migrations (`0004`). Nothing secret is returned after set-up.

## Administrators

- `DELETE /api/v1/users/:id/2fa` (needs `edit_users`) removes another user's secret and recovery codes, for someone who lost the device and the codes. Their sessions stay. Answers `{ user, twoFactorReset }`.
- The setting `require_2fa_for_admins` (boolean, default false; `PATCH /api/v1/settings`) forces administrators to use 2FA: one without it can sign in but every API route except `/api/v1/auth/*` answers `403 two_factor_setup_required` until they have set it up. API tokens are not affected.

## For plugins

- Filter `auth:2fa-required` (value `{ required, factors }`, context `{ user }`) runs after a correct password. A plugin can require a second step for a user and add its own factor ids. It can add steps but never switch off a user's own TOTP.
- Filter `auth:2fa-verify` (value `false`, context `{ user, factor, code }`) is asked to check a code for a factor id core does not know; return `true` to accept.
- Actions `auth:2fa-enabled` and `auth:2fa-disabled` (`{ userId }`).
- A throwing or nonsensical filter is isolated and ignored.
