import { expect, test, type Locator, type Page } from '@playwright/test';

function rows(page: Page) {
  return page.getByTestId('transcript-card');
}

async function trashDictation(page: Page, row: Locator) {
  await row.hover();
  await row.getByRole('button', { name: 'More transcript actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
}

async function openTrash(page: Page) {
  await page.getByRole('button', { name: 'More history actions' }).click();
  await page.getByRole('menuitem', { name: /^Trash \(\d+\)$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Trash', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const appearance of ['light', 'dark'] as const) {
  test(`Trash undo restores order and reserves room for the last transcript (${appearance})`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 620 });
    await page.goto(`/visual-fixtures.html?state=trash-flow&appearance=${appearance}`);
    await expect(rows(page)).toHaveCount(16);
    const original = await rows(page).locator('.transcript-text').allTextContents();
    await trashDictation(page, rows(page).nth(1));
    await expect(rows(page)).toHaveCount(15);
    const toast = page.getByTestId('trash-undo-notice');
    await expect(toast).toHaveAttribute('role', 'status');
    await expect(toast).toContainText('Dictation moved to Trash');
    const undo = toast.getByRole('button', { name: 'Undo' });
    await expect(undo).not.toBeFocused();
    const scrollPane = page.locator('.home-dashboard');
    const scrollTop = await scrollPane.evaluate(pane => {
      pane.scrollTop = pane.scrollHeight;
      return pane.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);
    const last = await rows(page).last().boundingBox();
    const scrollport = await scrollPane.boundingBox();
    const notice = await toast.boundingBox();
    expect(last!.y).toBeGreaterThanOrEqual(scrollport!.y);
    expect(last!.y + last!.height).toBeLessThanOrEqual(scrollport!.y + scrollport!.height + 1);
    expect(scrollport!.y + scrollport!.height).toBeLessThanOrEqual(notice!.y + 1);
    await undo.click();
    await expect(rows(page).locator('.transcript-text')).toHaveText(original);
    await expect(toast).toHaveCount(0);
  });
}

test('only the latest delete can be undone; Trash supports restore, delete now, and empty', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow');
  await expect(rows(page)).toHaveCount(16);
  await trashDictation(page, rows(page).first());
  await trashDictation(page, rows(page).first());
  await expect(rows(page)).toHaveCount(14);
  await page.getByRole('button', { name: 'Search transcripts' }).click();
  const search = page.getByRole('searchbox', { name: 'Search transcripts' });
  await search.focus();
  await page.keyboard.press('Meta+z');
  await expect(rows(page)).toHaveCount(14);
  await search.blur();
  await page.keyboard.press('Meta+z');
  await expect(rows(page)).toHaveCount(15);
  const dialog = await openTrash(page);
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  const dictation = dialog.getByRole('listitem').filter({ hasText: 'Dictation ·' });
  await expect(dictation).toContainText('30 days left');
  await dictation.getByRole('button', { name: 'Restore' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(rows(page)).toHaveCount(16);
  await trashDictation(page, rows(page).first());
  await openTrash(page);
  await dictation.getByRole('button', { name: 'Delete now' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Empty Trash…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Empty Trash?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Empty Trash…' }).click();
  await confirm.getByRole('button', { name: 'Empty Trash', exact: true }).click();
  await expect(dialog).toContainText('Trash is empty.');
  await expect(dialog.getByRole('button', { name: 'Empty Trash…' })).toBeDisabled();
});

test('Undo countdown pauses for hover and keyboard focus, then expires', async ({ page }) => {
  await page.clock.install();
  await page.goto('/visual-fixtures.html?state=trash-flow');
  await trashDictation(page, rows(page).first());
  const toast = page.getByTestId('trash-undo-notice');
  const undo = toast.getByRole('button', { name: 'Undo' });
  await toast.hover();
  await page.clock.fastForward(9000);
  await expect(toast).toBeVisible();
  await undo.focus();
  await page.mouse.move(0, 0);
  await page.clock.fastForward(9000);
  await expect(toast).toBeVisible();
  await undo.blur();
  await page.clock.fastForward(9000);
  await expect(toast).toHaveCount(0);
});

test('Notetaker Undo and Trash restore a meeting to the history list', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow');
  await page.getByRole('button', { name: 'Meetings' }).click();
  const row = page.locator('.meetings-list').getByRole('button').first();
  const remove = async () => {
    await row.click();
    await page.getByRole('button', { name: 'More meeting actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete meeting', exact: true }).click();
    await expect(row).toHaveCount(0);
  };
  await remove();
  const toast = page.getByTestId('trash-undo-notice');
  await expect(toast).toContainText('Meeting moved to Trash');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toBeVisible();
  await remove();
  await page.getByRole('button', { name: 'More meeting history actions' }).click();
  await page.getByRole('menuitem', { name: 'Trash (2)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trash', exact: true });
  const item = dialog.getByRole('listitem').filter({ hasText: 'We agreed to ship the local review workspace.' });
  await item.getByRole('button', { name: 'Restore' }).click();
  await expect(item).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(row).toBeVisible();
});
