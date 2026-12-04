import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations, signIn } from './a11y.js';

test('profile: create an API token, see it once, use it and revoke it', async ({ page }) => {
  const name = `e2e-${Date.now()}`;
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Profile' })
    .click();
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
  await expectNoSeriousViolations(page, 'profile');

  // An empty name is refused next to the field.
  const form = page.getByRole('form', { name: 'Create token' });
  await form.getByRole('button', { name: 'Create token' }).click();
  await expect(form.getByRole('alert')).toBeVisible();

  await form.getByLabel('Token name').fill(name);
  await form.getByRole('button', { name: 'Create token' }).click();

  // The secret is shown once, with a copy button.
  const secretBox = page.getByLabel('New token');
  await expect(secretBox).toBeVisible();
  const secret = await secretBox.inputValue();
  expect(secret).toMatch(/^npt_/);
  await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  await expectNoSeriousViolations(page, 'profile with a new token');

  // The token works as a Bearer credential.
  const me = await page.request.get('/api/v1/auth/me', {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(me.status()).toBe(200);

  // After a reload the secret is gone for good; the list shows the name only.
  await page.reload();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  await expect(page.getByLabel('New token')).toHaveCount(0);
  await expect(page.getByText(secret)).toHaveCount(0);

  // Revoking removes it and the token stops working.
  await page.getByRole('button', { name: `Revoke token ${name}` }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toHaveCount(0);
  const after = await page.request.get('/api/v1/auth/me', {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(after.status()).toBe(401);
});

test('profile: change the display name, and a wrong current password is refused', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/admin/profile');
  const details = page.getByRole('form', { name: 'Profile details' });
  const original = await details.getByLabel('Display name').inputValue();
  const renamed = `${original} ${Date.now() % 1000}`;
  await details.getByLabel('Display name').fill(renamed);
  await details.getByRole('button', { name: 'Save profile' }).click();
  await expect(details.getByText('Profile saved.')).toBeVisible();
  await page.reload();
  await expect(details.getByLabel('Display name')).toHaveValue(renamed);

  const password = page.getByRole('form', { name: 'Change password' });
  await password.getByLabel('Current password').fill('definitely not it');
  await password.getByLabel('New password', { exact: true }).fill('another password 1');
  await password.getByLabel('Confirm new password').fill('another password 1');
  await password.getByRole('button', { name: 'Change password' }).click();
  await expect(password.getByRole('alert')).toContainText('current password is not correct');

  await details.getByLabel('Display name').fill(original);
  await details.getByRole('button', { name: 'Save profile' }).click();
  await expect(details.getByText('Profile saved.')).toBeVisible();
});
