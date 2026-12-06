import { expect, test } from '@playwright/test';

// Geometry checks for Customize rows, Performance Lab two-line segmented controls,
// and Appearance theme card presence (theme-independent; the other 13 panes had
// no assertions beyond rendering without crashing and are already rendered by
// settings-rhythm, copy-interaction, and typography-overflow).
test('Customize, Performance Lab, and Appearance settings panes keep their geometry', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });

  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();

  await page.locator('.settings-sidebar').getByRole('button', { name: 'Customize', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  const rows = page.locator('[aria-label="Customization destinations"] > li > .settings-setting-row');
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(52);

  await page.locator('.settings-sidebar').getByRole('button', { name: 'Performance Lab', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  // Two-line test-length options must stay inside their button and the track.
  await expect(page.locator('.settings-segmented-stacked > .settings-segmented-btn')).toHaveCount(3);
  const { track, options } = await page.locator('.settings-segmented-stacked').evaluate(element => {
    const box = (node: Element) => { const rect = node.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; };
    return {
      track: box(element),
      options: Array.from(element.querySelectorAll(':scope > .settings-segmented-btn'), button => ({
        button: box(button),
        lines: Array.from(button.querySelectorAll('span'), box),
      })),
    };
  });
  for (const { button, lines } of options) {
    expect(button.bottom).toBeLessThanOrEqual(track.bottom);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.top).toBeGreaterThanOrEqual(button.top);
      expect(line.bottom).toBeLessThanOrEqual(button.bottom);
    }
  }

  await page.goto('/visual-fixtures.html?state=settings-appearance&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  await page.locator('.settings-sidebar').getByRole('button', { name: 'Appearance', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Use OpenCode theme', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
