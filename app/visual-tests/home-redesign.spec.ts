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

test('month summary remains fully visible in idle, home-mic-denied, and processing across widths', async ({ page }) => {
  for (const state of ['idle', 'home-mic-denied', 'processing'] as const) {
    await page.goto(`/visual-fixtures.html?state=${state}&appearance=light`);
    const summary = page.locator('.home-month-stat-value');
    for (const size of [{ width: 840, height: 620 }, { width: 880, height: 720 }, { width: 1100, height: 780 }]) {
      await page.setViewportSize(size);
      await expect(summary).toBeVisible();
      expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), state).toBe(true);
      await expect(summary).toContainText('dictations');
    }
  }
});
