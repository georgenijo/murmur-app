import { expect, test } from '@playwright/test';

// Update header placement and dialog styling are theme-independent; pure DOM
// download/defer/restart transitions are covered by UpdateModal.test.tsx.
test('Home keeps the toolbar to Settings until there is an update to report', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=home-update-check&appearance=dark');
  for (const width of [640, 880]) {
    await page.setViewportSize({ width, height: 720 });
    const settings = page.getByRole('button', { name: 'Open customization and settings', exact: true });
    await expect(settings).toBeVisible();
    // Idle, the check lives in Settings, the palette and the menu-bar menu, not the toolbar.
    await expect(page.getByRole('button', { name: 'Check for updates', exact: true })).toHaveCount(0);
    const header = (await page.locator('.ui-window-header').boundingBox())!;
    const bounds = (await settings.boundingBox())!;
    expect(header.x + header.width - (bounds.x + bounds.width)).toBeLessThanOrEqual(16);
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
