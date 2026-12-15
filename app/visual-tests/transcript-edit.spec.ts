import { expect, test, type Page } from '@playwright/test';

async function vocabulary(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('dictation-settings')!).vocabularyEntries);
}

async function openEditor(page: Page) {
  const row = page.getByTestId('transcript-card').first();
  const trigger = row.getByRole('button', { name: 'More transcript actions' });
  await row.hover();
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Edit transcript…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit transcript' });
  const text = dialog.getByRole('textbox', { name: 'Transcript' });
  await expect(text).toBeFocused();
  return { row, trigger, dialog, text, remember: dialog.getByRole('checkbox', { name: 'Remember this spelling' }) };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  // Mount the real App, history and settings hooks with the simulated Tauri bridge.
  await page.goto('/visual-fixtures.html?state=trash-flow&appearance=dark');
});

test('Cancel discards edits and Save alone changes just the selected transcript', async ({ page }) => {
  const { row, trigger, dialog, text, remember } = await openEditor(page);
  const original = await text.inputValue();
  const prior = await vocabulary(page);
  await expect(remember).not.toBeChecked();
  await text.fill(' ');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await text.fill('Discard this change');
  await remember.check();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(row.locator('.transcript-text')).toHaveText(original);
  await openEditor(page);
  await expect(remember).not.toBeChecked();
  await text.fill('Edited once');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second line');
  await expect(text).toHaveValue('Edited once\nSecond line');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.transcript-text')).toHaveText('Edited once Second line');
  await expect(row).toHaveAttribute('data-copied', 'false');
  expect(await vocabulary(page)).toEqual(prior);
});

test('teaching is explicit, validates before editing, and writes the reviewed spelling', async ({ page }) => {
  const { row, dialog, text, remember } = await openEditor(page);
  const original = await text.inputValue();
  const prior = await vocabulary(page);
  await text.fill(original.replace('compact', 'concise'));
  await remember.check();
  const heard = dialog.getByLabel('Spoken variant');
  const written = dialog.getByLabel('Preferred spelling');
  await expect(heard).toHaveValue('compact');
  await expect(written).toHaveValue('concise');
  const save = dialog.getByRole('button', { name: 'Save and remember' });
  await expect(save).toBeInViewport({ ratio: 1 });
  await heard.fill('new line');
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('built-in');
  await expect(row.locator('.transcript-text')).toHaveText(original);
  await heard.fill('compact');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(row.locator('.transcript-text')).toContainText('concise');
  expect(await vocabulary(page))
    .toEqual([...prior, expect.objectContaining({ written: 'concise', aliases: ['compact'] })]);
});

test('case-only changes can be saved without creating an ineffective alias', async ({ page }) => {
  const { row, dialog, text, remember } = await openEditor(page);
  const prior = await vocabulary(page);
  await text.fill((await text.inputValue()).replace('compact', 'COMPACT'));
  await remember.check();
  await dialog.getByRole('button', { name: 'Save and remember' }).click();
  await expect(dialog.getByRole('alert')).toContainText('capitalization');
  await remember.uncheck();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.transcript-text')).toContainText('COMPACT');
  expect(await vocabulary(page)).toEqual(prior);
});

test('opening another row by arrow key returns focus to its own menu', async ({ page }) => {
  const { dialog } = await openEditor(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const next = page.getByTestId('transcript-card').nth(1).getByRole('button', { name: 'More transcript actions' });
  await next.focus();
  await page.keyboard.press('ArrowDown');
  const edit = page.getByRole('menuitem', { name: 'Edit transcript…' });
  await edit.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('textbox', { name: 'Transcript' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(next).toBeFocused();
});
