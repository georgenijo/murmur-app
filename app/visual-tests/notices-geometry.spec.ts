import { expect, test, type Page } from '@playwright/test';

// Every main-window banner and toast shares one notice shape: one row, a 16px
// glyph, 28px controls, and colour only on the glyph (amber needs you, red failed).
const singleLine: Array<[string, 'neutral' | 'warning' | 'error']> = [
  ['error', 'error'],
  ['undo', 'neutral'],
  ['discovery', 'neutral'],
  ['file-transcribing', 'neutral'],
  ['permission-accessibility', 'warning'],
  ['permission-both', 'warning'],
  ['permission-system-audio', 'warning'],
  ['permission-restart', 'warning'],
  ['restart-pending', 'neutral'],
];

async function notices(page: Page) {
  return page.locator('.ui-notice').evaluateAll((nodes) => nodes.map((node) => {
    const element = node as HTMLElement;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const glyph = element.querySelector<HTMLElement>(':scope > .ui-notice-glyph')!;
    const glyphBox = glyph.getBoundingClientRect();
    const text = element.querySelector<HTMLElement>('.ui-notice-text')!;
    const controls = [...element.querySelectorAll<HTMLElement>(':scope > button, :scope > details > summary')]
      .map((control) => control.getBoundingClientRect());
    const probe = document.createElement('span');
    const resolve = (token: string) => {
      probe.style.color = `var(${token})`;
      element.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    return {
      tone: element.dataset.tone,
      height: box.height,
      top: box.top,
      left: box.left,
      right: box.right,
      bottom: box.bottom,
      radius: style.borderTopLeftRadius,
      textColor: getComputedStyle(text).color,
      onSurface: resolve('--murmur-on-surface'),
      glyphColor: getComputedStyle(glyph).color,
      expectedGlyph: resolve(element.dataset.tone === 'warning' ? '--murmur-warning'
        : element.dataset.tone === 'error' ? '--murmur-error' : '--murmur-on-surface-variant'),
      glyph: { width: glyphBox.width, height: glyphBox.height, centre: glyphBox.top + glyphBox.height / 2 },
      centre: box.top + box.height / 2,
      controls: controls.map((control) => ({ width: control.width, height: control.height, centre: control.top + control.height / 2 })),
      overflow: element.scrollWidth - element.clientWidth,
      textClipped: text.scrollWidth - text.clientWidth,
      textLines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight)),
      textWrapStyle: getComputedStyle(text).getPropertyValue('text-wrap-style'),
      viewport: { width: innerWidth, height: innerHeight },
    };
  }));
}

// The main window's minimum width (tauri.conf.json minWidth).
test.use({ viewport: { width: 840, height: 640 } });

for (const appearance of ['light', 'dark'] as const) {
  for (const [banner, tone] of singleLine) {
    test(`${banner} is one compact notice row (${appearance})`, async ({ page }) => {
      await page.goto(`/visual-fixtures.html?state=banners&banner=${banner}&appearance=${appearance}`);
      await expect(page.locator('.ui-notice').first()).toBeVisible();
      const [notice] = await notices(page);
      expect(notice.tone).toBe(tone);
      // One row: 28px controls, 4px padding, 1px border each side.
      expect(notice.height).toBeLessThanOrEqual(38);
      expect(notice.textLines).toBe(1);
      expect(notice.overflow).toBeLessThanOrEqual(0);
      // The short title fits whole; nothing is hidden behind an ellipsis.
      expect(notice.textClipped).toBeLessThanOrEqual(0);
      expect(notice.radius).toBe('12px');
      expect(notice.glyph).toMatchObject({ width: 16, height: 16 });
      expect(Math.abs(notice.glyph.centre - notice.centre)).toBeLessThanOrEqual(1);
      for (const control of notice.controls) {
        expect(control.height).toBe(28);
        expect(Math.abs(control.centre - notice.centre)).toBeLessThanOrEqual(1);
      }
      // Severity lives in the glyph; the words stay in the ordinary text colour.
      expect(notice.textColor).toBe(notice.onSurface);
      expect(notice.glyphColor).toBe(notice.expectedGlyph);
      expect(notice.left).toBeGreaterThanOrEqual(0);
      expect(notice.right).toBeLessThanOrEqual(notice.viewport.width);
      expect(notice.bottom).toBeLessThanOrEqual(notice.viewport.height);
    });
  }
}

test('a long failure wraps inside its notice instead of truncating', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=banners&banner=error-long');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  const [notice] = await notices(page);
  expect(notice.textLines).toBeGreaterThan(1);
  expect(notice.overflow).toBeLessThanOrEqual(0);
  // Greedy wrapping fills each line. WebKit's `pretty` (the global `p` rule)
  // filled only 202 of 276pt per line of a file toast in the native app.
  expect(notice.textWrapStyle).toBe('auto');
  await expect(alert.getByRole('button', { name: 'Dismiss error' })).toBeVisible();
});

test('a failed file toast wraps greedily so its reason fills the row', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=banners&banner=file-error');
  const row = page.getByTestId('file-toasts').locator('.ui-notice[data-tone="error"]').first();
  await expect(row).toBeVisible();
  const style = await row.locator('.ui-notice-text').evaluate((text) => getComputedStyle(text).getPropertyValue('text-wrap-style'));
  expect(style).toBe('auto');
});

test('file toasts stack as equal rows and keep each state readable beside a long name', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 560 });
  await page.goto('/visual-fixtures.html?state=banners&banner=file-stack');
  const rows = page.getByTestId('file-toasts').locator('.ui-notice');
  await expect(rows).toHaveCount(3);
  const boxes = await notices(page);
  const [first, second, third] = boxes;
  expect(new Set(boxes.map((box) => box.left)).size).toBe(1);
  expect(new Set(boxes.map((box) => box.right)).size).toBe(1);
  expect(second.top - first.bottom).toBeCloseTo(third.top - second.bottom, 0);
  await expect(rows.nth(0)).toContainText('Queued');
  await expect(rows.nth(1)).toContainText('Transcribing…');
  await expect(rows.nth(1).getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(rows.nth(2).getByRole('button', { name: 'Dismiss Lecture notes.wav' })).toBeVisible();
  expect(boxes.every((box) => box.tone === 'neutral')).toBe(true);
});

test('permission banner keeps its menu and dismiss controls reachable by keyboard', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=banners&banner=permission-microphone');
  const region = page.getByRole('region', { name: 'Permission warning' });
  await expect(region).toContainText('Microphone access is off');
  const more = region.locator('summary');
  await expect(more).toHaveAccessibleName('More permission options');
  await more.focus();
  await page.keyboard.press('Enter');
  const reset = region.getByRole('button', { name: 'Reset microphone permission…' });
  await expect(reset).toBeVisible();
  const menu = await region.locator('.permissions-banner-menu').boundingBox();
  const viewport = page.viewportSize()!;
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(viewport.width);
  await expect(region.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible();
});
