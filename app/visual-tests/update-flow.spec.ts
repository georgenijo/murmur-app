import { expect, test } from '@playwright/test';

// Update dialog flow and header placement are theme-independent; the four
// compact render-only tests duplicated this test and the hairline check below.
test('update controls download, defer, and restart', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 560 });
  await page.goto('/visual-fixtures.html?state=update-flow&appearance=light');
  await page.locator('header').getByRole('button', { name: 'Check for updates', exact: true }).click();
  const available = page.getByRole('dialog', { name: 'Update available', exact: true });
  await expect(available.getByRole('button', { name: 'Skip This Version' })).toHaveCount(0);
  await available.getByRole('button', { name: 'Later', exact: true }).click();
  await expect(available).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Check for updates', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Download update', exact: true }).click();
  await expect(page.getByRole('progressbar', { name: 'Download progress' })).toHaveAttribute('aria-valuenow', '65');
  await expect(page.getByRole('dialog', { name: 'Ready to restart' })).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-update-installs');
  await expect(page.locator('html')).not.toHaveAttribute('data-update-restarts');
  await page.getByRole('dialog').getByRole('button', { name: 'Later', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restart now', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Restart now. Murmur 0.44.2 is ready to install', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-update-installs', '1');
  await expect(page.locator('html')).toHaveAttribute('data-update-restarts', '1');
});

test('Home update check sits immediately left of Settings across widths', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=home-update-check&appearance=dark');
  for (const width of [640, 880]) {
    await page.setViewportSize({ width, height: 720 });
    const check = page.getByRole('button', { name: 'Check for updates', exact: true });
    const settings = page.getByRole('button', { name: 'Open customization and settings', exact: true });
    await expect(check).toBeVisible();
    await expect(check).toBeEnabled();
    await expect(check).toHaveAttribute('title', 'Check for updates');
    const checkBounds = await check.boundingBox();
    const settingsBounds = await settings.boundingBox();
    expect(checkBounds).not.toBeNull();
    expect(settingsBounds).not.toBeNull();
    expect(settingsBounds!.x - (checkBounds!.x + checkBounds!.width)).toBeGreaterThanOrEqual(0);
    expect(settingsBounds!.x - (checkBounds!.x + checkBounds!.width)).toBeLessThanOrEqual(16);
    expect(checkBounds!.y).toBe(settingsBounds!.y);
  }
});

test('update dialog keeps its quiet shared hairline and left-aligned status copy', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=update-ready&appearance=dark');
  const dialog = page.getByRole('dialog', { name: 'Ready to restart', exact: true });
  const actions = dialog.locator('.update-dialog-actions');
  await dialog.focus();
  await expect(dialog).toHaveCSS('outline-style', 'none');
  await expect(actions).toHaveCSS('border-top-width', '0px');
  await expect(dialog.locator('.update-dialog-body > p')).toHaveCSS('text-align', 'left');
  const borderMatchesSharedStrongHairline = await dialog.evaluate((element) => {
    const probe = document.createElement('div');
    probe.style.border = '1px solid var(--ui-hairline-strong)';
    element.append(probe);
    const match = getComputedStyle(element).borderColor === getComputedStyle(probe).borderColor;
    probe.remove();
    return match;
  });
  expect(borderMatchesSharedStrongHairline).toBe(true);
});
