import { expect, test } from '@playwright/test';

const MODES = [
  ['hold_down', 'Hold'],
  ['double_tap', 'Double-tap'],
  ['both', 'Hold or double-tap'],
] as const;

for (const width of [840, 1100]) {
  for (const [trigger, gesture] of MODES) {
    test(`recording keycap fits its row with trigger ${trigger} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 1100 ? 780 : 620 });
      await page.goto(`/visual-fixtures.html?state=settings-general&trigger=${trigger}&key=fn&appearance=light`);
      await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
      const row = page.locator('[data-shortcut-id="recording"]');
      await expect(row.locator('.settings-shortcut-gesture')).toHaveText(gesture);
      await expect(row.locator('kbd')).toHaveText('🌐 Fn / Globe');

      const geometry = await row.evaluate((node) => {
        const box = (element: Element) => element.getBoundingClientRect();
        const key = node.querySelector('kbd')!;
        const words = node.querySelector('.settings-shortcut-gesture')!;
        const configure = node.querySelector('button')!;
        const style = getComputedStyle(words);
        return {
          row: box(node).toJSON() as DOMRect,
          key: box(key).toJSON() as DOMRect,
          words: box(words).toJSON() as DOMRect,
          configure: box(configure).toJSON() as DOMRect,
          keyOverflow: key.scrollWidth - key.clientWidth,
          wordsLineHeight: Number.parseFloat(style.lineHeight),
        };
      });
      // The keycap sits wholly inside its row and left of the chevron…
      expect(geometry.key.left).toBeGreaterThanOrEqual(geometry.row.left);
      expect(geometry.key.right).toBeLessThanOrEqual(geometry.configure.left);
      expect(geometry.key.top).toBeGreaterThanOrEqual(geometry.row.top);
      expect(geometry.key.bottom).toBeLessThanOrEqual(geometry.row.bottom);
      // …is not squeezed: its label fits inside its border…
      expect(geometry.keyOverflow).toBeLessThanOrEqual(0);
      // …and the gesture words stay on one line, left of the keycap.
      expect(geometry.words.right).toBeLessThanOrEqual(geometry.key.left);
      expect(geometry.words.height).toBeLessThan(geometry.wordsLineHeight * 1.5);

      // Every keycap still shares one right edge.
      const rightEdges = await page.locator('.settings-shortcut-key')
        .evaluateAll((keys) => keys.map((key) => key.getBoundingClientRect().right));
      expect(Math.max(...rightEdges) - Math.min(...rightEdges)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }
}

// Rows that open their owner page carry one chevron in a shared trailing
// column; its hit area is the whole row. Read-only rows keep the same column
// empty so keycaps line up across both groups.
for (const width of [720, 880]) {
  test(`shortcut rows share one chevron column and a whole-row target at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto('/visual-fixtures.html?state=settings-general&trigger=both&key=fn&appearance=light');
    await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
    await expect(page.getByRole('heading', { name: 'Anywhere', level: 2 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'In Murmur', level: 2 })).toBeVisible();

    const geometry = await page.locator('.settings-shortcut-row').evaluateAll((rows) => rows.map((row) => {
      const rowBox = row.getBoundingClientRect();
      const button = row.querySelector('button');
      const chevron = button?.querySelector('svg')?.getBoundingClientRect();
      const label = row.querySelector('.settings-shortcut-label')!;
      const key = row.querySelector('kbd')?.getBoundingClientRect();
      // The element at the row's left padding, under the label, must be the row's action.
      const probe = document.elementFromPoint(rowBox.left + 8, rowBox.top + rowBox.height / 2);
      return {
        row: rowBox.toJSON() as DOMRect,
        chevron: chevron?.toJSON() as DOMRect | undefined,
        keyRight: key?.right ?? null,
        labelOverflow: label.scrollWidth - label.clientWidth,
        labelHeight: label.getBoundingClientRect().height,
        labelLine: Number.parseFloat(getComputedStyle(label).lineHeight),
        hitIsAction: button ? probe === button : null,
      };
    }));
    const actionable = geometry.filter((row) => row.chevron);
    expect(actionable).toHaveLength(2);
    for (const row of actionable) {
      expect(row.hitIsAction).toBe(true);
      expect(row.chevron!.right).toBeLessThanOrEqual(row.row.right - 15);
      expect(row.chevron!.width).toBeLessThanOrEqual(16);
    }
    const chevronRights = actionable.map((row) => row.chevron!.right);
    expect(Math.max(...chevronRights) - Math.min(...chevronRights)).toBeLessThan(1);
    for (const row of geometry) {
      // Labels stay whole and on one line.
      expect(row.labelOverflow).toBeLessThanOrEqual(0);
      expect(row.labelHeight).toBeLessThan(row.labelLine * 1.5);
    }
    const keyRights = geometry.map((row) => row.keyRight).filter((right): right is number => right !== null);
    expect(Math.max(...keyRights) - Math.min(...keyRights)).toBeLessThan(1);
    expect(Math.min(...chevronRights) - Math.max(...keyRights)).toBeGreaterThanOrEqual(12);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}
