import { expect, test } from '@playwright/test';

// Home history rows read like Mail or Voice Memos: the transcript leads, the
// time sits on its first line, metadata trails it quietly, and the length rests
// in the actions slot until the pointer or focus brings the actions in.
for (const appearance of ['light', 'dark'] as const) {
  test(`history rows keep text first and metadata quiet (${appearance})`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 620 });
    await page.emulateMedia({ colorScheme: appearance });
    await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
    await page.goto(`/visual-fixtures.html?state=idle&appearance=${appearance}`);

    const fileRow = page.locator('.home-history .transcript-card').filter({ hasText: 'Imported audio' });
    const [time, text, meta, duration, card] = await Promise.all([
      fileRow.locator('.transcript-time').boundingBox(),
      fileRow.locator('.transcript-text').boundingBox(),
      fileRow.locator('.transcript-meta').boundingBox(),
      fileRow.locator('.transcript-duration').boundingBox(),
      fileRow.boundingBox(),
    ]);
    // The time lines up with the first line of text, not with a tag above it.
    expect(Math.abs(time!.y - text!.y)).toBeLessThanOrEqual(4);
    // The file name trails the text inside the text column.
    expect(meta!.y).toBeGreaterThanOrEqual(text!.y + text!.height - 0.5);
    expect(meta!.x).toBeGreaterThanOrEqual(text!.x - 0.5);
    await expect(fileRow.locator('.transcript-meta')).toContainText('design-review.wav');
    await expect(fileRow.locator('.transcript-meta .rounded-full')).toHaveCount(0);
    // The length sits right of the text, inside the row, on the time's line.
    expect(duration!.x).toBeGreaterThanOrEqual(text!.x + text!.width - 0.5);
    expect(duration!.x + duration!.width).toBeLessThanOrEqual(card!.x + card!.width + 0.5);
    expect(Math.abs(duration!.y - time!.y)).toBeLessThanOrEqual(1);
    await expect(fileRow.locator('.transcript-duration')).toHaveText('Length 0:38');
    await expect(fileRow.locator('.transcript-duration')).toHaveCSS('opacity', '1');

    // Hover swaps the length for the actions in the same slot.
    await fileRow.hover();
    await expect(fileRow.locator('.transcript-actions')).toHaveCSS('opacity', '1');
    await expect(fileRow.locator('.transcript-duration')).toHaveCSS('opacity', '0');

    // Day headers outrank the row times and drop the current year.
    const label = page.locator('.home-history .history-date-label').nth(2);
    await expect(label).toHaveText('Wednesday');
    const [labelWeight, timeWeight] = await Promise.all([
      label.evaluate((node) => Number(getComputedStyle(node).fontWeight)),
      fileRow.locator('.transcript-time').evaluate((node) => Number(getComputedStyle(node).fontWeight)),
    ]);
    expect(labelWeight).toBeGreaterThan(timeWeight);
    await expect(page.locator('.home-history .history-date-label').filter({ hasText: '2026' })).toHaveCount(0);
    expect(await page.locator('.home-dashboard').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

test('keyboard focus also brings a row\'s actions in place of its length', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
  await page.goto('/visual-fixtures.html?state=idle&appearance=light');
  const row = page.locator('.home-history .transcript-card').first();
  await row.focus();
  await expect(row.locator('.transcript-actions')).toHaveCSS('opacity', '1');
  await expect(row.locator('.transcript-duration')).toHaveCSS('opacity', '0');
});

test('a pin rides beside the length instead of taking its own line', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
  await page.goto('/visual-fixtures.html?state=home-history-profile&appearance=light');
  const row = page.locator('.home-history .transcript-card').filter({ hasText: 'compact transcript' });
  const [pin, time, slot] = await Promise.all([
    row.locator('.transcript-pin').boundingBox(),
    row.locator('.transcript-time').boundingBox(),
    row.locator('.transcript-duration').boundingBox(),
  ]);
  expect(pin!.x).toBeGreaterThanOrEqual(slot!.x - 0.5);
  expect(Math.abs((pin!.y + pin!.height / 2) - (time!.y + time!.height / 2))).toBeLessThanOrEqual(2);
  await expect(row.locator('.transcript-duration')).toHaveText('PinnedLength 0:08');
  await expect(row.locator('.transcript-meta [title="Pinned"]')).toHaveCount(0);
});

test('empty history says where dictations go without repeating its title', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=home-empty&appearance=light');
  const empty = page.locator('.home-history-empty');
  await expect(empty.getByRole('heading', { name: 'No dictations yet' })).toBeVisible();
  await expect(empty).toContainText('Everything you dictate is kept here, on this Mac.');
  await expect(empty.getByRole('button', { name: 'Transcribe file…' })).toBeVisible();
  await expect(page.locator('.history-search')).toBeHidden();
  await expect(page.locator('.history-filter-trigger')).toBeHidden();
});

test('compact History keeps import and search usable and reveals late matches', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.goto('/visual-fixtures.html?state=idle&appearance=light');
  const toolbar = page.locator('.history-toolbar');
  const title = await toolbar.getByRole('heading').boundingBox();
  const file = await toolbar.getByRole('button', { name: 'Transcribe file…' }).boundingBox();
  expect(file!.x - title!.x - title!.width).toBeGreaterThanOrEqual(6);
  expect(Math.abs(file!.y + file!.height / 2 - title!.y - title!.height / 2)).toBeLessThan(1);
  await expect(toolbar.locator('kbd')).toHaveText('⌘F');
  const search = toolbar.getByRole('searchbox');
  await search.fill('timestamps');
  const body = page.locator('.transcript-text').first();
  const hit = body.locator('mark').first();
  await expect(hit).toBeVisible();
  const textBox = await body.boundingBox();
  const mark = await hit.boundingBox();
  expect(mark!.y + mark!.height).toBeLessThanOrEqual(textBox!.y + textBox!.height + 1);
  await toolbar.getByRole('button', { name: 'Clear transcript search' }).click();
  await expect(search).toBeFocused();
  await search.fill('zzzz-no-matches');
  await expect(page.getByRole('button', { name: 'Show all' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
});
