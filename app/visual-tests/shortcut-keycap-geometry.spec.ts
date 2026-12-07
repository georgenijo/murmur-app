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
      // The keycap sits wholly inside its row and left of Configure…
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
