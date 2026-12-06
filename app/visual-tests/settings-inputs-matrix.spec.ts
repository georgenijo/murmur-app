import { expect, test } from '@playwright/test';

// Settings input behaviors and row height are theme-independent.
// Test the search focus contract on both sides of the 768px compact sidebar breakpoint.
for (const size of [{ width: 840, height: 620 }, { width: 720, height: 560 }] as const) {
  test(`Spoken formatting search reveals its switch without moving focus (${size.width}x${size.height})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/visual-fixtures.html?state=settings-copy&page=text&appearance=light');
    const search = page.getByRole('searchbox', { name: 'Search all settings' });
    if (size.width < 768) await page.getByRole('button', { name: 'Search settings', exact: true }).click();
    await search.fill('Spoken formatting');
    await page.getByRole('button', { name: /Spoken formatting.*scratch that/ }).click();
    const toggle = page.getByRole('switch', { name: 'Spoken formatting', exact: true });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeFocused();
    if (size.width < 768) await page.getByRole('button', { name: 'Search settings', exact: true }).click();
    await search.click();
    // Outlast the bounded reveal retry, so a delayed refocus would be detected.
    await page.waitForTimeout(550);
    await expect(search).toBeFocused();
  });
}

test('Sensitivity keyboard and pointer values survive navigation', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.goto('/visual-fixtures.html?state=settings-copy&page=recording&appearance=light');
  const slider = page.getByRole('slider', { name: 'Sensitivity', exact: true });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('5');
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByRole('button', { name: 'Recording', exact: true }).click();
  await expect(slider).toHaveValue('5');
  const bounds = (await slider.boundingBox())!;
  await slider.click({ position: { x: bounds.width * 0.75, y: bounds.height / 2 } });
  const pointerValue = await slider.inputValue();
  expect(Number(pointerValue)).toBeGreaterThan(5);
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByRole('button', { name: 'Recording', exact: true }).click();
  await expect(slider).toHaveValue(pointerValue);
});

test('Auto-paste stays a standard-height row in every file-saving state', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.goto('/visual-fixtures.html?state=settings-copy&page=delivery&appearance=light');
  const autoPaste = page.locator('[data-setting-target="auto-paste"]');
  const description = autoPaste.locator('.settings-row-description');
  const assertRow = async (copy: string) => {
    await expect(description).toHaveText(copy);
    await expect(description).toHaveCSS('height', '16px');
    await expect(autoPaste).toHaveCSS('min-height', '52px');
    expect((await autoPaste.boundingBox())!.height).toBe(52);
  };

  await assertRow('Always copied to clipboard. Also paste into active app.');
  await page.getByRole('switch', { name: 'Auto paste', exact: true }).check();
  await assertRow('Always copied to clipboard. Also paste into active app.');

  const transcriptFile = page.getByRole('switch', { name: 'Save transcript to file', exact: true });
  const audioFile = page.getByRole('switch', { name: 'Save audio to file', exact: true });
  await transcriptFile.check();
  await assertRow('Always copied to clipboard. Auto-paste is paused.');
  await transcriptFile.uncheck();

  await page.getByRole('switch', { name: 'Auto paste', exact: true }).uncheck();
  await audioFile.check();
  await assertRow('Always copied to clipboard. Auto-paste is off.');
  await transcriptFile.check();
  await assertRow('Always copied to clipboard. Auto-paste is off.');
});
