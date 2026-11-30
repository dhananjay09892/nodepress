# Profile screen and API tokens

Every signed-in user has a **Profile** screen (`/admin/profile`, sidebar entry "Profile") with three sections:

- **Your details**: display name and email. Changing the email needs the current password; the name does not.
- **Password**: current password, new password (8 to 1024 characters, different from the old one) and a confirmation. A change ends every other session of the user; the browser that made the change gets a fresh session and CSRF token and stays signed in.
- **API tokens**: create a personal token by name, list tokens (name, created, last used) and revoke them. The new secret appears once in a status box with a **Copy** button and is held only in the page's memory: a reload, or **I have copied it**, removes it. The server stores a hash only (`/api/v1/tokens`, unchanged). If the server runs without tokens the section says so.

## `PATCH /api/v1/auth/me`

Cookie session and `X-CSRF-Token` required; a Bearer token is refused (401), so a leaked token cannot change the account.

Body (all optional): `displayName`, `email`, `newPassword`, `currentPassword`.

- `email` or `newPassword` with a missing `currentPassword` is a 400 with `field: "currentPassword"`; a wrong one is a 403 `invalid_credentials` and counts against the same per-email limiter as logins (429 with `Retry-After` once exhausted).
- A taken email is a 409 `duplicate_email`; invalid values are a 400 with `field` and `message` where the field is known.
- The answer is `{ user, csrfToken }`. After a password change the old session is destroyed together with the user's other sessions and a new cookie is set.
- API tokens are not revoked by a password change (they are listed on the screen, and can be revoked there).

## Adding a section (for example two-factor authentication)

Add `apps/admin/src/screens/profile/<Name>.section.tsx` that exports `defineProfileSection({ id, title, order, component })`. Sections are found by a glob (like screens), sorted by `order` (current: 10, 20, 30), and drawn under an `h2` with the title. No shared file needs editing.

Code: `apps/server/src/auth.ts`, `apps/admin/src/profile-form.ts` (pure helpers), `apps/admin/src/profile.ts` (API calls).
