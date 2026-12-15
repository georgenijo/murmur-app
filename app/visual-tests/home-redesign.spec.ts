import { expect, test } from '@playwright/test';

// Hover fill check covers both light and dark; empty and mic-denied checks are
// theme-independent and tested at the tighter 840x620 viewport.
for (const appearance of ['light', 'dark'] as const) {
  test(`newest and later rows receive the same pointer hover fill (${appearance})`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 620 });
    await page.emulateMedia({ colorScheme: appearance });
    await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
    await page.goto(`/visual-fixtures.html?state=idle&appearance=${appearance}`);
    const rows = page.locator('.transcript-card');
    const fills: string[] = [];
    for (const index of [0, 1]) {
      const row = rows.nth(index);
      await row.hover();
      await expect(row.locator('.transcript-actions')).toHaveCSS('opacity', '1');
      const fill = await row.evaluate(n => getComputedStyle(n).backgroundColor);
      expect(fill).not.toBe('rgba(0, 0, 0, 0)');
      fills.push(fill);
    }
    expect(fills[0]).toBe(fills[1]);
  });
}

test('confirmed microphone denial has a single recovery action', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.goto('/visual-fixtures.html?state=home-mic-denied&appearance=light');
  await expect(page.getByRole('button', { name: 'Start dictation — microphone access required' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Open System Settings…', exact: true })).toBeEnabled();
  await expect(page.locator('.home-talk [role="status"]')).toBeVisible();
  expect(await page.locator('.home-dashboard').evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
});

test('the dock remains reachable at each width and recording state', async ({ page }) => {
  for (const state of ['idle', 'home-mic-denied', 'processing', 'recording', 'update-recovering']) {
    await page.goto(`/visual-fixtures.html?state=${state}`);
    for (const width of [700, 840, 1120]) {
      await page.setViewportSize({ width, height: 520 });
      const dock = page.locator('.home-talk');
      await expect(dock).toBeInViewport({ ratio: 1 });
      await expect(dock.getByRole('button', { name: 'Transcribe file…' })).toBeEnabled();
      expect(await dock.evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
      expect(await dock.locator('.home-talk-hint').evaluateAll(nodes => nodes.every(n => n.scrollWidth <= n.clientWidth))).toBe(true);
    }
  }
});
