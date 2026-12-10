import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousViolations, signIn } from './a11y.js';

const item = (page: Page, n: number) =>
  page.getByRole('group', { name: `Further reading item ${n}`, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const addButton = (page: Page) => button(page, 'Add item to Further reading');

async function expectAddresses(page: Page, addresses: string[]) {
  const inputs = page.getByLabel('Web address');
  await expect(inputs).toHaveCount(addresses.length);
  for (const [i, address] of addresses.entries()) {
    await expect(inputs.nth(i)).toHaveValue(address);
  }
}

async function press(page: Page, name: string) {
  await button(page, name).focus();
  await page.keyboard.press('Enter');
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Saved at|All changes/ })).toBeVisible();
}

test('repeater items are added, reordered and removed by keyboard and survive a reload', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/admin/posts/new');
  await page.getByLabel('Title', { exact: true }).fill(`Repeater${Date.now()}`);
  await page.getByLabel('Photographer').fill('Ada');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/admin\/posts\/\d+$/);
  const id = /\/admin\/posts\/(\d+)$/.exec(page.url())![1];

  // Add three items by keyboard; focus moves into each new one.
  for (const [i, letter] of ['a', 'b', 'c'].entries()) {
    await addButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(item(page, i + 1).getByLabel('Link text')).toBeFocused();
    await page.keyboard.type(letter.toUpperCase());
    await page.keyboard.press('Tab');
    await page.keyboard.type(`https://example.com/${letter}`);
  }

  // Move the last item to the top: focus stays on the pressed button of the moved item.
  await press(page, 'Move up Further reading item 3');
  await expect(button(page, 'Move up Further reading item 2')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Move up Further reading item 1')).toBeFocused();
  // At the top it does nothing and keeps focus.
  await page.keyboard.press('Enter');
  await expect(button(page, 'Move up Further reading item 1')).toBeFocused();
  await press(page, 'Move down Further reading item 2');

  await expectAddresses(
    page,
    ['c', 'b', 'a'].map((l) => `https://example.com/${l}`),
  );
  await save(page);
  await page.reload();
  await expectAddresses(
    page,
    ['c', 'b', 'a'].map((l) => `https://example.com/${l}`),
  );
  await expect(page.getByLabel('Photographer')).toHaveValue('Ada');

  await press(page, 'Remove Further reading item 2');
  await expect(button(page, 'Remove Further reading item 2')).toBeFocused();
  await save(page);
  await page.reload();
  await expectAddresses(
    page,
    ['c', 'a'].map((l) => `https://example.com/${l}`),
  );
  const res = await page.request.get(`/api/v1/content/post/${id}`);
  const meta = ((await res.json()) as { item: { meta: Record<string, unknown> } }).item.meta;
  expect(meta['photo_credit']).toEqual({ photographer: 'Ada' });
  expect(meta['further_reading']).toEqual([
    { text: 'C', address: 'https://example.com/c' },
    { text: 'A', address: 'https://example.com/a' },
  ]);

  // A rejected value is shown next to its field, with its path.
  await item(page, 2).getByLabel('Web address').fill('ftp://no');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(item(page, 2).getByText(/further_reading\[1\]\.address/)).toBeVisible();
  await expect(item(page, 2).getByLabel('Web address')).toHaveAttribute('aria-invalid', 'true');
  await page.waitForLoadState('networkidle');
  await expectNoSeriousViolations(page, 'edit post with repeater items and an error');

  // Removing every item empties the field.
  await press(page, 'Remove Further reading item 2');
  await press(page, 'Remove Further reading item 1');
  await expect(addButton(page)).toBeFocused();
  await save(page);
  await page.reload();
  await expect(page.getByText('No items yet.')).toBeVisible();
});
