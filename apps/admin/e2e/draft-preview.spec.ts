import { expect, test, type Page } from '@playwright/test';

const EMAIL = 'admin@example.test';
const PASSWORD = 'e2e-test-password-1';

async function signIn(page: Page) {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin\/$/);
}

test('the Preview button opens an unpublished draft on the real site', async ({ page }) => {
  const title = `Preview${Date.now()}`;
  await signIn(page);
  await page.goto('/admin/posts/new');
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/admin\/posts\/\d+$/);
  await expect(page.getByLabel('Slug')).not.toHaveValue('');
  const slug = await page.getByLabel('Slug').inputValue();

  // The draft is not public: its normal address is a 404 for visitors.
  const bare = await page.context().browser()!.newContext();
  const origin = new URL(page.url()).origin;
  const publicTry = await bare.request.get(`${origin}/${slug}`);
  expect(publicTry.status()).toBe(404);

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForURL(/\/np\/preview\/post\/\d+\?token=/);
  await expect(popup.getByRole('heading', { name: title })).toBeVisible();

  // The same link, fetched without any session, still works and carries the privacy headers.
  const url = popup.url();
  const response = await bare.request.get(url);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['x-robots-tag']).toContain('noindex');
  expect(response.headers()['referrer-policy']).toBe('no-referrer');

  // A damaged link is a plain 404.
  const broken = await bare.request.get(url.replace(/token=(\d+)\./, 'token=$1.x'));
  expect(broken.status()).toBe(404);
  await bare.close();
});
