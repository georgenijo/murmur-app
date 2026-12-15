import { expect, test } from '@playwright/test';

// The record button is the meter while listening and plays one check when a
// dictation lands; the card's geometry never moves for either.

test('the listening button carries the live meter inside its own bounds', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=recording&appearance=light');
  const button = page.locator('.home-talk-button');
  const bars = page.locator('.home-talk-button .home-record-waveform span');
  await expect(bars).toHaveCount(5);
  // The title row no longer carries a second meter.
  await expect(page.locator('.home-talk-title .home-record-waveform')).toHaveCount(0);
  await expect.poll(() => bars.evaluateAll((els) => {
    const h = els.map((el) => el.getBoundingClientRect().height);
    return h[2] > h[0] && h[2] > h[4];
  })).toBe(true);
  const box = (await button.boundingBox())!;
  expect(box.width).toBe(22);
  expect(box.height).toBe(22);
  for (const bar of await bars.all()) {
    const b = (await bar.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(box.x);
    expect(b.y).toBeGreaterThanOrEqual(box.y);
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
  }
});

test('hover and keyboard focus trade the meter for the stop it performs', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=recording&appearance=dark');
  const meter = page.locator('.home-talk-button .home-record-waveform');
  const stop = page.locator('.home-talk-stop');
  await expect(stop).toHaveCSS('opacity', '0');
  await expect(meter).toHaveCSS('opacity', '1');
  await page.getByTestId('home-record-button').hover();
  await expect(stop).toHaveCSS('opacity', '1');
  await expect(meter).toHaveCSS('opacity', '0');
  await page.mouse.move(0, 0);
  await expect(stop).toHaveCSS('opacity', '0');
  await page.getByTestId('home-record-button').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(stop).toHaveCSS('opacity', '1');
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a landed dictation draws one check, then the waveform icon returns (${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/visual-fixtures.html?state=home-done&appearance=light&land=300');
    const talk = page.locator('.home-talk');
    const button = page.locator('.home-talk-button');
    await expect(talk).toContainText('Writing it out');
    const before = (await talk.boundingBox())!;
    await expect(talk).toHaveAttribute('data-done');
    await expect(button.locator('.home-talk-check')).toBeVisible();
    // Only a check and a screen-reader note: no transcript text in the card.
    await expect(talk).not.toContainText('compact transcript');
    await expect(talk.locator('.sr-only')).toHaveText('Dictation saved');
    const during = (await talk.boundingBox())!;
    expect(during.height).toBe(before.height);
    // Drawn to completion (and at once under Reduce Motion).
    await expect.poll(() => button.locator('.home-talk-check path').evaluate((p) => Number(getComputedStyle(p).strokeDashoffset.replace('px', ''))),
      { timeout: reducedMotion === 'reduce' ? 150 : 1000 }).toBeLessThan(0.01);
    await expect(talk).not.toHaveAttribute('data-done', { timeout: 3000 });
    await expect(button.locator('.lucide-audio-lines')).toBeVisible();
  });
}
