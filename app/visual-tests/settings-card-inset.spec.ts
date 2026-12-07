import { expect, test } from '@playwright/test';

const panes = ['General', 'Recording', 'Delivery', 'Meetings', 'Text & vocabulary', 'AI & models'] as const;

test('every Settings page card sits at the same inset from the content edges', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  const insets: Record<string, { left: number; right: number }> = {};
  for (const pane of panes) {
    await page.locator('.settings-sidebar').getByRole('button', { name: pane, exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    insets[pane] = await page.locator('.settings-page').evaluate((root) => {
      const page = root.getBoundingClientRect();
      const card = root.querySelector('.settings-card')!.getBoundingClientRect();
      return { left: card.left - page.left, right: page.right - card.right };
    });
  }
  expect(insets['AI & models']).toEqual(insets.General);
  for (const pane of panes) expect(insets[pane], pane).toEqual(insets.General);
});
