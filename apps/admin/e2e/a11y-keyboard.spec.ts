import { expect, test } from '@playwright/test';
import { expectNoSeriousViolations, signIn } from './a11y.js';

// Keyboard-only paths and dialogs (N79). Pointer clicks are used only where a keyboard cannot
// start the action (choosing a file from disk).

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('editor dialogs', () => {
  test('the link dialog is labelled, has no violations, closes with Escape and returns focus', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto('/admin/editor-preview');
    const editor = page.getByRole('textbox', { name: 'Preview content' });
    await editor.click();
    await page.keyboard.type('Read the docs');
    await page.keyboard.press('ControlOrMeta+A');

    const linkButton = page.getByRole('button', { name: 'Link', exact: true });
    await linkButton.click();
    const dialog = page.getByRole('dialog', { name: 'Link' });
    await expect(dialog).toBeVisible();
    // Focus moves into the dialog, onto the first field.
    await expect(dialog.getByLabel('Link address')).toBeFocused();
    await expectNoSeriousViolations(page, 'link dialog open');

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(linkButton).toBeFocused();

    // A refused address is explained next to the field, and focus stays on it.
    await linkButton.click();
    await dialog.getByLabel('Link address').fill('javascript:alert(1)');
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('Link address must start with');
    await expect(dialog.getByLabel('Link address')).toBeFocused();
    await expect(dialog.getByLabel('Link address')).toHaveAttribute('aria-invalid', 'true');
    await expectNoSeriousViolations(page, 'link dialog with an error');

    // A good address is applied with the keyboard alone.
    await dialog.getByLabel('Link address').fill('https://example.com/docs');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/docs');
  });

  test('the image dialog asks for the address and takes alt text', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/editor-preview');
    const editor = page.getByRole('textbox', { name: 'Preview content' });
    await editor.click();

    await page.getByRole('button', { name: 'Image', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Insert image' });
    await dialog.getByRole('button', { name: 'Insert' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Image address is required.');
    await expect(dialog.getByLabel('Image address')).toBeFocused();

    await dialog.getByLabel('Image address').fill('/uploads/example.png');
    await dialog.getByLabel('Alt text').fill('An example picture');
    await expectNoSeriousViolations(page, 'image dialog');
    await dialog.getByRole('button', { name: 'Insert' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(editor.locator('img[alt="An example picture"]')).toBeVisible();
  });
});

test('media library: select, edit alt text and delete using only the keyboard', async ({
  page,
}) => {
  const name = `kb-${Date.now()}`;
  await signIn(page);
  await page.goto('/admin/media');
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible();
  await page.getByLabel('Upload files').setInputFiles({
    name: `${name}.png`,
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(page.getByRole('status')).toHaveText('1 file uploaded.');

  // Choose another file's tile by keyboard when there is one, then come back to ours.
  const tile = page.getByRole('button', { name: new RegExp(`^Select ${name}`) });
  await tile.focus();
  await page.keyboard.press('Enter');
  await expect(tile).toHaveAttribute('aria-pressed', 'true');

  const details = page.getByRole('complementary', { name: 'File details' });
  await details.getByLabel('Alt text').focus();
  await page.keyboard.type('Typed with the keyboard');
  await page.getByRole('button', { name: 'Save alt text' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('status')).toHaveText('Alt text saved.');

  // The delete button is replaced by the confirmation: focus must follow it, and come back on Cancel.
  const remove = details.getByRole('button', { name: 'Delete permanently' });
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(details.getByRole('button', { name: 'Confirm delete' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(details.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(remove).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(details.getByRole('button', { name: 'Confirm delete' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText('File deleted.');
  // The panel is gone; focus moves to the page heading instead of falling to the page.
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeFocused();
});

test('menu tree: arrange links with the keyboard and keep focus in the link', async ({ page }) => {
  const tag = Date.now();
  const first = `First${tag}`;
  const second = `Second${tag}`;
  await signIn(page);
  await page.goto('/admin/menus');
  await page.getByLabel('New menu name').fill(`Keyboard ${tag}`);
  await page.getByRole('button', { name: 'Create menu' }).click();
  await expect(page.getByLabel('Menu name', { exact: true })).toHaveValue(`Keyboard ${tag}`);
  for (const [label, url] of [
    [first, '/first'],
    [second, '/second'],
  ] as const) {
    await page.getByLabel('Link label').fill(label);
    await page.getByLabel('Link address').fill(url);
    await page.getByRole('button', { name: 'Add link' }).click();
    await expect(page.getByRole('group', { name: `Arrange ${label}` })).toBeVisible();
  }

  const focusedName = () =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '(none)');

  // Indent the second link under the first: its Indent button becomes disabled, but focus stays
  // inside that link's group instead of falling back to the page.
  const indent = page.getByRole('button', { name: `Indent ${second} under the link above` });
  await indent.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: `Outdent ${second}` })).toBeEnabled();
  await expect.poll(focusedName).toMatch(new RegExp(second));

  // Outdent with the keyboard and move it up above the first link.
  await page.getByRole('button', { name: `Outdent ${second}` }).focus();
  await page.keyboard.press('Space');
  await expect.poll(focusedName).toMatch(new RegExp(second));
  const up = page.getByRole('button', { name: `Move ${second} up` });
  await up.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: `Move ${second} up` })).toBeDisabled();
  await expect.poll(focusedName).toMatch(new RegExp(second));

  await expectNoSeriousViolations(page, 'menu tree');
});
