# Password reset by email

People who cannot sign in can ask for a one-time link by email.

## Switching it on

It needs a mail adapter that really sends (`MAIL_URL` and `MAIL_FROM`, see [contact form block](contact-form-block.md)) and `SITE_URL`, the public address of the site. The link is built from `SITE_URL` and never from the request, because an attacker controls the `Host` header. Without both, the "Forgot password?" link is hidden on the login screen and both endpoints answer `501` with a message that names the settings.

## API

- `GET /api/v1/auth/features` answers `{ "passwordReset": true | false }` (the admin uses it to show the link).
- `POST /api/v1/auth/password-reset` with `{ "email" }` always answers `202` with the same text, whether the address belongs to a user or not (the mail is sent after the answer, so the response time does not tell either). Every request counts against a limit per address (3 per hour) and per client address (10 per hour), known or not; beyond it the answer is `429` with `Retry-After`.
- `POST /api/v1/auth/password-reset/confirm` with `{ "token", "password" }` sets the password (1 to 1024 characters, as for user creation), ends all of the user's sessions and deletes their other reset tokens. A wrong, used or expired token is `400 invalid_token`; repeated wrong tokens from one client are limited (`429`). A rejected password does not use up the token.

## Tokens

`npr_` plus 32 random bytes. Only the SHA-256 hash is stored in the `password_resets` table (both dialects). A token is valid for 1 hour and is deleted when used; the delete-and-return is one statement, so two requests cannot both use it. Expired tokens are removed whenever a new reset is requested.

## For plugins

- Filter `mail:password-reset` (value: the message `{ to, subject, text }`, context: `{ user, link, expiresAt }`) changes the wording; the recipient is always the user's own address. A throwing filter is isolated and the default text is sent.
- Actions `password:reset-requested` and `password:reset` (`{ userId }`).

## Admin

`/admin/forgot-password` asks for the address; `/admin/reset-password?token=…` (the emailed link) asks for the new password twice.

## Testing

`MAIL_OUTBOX_FILE=path` writes every message as a JSON line to a file instead of sending it. It is for development and tests (the Playwright test reads the link from it) and logs a warning at start-up.
