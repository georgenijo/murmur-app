import { expect, test } from '@playwright/test';

test('the DEV badge never overlaps the Settings title', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  const badge = page.getByTestId('dev-badge');
  const title = page.locator('.settings-window-title');
  await expect(badge).toBeVisible();
  const [b, t] = [(await badge.boundingBox())!, (await title.boundingBox())!];
  const overlaps = b.x < t.x + t.width && t.x < b.x + b.width && b.y < t.y + t.height && t.y < b.y + b.height;
  expect(overlaps, `badge ${JSON.stringify(b)} vs title ${JSON.stringify(t)}`).toBe(false);
});
