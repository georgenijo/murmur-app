import { expect, test } from '@playwright/test';

// Update header placement and dialog styling are theme-independent; pure DOM
// download/defer/restart transitions are covered by UpdateModal.test.tsx.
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
