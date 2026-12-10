import { expect, test } from '@playwright/test';
import { expectConcentricSegments } from './segmented-geometry';

// Layout geometry is theme-independent; check both 1100 and 840 widths in one page load.
test('approved Settings groups and binding axis at 1100 and 840', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto('/visual-fixtures.html?state=settings-general&appearance=light');
  await expect(page.locator('.settings-group-heading')).toHaveText(['Startup', 'Dictation', 'Insights', 'Maintenance']);
  await expect(page.locator('.settings-sidebar')).toHaveCSS('width', '208px');
  for (const [width, height, expectedCard] of [[1100, 780, 680], [840, 620, 584]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => (await page.locator('.settings-card').first().boundingBox())?.width).toBe(expectedCard);
    const title = await page.locator('.settings-content-topbar h1').boundingBox();
    const card = await page.locator('.settings-card').first().boundingBox();
    expect(card!.x).toBe(title!.x);
    expect(card!.width).toBe(expectedCard);
    const windowTitle = await page.locator('.settings-window-title').boundingBox();
    expect(windowTitle!.x + windowTitle!.width / 2).toBeCloseTo(width / 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await expect(page.locator('[data-setting-target="discovery-checklist"]')).toHaveCount(0);
  await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
  const rightEdges = await page.locator('.settings-shortcut-key').evaluateAll(keys => keys.map(key => key.getBoundingClientRect().right));
  expect(rightEdges).toHaveLength(5);
  await expect(page.locator('[data-shortcut-id="paste-last"] .settings-shortcut-state')).toHaveText('Off');
  expect(Math.max(...rightEdges) - Math.min(...rightEdges)).toBeLessThan(1);
  await expect(page.locator('.settings-shortcut-gesture')).toHaveText('Hold');
  await page.getByRole('button', { name: 'Configure in Recording' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Recording');
  await expect(page.locator('[data-setting-target="trigger-key"]')).toBeVisible();
});

test('approved Appearance groups use real per-mode selection', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=settings-appearance&appearance=light');
  await expect(page.locator('.settings-appearance-mode')).toHaveCSS('border-radius', '12px');
  await expect(page.locator('.settings-segmented')).toHaveCSS('height', '32px');
  await expectConcentricSegments(page.locator('.settings-segmented').first());
  const initialShowing = page.locator('.settings-theme-variant[data-showing-now]');
  await expect(initialShowing).toHaveCount(1);
  const currentMode = /for (light|dark) mode/.exec(await initialShowing.getAttribute('aria-label') ?? '')?.[1] as 'light' | 'dark';
  const otherMode = currentMode === 'light' ? 'dark' : 'light';
  const sonic = page.locator('[data-theme-collection="Sonic"]');
  const opencode = page.locator('[data-theme-collection="OpenCode"]');
  const sonicCurrent = sonic.getByRole('button', { name: new RegExp(`Use Sonic for ${currentMode} mode`) });
  const opencodeCurrent = opencode.getByRole('button', { name: new RegExp(`Use OpenCode for ${currentMode} mode`) });
  const opencodeOther = opencode.getByRole('button', { name: new RegExp(`Use OpenCode for ${otherMode} mode`) });
  await sonicCurrent.click();
  await expect(sonicCurrent).toHaveAttribute('data-showing-now', 'true');
  await opencodeOther.click();
  await expect(opencodeOther).toHaveAttribute('data-showing-now', 'true');
  await expect(opencodeOther).toHaveAttribute('data-assigned', 'true');
  await expect(sonicCurrent).toHaveAttribute('data-assigned', 'true');
  await expect(sonic.locator('.settings-theme-variant-check, .settings-theme-variant-assigned')).toHaveCount(0);
  await page.getByRole('radio', { name: `Use ${currentMode} mode`, exact: true }).click();
  await expect(sonicCurrent).toHaveAttribute('data-showing-now', 'true');
  await expect(opencode.locator('.settings-theme-variant-check, .settings-theme-variant-assigned')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Follow the system appearance', exact: true }).click();
  await expect(sonicCurrent).toHaveAttribute('data-showing-now', 'true');
  await page.getByRole('button', { name: `Use OpenCode for ${currentMode} mode`, exact: false }).click();
  await expect(opencodeCurrent).toHaveAttribute('data-showing-now', 'true');
  await expect(page.locator('.settings-theme-variant-check, .settings-theme-variant-assigned')).toHaveCount(0);
  await expect(page.locator('.settings-theme-caption, .settings-theme-mode-status')).toHaveCount(0);
  expect(await sonic.evaluate((card) => card.getBoundingClientRect().height))
    .toBe(await opencode.evaluate((card) => card.getBoundingClientRect().height));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(840);
});
