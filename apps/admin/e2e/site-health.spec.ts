import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations, PASSWORD, signIn } from './a11y.js';

test('the Site health screen lists the checks with a status word and hides secrets', async ({
  page,
}) => {
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Site health' })
    .click();
  await expect(page.getByRole('heading', { name: 'Site health', level: 1 })).toBeVisible();

  const checks = page.getByRole('list', { name: 'Checks' });
  const database = checks.locator('[data-check="database"]');
  await expect(database).toContainText('Database');
  // Status is a word, not only a colour.
  await expect(database).toContainText(/OK|Warning|Failing/);
  await expect(checks.locator('[data-check="node"]')).toBeVisible();
  await expect(checks.locator('[data-check="site-url"]')).toContainText(/OK|Warning|Failing/);
  await expect(page.getByRole('status').filter({ hasText: 'Overall:' })).toBeVisible();

  // Neither the screen nor the API output holds a password or the connection string.
  const body = await page.locator('main').innerText();
  expect(body).not.toContain(PASSWORD);
  expect(body).not.toContain('e2e.db');
  const api = await page.request.get('/api/v1/health/details');
  expect(api.status()).toBe(200);
  const text = await api.text();
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain('e2e.db');

  await page.getByRole('button', { name: 'Run checks again' }).click();
  await expect(page.getByRole('button', { name: 'Run checks again' })).toBeEnabled();
  await expectNoSeriousViolations(page, 'site health');
});

test('the details API needs a signed-in administrator', async ({ request }) => {
  const res = await request.get('/api/v1/health/details');
  expect(res.status()).toBe(401);
});
