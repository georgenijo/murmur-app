import { expect, test, type Locator } from '@playwright/test';

// Command palette rows are single 32px lines like the Settings sidebar: icons
// and titles share one left edge, shortcuts and dates share one right edge,
// and nothing clips or scrolls sideways.
const ROW_HEIGHT = 32;

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  expect(value).toBeTruthy();
  return value!;
}

for (const appearance of ['light', 'dark'] as const) {
  for (const state of ['palette', 'palette-transcripts'] as const) {
    test(`palette rows align in one grid (${state}, ${appearance})`, async ({ page }) => {
      await page.setViewportSize({ width: 840, height: 620 });
      await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
      await page.goto(`/visual-fixtures.html?state=${state}&appearance=${appearance}`);
      const dialog = page.getByRole('dialog', { name: 'Command palette' });
      await expect(dialog).toBeVisible();
      const dialogBox = await box(dialog);
      const rows = await dialog.getByRole('option').all();
      expect(rows.length).toBeGreaterThan(4);

      const iconLefts: number[] = [];
      const titleLefts: number[] = [];
      const detailRights: number[] = [];
      for (const row of rows) {
        const rowBox = await box(row);
        expect(Math.abs(rowBox.height - ROW_HEIGHT)).toBeLessThanOrEqual(0.5);
        expect(rowBox.x).toBeGreaterThanOrEqual(dialogBox.x);
        expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 0.5);

        const icon = await box(row.locator('.palette-icon'));
        const title = row.locator('.palette-title');
        const titleBox = await box(title);
        expect(icon.width).toBe(16);
        // Icon, title and detail sit on the row's centre line.
        expect(Math.abs(icon.y + icon.height / 2 - (rowBox.y + rowBox.height / 2))).toBeLessThanOrEqual(1);
        expect(titleBox.y).toBeGreaterThanOrEqual(rowBox.y);
        expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
        iconLefts.push(icon.x);
        titleLefts.push(titleBox.x);

        const detail = row.locator('.palette-binding, .palette-meta');
        if (await detail.count()) {
          const detailBox = await box(detail);
          expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(detailBox.x + 0.5);
          expect(detailBox.y).toBeGreaterThanOrEqual(rowBox.y);
          expect(detailBox.y + detailBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
          detailRights.push(detailBox.x + detailBox.width);
          // The detail never shrinks: a long title truncates instead.
          expect(await detail.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        }
        // Command titles fit whole; only transcript snippets may end in an ellipsis.
        if (!(await row.getAttribute('id'))?.startsWith('command-transcript-')) {
          expect(await title.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        }
      }
      for (const lefts of [iconLefts, titleLefts]) expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(0.5);
      expect(detailRights.length).toBeGreaterThan(1);
      expect(Math.max(...detailRights) - Math.min(...detailRights)).toBeLessThanOrEqual(0.5);
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

      // The selected row is filled with the accent and its text uses the accent's ink.
      const selected = dialog.locator('[role="option"][aria-selected="true"]');
      const colors = await selected.evaluate((node) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--murmur-primary)';
        probe.style.backgroundColor = 'var(--murmur-on-primary)';
        node.appendChild(probe);
        const resolved = getComputedStyle(probe);
        const result = {
          background: getComputedStyle(node).backgroundColor,
          color: getComputedStyle(node).color,
          primary: resolved.color,
          onPrimary: resolved.backgroundColor,
        };
        probe.remove();
        return result;
      });
      expect(colors.background).toBe(colors.primary);
      expect(colors.color).toBe(colors.onPrimary);
    });
  }
}

test('palette search field has no inner focus ring and no duplicate escape keycap', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=palette&appearance=light');
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await expect(dialog.getByRole('combobox')).toBeFocused();
  await expect(dialog.locator('.palette-search')).toHaveCSS('box-shadow', 'none');
  await expect(dialog.locator('.palette-search kbd')).toHaveCount(0);
  await expect(dialog.locator('.palette-footer')).toHaveText('Run↵');

  await dialog.getByRole('combobox').fill('zzqx');
  await expect(dialog.getByText('No matching command')).toBeVisible();
  await expect(dialog.locator('.palette-footer')).toHaveCount(0);
});
