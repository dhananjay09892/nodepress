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

test('export and erase the contact message of a visitor', async ({ page }) => {
  const tag = Date.now();
  const slug = `privacy-contact-${tag}`;
  const text = `Please forget me ${tag}`;
  const visitorEmail = `visitor-${tag}@example.test`;

  await signIn(page);
  const me = await page.request.get('/api/v1/auth/me');
  const { csrfToken } = (await me.json()) as { csrfToken: string };
  const created = await page.request.post('/api/v1/content/page', {
    headers: { 'x-csrf-token': csrfToken },
    data: {
      title: `Privacy ${tag}`,
      slug,
      status: 'published',
      body: [{ type: 'core/contact-form' }],
    },
  });
  expect(created.status()).toBe(201);

  // A visitor sends a message through the public form.
  const visitor = await page.context().browser()!.newContext({ baseURL: 'http://localhost:3100' });
  const front = await visitor.newPage();
  await front.goto(`/${slug}`);
  await front.getByLabel('Name').fill('Vera Visitor');
  await front.getByLabel('Email').fill(visitorEmail);
  await front.getByLabel('Message').fill(text);
  await front.getByRole('button', { name: /send/i }).click();
  await expect(front.locator('.np-contact-success')).toHaveText(/Thank you/, { timeout: 15_000 });
  await visitor.close();

  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Privacy' })
    .click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();

  // Export: shows what was found and offers the JSON file.
  const exportForm = page.getByRole('form', { name: 'Export personal data' });
  await exportForm.getByLabel('Email address to export').fill(visitorEmail);
  await exportForm.getByRole('button', { name: 'Export data' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Found for' })).toContainText(
    '1 contact message',
  );
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download the JSON file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('personal-data-export.json');

  // Erase needs the address typed again.
  const eraseForm = page.getByRole('form', { name: 'Erase personal data' });
  await expect(eraseForm.getByLabel('Email address to erase')).toHaveValue(visitorEmail);
  const erase = eraseForm.getByRole('button', { name: 'Erase data' });
  await expect(erase).toBeDisabled();
  await eraseForm.getByLabel('Type the email address again to confirm').fill(visitorEmail);
  await expect(erase).toBeEnabled();
  await erase.click();
  await expect(page.getByRole('status').filter({ hasText: 'Erased' })).toContainText(
    '1 contact message deleted',
  );

  // The message is gone, and both requests are in the audit log (counts only).
  const stored = await page.request.get('/api/v1/contact/submissions');
  expect(JSON.stringify(await stored.json())).not.toContain(text);
  const audit = page.getByRole('table', { name: /audit log/i });
  await expect(audit.getByRole('row', { name: /Erased/ }).first()).toBeVisible();
  await expect(audit.getByRole('row', { name: /Exported/ }).first()).toBeVisible();
  await expect(audit).not.toContainText(visitorEmail);
});

test('the retention setting is saved', async ({ page }) => {
  await signIn(page);
  await page.goto('/admin/privacy');
  const form = page.getByRole('form', { name: 'Contact message retention' });
  const days = form.getByLabel('Delete contact messages after this many days');
  await days.fill('abc');
  await expect(form.getByRole('button', { name: 'Save retention' })).toBeDisabled();
  await days.fill('365');
  await form.getByRole('button', { name: 'Save retention' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  const saved = await page.request.get('/api/v1/privacy/retention');
  expect(await saved.json()).toEqual({ contactRetentionDays: 365 });
  // Back to off so other tests keep their messages.
  await days.fill('');
  await form.getByRole('button', { name: 'Save retention' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Messages are kept' })).toBeVisible();
});
