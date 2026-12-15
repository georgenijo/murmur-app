import { expect, test } from '@playwright/test';

// Selection mode adds a checkbox column and a bottom bar to Home history.
// Cover both light and dark selection fills plus compact geometry in one flow per theme.
for (const [appearance, size] of [
  ['light', { width: 840, height: 620 }],
  ['dark', { width: 1100, height: 780 }],
] as const) {
  test(`History select to combine keeps column geometry, selection fill, bar bounds, and Done restore (${appearance} ${size.width}x${size.height})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: appearance });
    await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
    await page.goto(`/visual-fixtures.html?state=idle&appearance=${appearance}`);
    await page.getByRole('button', { name: 'More history actions' }).click();
    await page.getByRole('menuitem', { name: 'Select transcripts to combine…' }).click();

    const row = page.locator('.transcript-card').first();
    const box = await row.locator('.transcript-select').boundingBox();
    const time = await row.locator('.transcript-time').boundingBox();
    const body = await row.locator('.transcript-body').boundingBox();
    const card = await row.boundingBox();
    expect(box && time && body && card).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(card!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(time!.x + 0.5);
    expect(time!.x + time!.width).toBeLessThanOrEqual(body!.x + 0.5);
    expect(body!.x + body!.width).toBeLessThanOrEqual(card!.x + card!.width + 0.5);
    await expect(row.locator('.transcript-actions')).toBeHidden();

    const rows = page.locator('.transcript-card');
    await rows.nth(0).click();
    await rows.nth(1).click();
    await expect(rows.nth(0)).toHaveAttribute('data-selected', 'true');
    const fill = await rows.nth(0).evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(fill).not.toBe('rgba(0, 0, 0, 0)');

    const bar = page.getByRole('group', { name: 'Selected transcripts', exact: true });
    await expect(bar).toContainText('2 selected');
    await expect(bar.getByRole('button', { name: 'Copy combined' })).toBeEnabled();
    const barBox = await bar.boundingBox();
    const listBox = await page.locator('.home-history .history-list').boundingBox();
    expect(barBox!.x).toBeGreaterThanOrEqual(listBox!.x - 0.5);
    expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(listBox!.x + listBox!.width + 0.5);
    const overflow = await bar.evaluate((n) => n.scrollWidth - n.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(size.height + 0.5);

    expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(card!.y);
    const pane = page.locator('.home-dashboard');
    await pane.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(bar).toBeInViewport({ ratio: 1 });
    await bar.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.transcript-select')).toHaveCount(0);
    await expect(bar).toHaveCount(0);
  });
}
