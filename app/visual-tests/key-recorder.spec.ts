import { expect, test, type Locator, type Page } from '@playwright/test';

async function open(page: Page, pane: string, extra = '') {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.goto(`/visual-fixtures.html?state=settings-folding&page=${pane}&appearance=light${extra}`);
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
}

const field = (page: Page, target: string) =>
  page.locator(`[data-setting-target="${target}"] .key-recorder-field`);

/** The field, its keycap and its row stay inside the settings column with no clipping. */
async function expectContained(row: Locator) {
  const geometry = await row.evaluate((element) => {
    const main = element.closest('main')!;
    const box = (node: Element | null) => node?.getBoundingClientRect() ?? null;
    const cap = element.querySelector('.key-recorder-cap');
    return {
      row: box(element)!,
      field: box(element.querySelector('.key-recorder-field'))!,
      cap: cap ? { scroll: cap.scrollWidth, client: cap.clientWidth } : null,
      pill: box(element.querySelector('.key-mode-in-use')),
      title: box(element.querySelector('.settings-row-title')),
      mainOverflow: main.scrollWidth - main.clientWidth,
    };
  });
  expect(geometry.mainOverflow).toBeLessThanOrEqual(0);
  expect(geometry.field.left).toBeGreaterThanOrEqual(geometry.row.left - 0.5);
  expect(geometry.field.right).toBeLessThanOrEqual(geometry.row.right + 0.5);
  expect(geometry.field.height).toBeGreaterThan(20);
  if (geometry.cap) expect(geometry.cap.scroll).toBeLessThanOrEqual(geometry.cap.client);
  if (geometry.pill && geometry.title) {
    // The In use pill sits on the title line, not wrapped under it or over the field.
    expect(geometry.pill.right).toBeLessThanOrEqual(geometry.field.left);
    expect(Math.abs(geometry.pill.top + geometry.pill.height / 2 - (geometry.title.top + geometry.title.height / 2)))
      .toBeLessThan(geometry.title.height / 2);
  }
}

test('lid-closed keys fit the 840×620 minimum and mark the key in use', async ({ page }) => {
  await open(page, 'recording', '&lidKeys=1&lid=closed');
  const openRow = page.locator('[data-setting-target="trigger-key"]');
  const closedRow = page.locator('[data-setting-target="lid-closed-trigger-key"]');
  await expect(openRow.locator('.settings-row-title')).toHaveText('Lid open');
  await expect(closedRow.locator('.settings-row-title')).toHaveText('Lid closedIn use');
  await expect(field(page, 'trigger-key')).toContainText('🌐 Fn / Globe');
  await expect(field(page, 'lid-closed-trigger-key')).toContainText('⇧ Left Shift');
  await expect(page.getByTestId('lid-key-status')).toContainText('The lid is closed, so ⇧ Left Shift starts recording.');
  await expectContained(openRow);
  await expectContained(closedRow);

  await open(page, 'delivery', '&lidKeys=1&lid=closed');
  await expect(field(page, 'paste-last-shortcut')).toContainText('⇧⌘V');
  await expect(field(page, 'paste-last-lid-closed')).toContainText('Same as lid open · ⇧⌘V');
  await expectContained(page.locator('[data-setting-target="paste-last-shortcut"]'));
  await expectContained(page.locator('[data-setting-target="paste-last-lid-closed"]'));
});

test('a key field records from the keyboard alone and keeps focus', async ({ page }) => {
  await open(page, 'recording', '&lidKeys=1&lid=open');
  const lidClosed = field(page, 'lid-closed-trigger-key');
  await lidClosed.focus();
  // Space presses the focused button; Return is reserved for a dialog's default button.
  await page.keyboard.press('Space');
  await expect(lidClosed).toHaveAttribute('data-state', 'listening');
  await expect(lidClosed).toHaveAccessibleName('Hold key with the lid closed: Press a key…');
  await expect(lidClosed).toHaveAccessibleDescription('Listening. Escape cancels.');
  // Geometry while listening: the prompt and hint share the field without overflow.
  await expectContained(page.locator('[data-setting-target="lid-closed-trigger-key"]'));

  await page.keyboard.press('KeyJ');
  await expect(page.locator('[data-setting-target="lid-closed-trigger-key"] [role="alert"]')).toContainText('types text');
  await expect(lidClosed).toContainText('⇧ Left Shift');
  await expect(lidClosed).toBeFocused();

  await page.keyboard.press('Space');
  await expect(lidClosed).toHaveAttribute('data-state', 'listening');
  await page.keyboard.down('ShiftRight');
  await expect(lidClosed).toContainText('⇧ Right Shift');
  await page.keyboard.up('ShiftRight');
  await expect(lidClosed).toContainText('⇧ Right Shift');
  await expect(lidClosed).not.toHaveAttribute('data-state', 'listening');
  await expect(lidClosed).toBeFocused();

  // A key refused on key-down has its release swallowed, so Space can't reopen the field.
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(page.locator('[data-setting-target="lid-closed-trigger-key"] [role="alert"]')).toContainText('types text');
  await expect(lidClosed).not.toHaveAttribute('data-state', 'listening');

  await page.keyboard.press('Space');
  await page.keyboard.press('F12');
  await expect(lidClosed).toContainText('F12');
  await expect(lidClosed).not.toHaveAttribute('data-state', 'listening');

  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(lidClosed).not.toHaveAttribute('data-state', 'listening');
  await expect(lidClosed).toContainText('F12');
});

test('Paste last records a shortcut, refuses a reserved one, and clears', async ({ page }) => {
  await open(page, 'delivery', '&lidKeys=1&lid=closed');
  const lidClosed = field(page, 'paste-last-lid-closed');
  await lidClosed.click();
  await page.keyboard.press('Meta+KeyC');
  await expect(page.locator('[data-setting-target="paste-last-lid-closed"] [role="alert"]')).toContainText('already uses that shortcut');
  await lidClosed.click();
  await page.keyboard.press('Alt+Meta+KeyP');
  await expect(lidClosed).toContainText('⌥⌘P');
  await expect(page.locator('[data-setting-target="paste-last-shortcut"]')).toContainText('Press ⌥⌘P to paste your latest dictation again');
  await page.getByRole('button', { name: 'Use the lid-open Paste last shortcut' }).click();
  await expect(lidClosed).toContainText('Same as lid open · ⇧⌘V');
});
