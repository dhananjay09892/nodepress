import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const ADMIN = 'admin@example.test';
const ADMIN_PASSWORD = 'e2e-test-password-1';
const OLD_PASSWORD = 'old-e2e-password-1';
const NEW_PASSWORD = 'brand-new-e2e-password-2';

async function signInAsAdmin(page: Page) {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin\/$/);
}

/** The newest reset link mailed to `to`, read from the outbox file the server writes (MAIL_OUTBOX_FILE). */
async function latestResetLink(to: string): Promise<string> {
  let link = '';
  await expect
    .poll(
      async () => {
        const raw = await readFile('./e2e-mail.jsonl', 'utf8').catch(() => '');
        const mails = raw
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { to: string; text: string })
          .filter((m) => m.to === to);
        link = /https?:\/\/\S+reset-password\?token=\S+/.exec(mails.at(-1)?.text ?? '')?.[0] ?? '';
        return link;
      },
      { timeout: 15_000 },
    )
    .not.toBe('');
  return link;
}

test('a user who forgot the password resets it from the emailed link', async ({
  page,
  browser,
}) => {
  const email = `reset${Date.now()}@example.test`;

  // An administrator creates the user who will "forget" the password.
  await signInAsAdmin(page);
  const me = await page.request.get('/api/v1/auth/me');
  const { csrfToken } = (await me.json()) as { csrfToken: string };
  const created = await page.request.post('/api/v1/users', {
    headers: { 'x-csrf-token': csrfToken },
    data: { email, password: OLD_PASSWORD, displayName: 'Forgetful', role: 'author' },
  });
  expect(created.status()).toBe(201);

  // The user, signed out, asks for a link from the login screen.
  const visitor = await browser.newContext({ baseURL: 'http://localhost:3100' });
  const user = await visitor.newPage();
  await user.goto('/admin/login');
  await user.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(user.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await user.getByLabel('Email').fill(email);
  await user.getByRole('button', { name: 'Send reset link' }).click();
  await expect(user.getByRole('status')).toContainText('on its way');

  // The mail arrives (file outbox); the link opens the second screen.
  const link = await latestResetLink(email);
  await user.goto(link);
  await expect(user.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await user.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await user.getByLabel('Repeat the new password').fill(NEW_PASSWORD);
  await user.getByRole('button', { name: 'Change password' }).click();
  await expect(user.getByRole('status')).toContainText('Your password has been changed');

  // The link works once.
  await user.goto(link);
  await user.getByLabel('New password', { exact: true }).fill('another-e2e-password-3');
  await user.getByLabel('Repeat the new password').fill('another-e2e-password-3');
  await user.getByRole('button', { name: 'Change password' }).click();
  await expect(user.getByRole('alert')).toContainText('invalid or has expired');

  // The old password no longer works; the new one does.
  const old = await user.request.post('/api/v1/auth/login', {
    data: { email, password: OLD_PASSWORD },
  });
  expect(old.status()).toBe(401);
  await user.goto('/admin/login');
  await user.getByLabel('Email').fill(email);
  await user.getByLabel('Password').fill(NEW_PASSWORD);
  await user.getByRole('button', { name: 'Sign in' }).click();
  await expect(user).toHaveURL(/\/admin\/$/);
  await visitor.close();
});
