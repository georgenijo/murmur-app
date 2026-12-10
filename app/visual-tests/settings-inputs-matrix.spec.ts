import { expect, test } from '@playwright/test';

// Settings input behaviors and row height are theme-independent.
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
  const hint = autoPaste.locator('.sr-only');
  // The everyday copy is a hover hint; only the paused state earns a visible line.
  const assertRow = async (copy: string, visible = true) => {
    if (visible) {
      await expect(description).toHaveText(copy);
      await expect(description).toHaveCSS('height', '16px');
    } else {
      await expect(description).toHaveCount(0);
      await expect(hint).toHaveText(copy);
    }
    await expect(autoPaste).toHaveCSS('min-height', '52px');
    expect((await autoPaste.boundingBox())!.height).toBe(52);
  };

  await assertRow('Always copied to clipboard. Also paste into active app.', false);
  await page.getByRole('switch', { name: 'Auto paste', exact: true }).check();
  await assertRow('Always copied to clipboard. Also paste into active app.', false);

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
