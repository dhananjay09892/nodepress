import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousViolations, PASSWORD, signIn } from './a11y.js';

// Each test makes its own administrator, so the shared one never gets two-factor turned on.

/** RFC 6238 with the defaults the server uses; `ahead` picks a later 30 second step. */
function totp(secret: string, ahead = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/\s/g, '')]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, '0');
}

async function csrfHeader(page: Page) {
  const me = await page.request.get('/api/v1/auth/me');
  return { 'x-csrf-token': ((await me.json()) as { csrfToken: string }).csrfToken };
}

async function seedAdmin(page: Page, tag: string) {
  const res = await page.request.post('/api/v1/users', {
    headers: await csrfHeader(page),
    data: {
      email: `${tag}@example.test`,
      password: PASSWORD,
      displayName: `Admin ${tag}`,
      role: 'administrator',
    },
  });
  expect(res.status()).toBe(201);
}

async function enterPassword(page: Page, email: string) {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/admin\/login$/);
}

/** On the Profile screen: turns two-factor on and returns the text key. */
async function enable(page: Page) {
  const start = page.getByRole('form', { name: 'Set up two-factor authentication' });
  await start.getByLabel('Current password').fill(PASSWORD);
  await start.getByRole('button', { name: 'Set up' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  await expectNoSeriousViolations(page, 'two-factor set-up');
  const secret = (await page.getByTestId('tf-secret').textContent())!;
  const confirm = page.getByRole('form', { name: 'Confirm two-factor authentication' });
  await confirm.getByLabel('Code from your app').fill(totp(secret));
  await confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('list', { name: 'Recovery codes' })).toBeVisible();
  return secret;
}

test('enable two-factor, sign in with a code and a recovery code, then reset it', async ({
  page,
  browser,
}) => {
  const tag = `tf${Date.now()}`;
  const email = `${tag}@example.test`;
  await signIn(page);
  await seedAdmin(page, tag);
  const context = await browser.newContext();
  const user = await context.newPage();
  await signIn(user, email);
  await user.goto('/admin/profile');

  const secret = await enable(user);
  const codes = user.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  const recoveryCode = (await codes.first().textContent())!;
  await expectNoSeriousViolations(user, 'two-factor recovery codes');
  await user.getByRole('button', { name: 'I have saved them' }).click();
  await expect(
    user.getByRole('form', { name: 'Turn off two-factor authentication' }),
  ).toBeVisible();

  // The password alone is no longer enough. The next step's code, as each code works once.
  await signOut(user);
  await enterPassword(user, email);
  const code = user.getByLabel('Code from your authenticator app');
  await expect(code).toBeVisible();
  await expectNoSeriousViolations(user, 'login code step');
  await code.fill(totp(secret, 1));
  await user.getByRole('button', { name: 'Verify' }).click();
  await expect(user).toHaveURL(/\/admin\/$/);

  await signOut(user);
  await enterPassword(user, email);
  await user.getByRole('button', { name: 'Use a recovery code' }).click();
  await user.getByLabel('Recovery code').fill(recoveryCode);
  await user.getByRole('button', { name: 'Verify' }).click();
  await expect(user).toHaveURL(/\/admin\/$/);
  await signOut(user);

  // Another administrator resets it; the password is enough again.
  await page.goto('/admin/users');
  await page.getByLabel('Search users').fill(tag);
  await page.getByRole('button', { name: `Edit Admin ${tag}` }).click();
  const panel = page.getByRole('complementary', { name: 'Edit user' });
  await panel.getByRole('button', { name: 'Reset two-factor' }).click();
  await panel.getByRole('button', { name: 'Confirm reset' }).click();
  await expect(panel.getByRole('status')).toHaveText(`Two-factor reset for Admin ${tag}.`);
  await signIn(user, email);
  await context.close();
});

test('requiring two-factor for administrators sends one without it to the profile', async ({
  page,
  browser,
}) => {
  const tag = `req${Date.now()}`;
  await signIn(page);
  await seedAdmin(page, tag);
  const context = await browser.newContext();
  const user = await context.newPage();
  await signIn(user, `${tag}@example.test`);
  const setRequirement = async (value: boolean) =>
    user.request.patch('/api/v1/settings', {
      headers: await csrfHeader(user),
      data: { require_2fa_for_admins: value },
    });
  try {
    await user.goto('/admin/settings');
    await user.getByLabel('Require two-factor authentication for administrators').check();
    await user.getByRole('button', { name: 'Save changes' }).click();
    await expect(user).toHaveURL(/\/admin\/profile$/);
    await expect(user.getByText('Set it up to continue.')).toBeVisible();

    // Other screens lead back to the profile until it is on.
    await user.goto('/admin/posts');
    await expect(user).toHaveURL(/\/admin\/profile$/);
    await enable(user);
    await user.goto('/admin/posts');
    await expect(user.getByRole('heading', { name: 'Posts' })).toBeVisible();
    await expect(user).toHaveURL(/\/admin\/posts$/);
  } finally {
    // Never leave the shared site demanding two-factor, even after a failure above.
    if ((await setRequirement(false)).status() === 403) {
      const headers = await csrfHeader(user);
      const res = await user.request.post('/api/v1/auth/2fa/setup', {
        headers,
        data: { currentPassword: PASSWORD },
      });
      const { secret } = (await res.json()) as { secret: string };
      await user.request.post('/api/v1/auth/2fa/confirm', {
        headers,
        data: { code: totp(secret) },
      });
      await setRequirement(false);
    }
    await context.close();
  }
});
