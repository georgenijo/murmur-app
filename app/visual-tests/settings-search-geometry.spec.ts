import { expect, test, type Page } from '@playwright/test';

// Settings search results are single 32px lines like the sidebar rows: the
// page icon and title share one left edge, the page name (shown only when the
// results span pages) shares one right edge, and nothing clips or wraps.
async function search(page: Page, query: string, appearance: string, width = 960) {
  await page.setViewportSize({ width, height: 720 });
  await page.goto(`/visual-fixtures.html?state=settings&appearance=${appearance}`);
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
  if (width < 768) await page.getByRole('button', { name: 'Search settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search all settings' }).fill(query);
  return page.getByRole('region', { name: 'Settings search results' });
}

for (const appearance of ['light', 'dark']) {
  for (const width of [960, 640]) {
    test(`search rows match sidebar metrics without clipping (${appearance}, ${width}px)`, async ({ page }) => {
      const results = await search(page, 'audio', appearance, width);
      const rows = results.locator('.settings-search-result');
      await expect(rows.first()).toBeVisible();
      const nav = await page.locator('.settings-nav-item').first().evaluate(el => {
        const style = getComputedStyle(el);
        return { height: el.getBoundingClientRect().height, inset: parseFloat(style.paddingLeft), radius: style.borderTopLeftRadius };
      });
      const boxes = await rows.evaluateAll(els => els.map(el => {
        const r = el.getBoundingClientRect();
        const icon = el.querySelector('svg')!.getBoundingClientRect();
        const title = el.querySelector<HTMLElement>('.settings-search-result-title')!;
        const t = title.getBoundingClientRect();
        const pageLabel = el.querySelector<HTMLElement>('.settings-search-result-page');
        const p = pageLabel?.getBoundingClientRect();
        return {
          row: { left: r.left, right: r.right, top: r.top, height: r.height, radius: getComputedStyle(el).borderTopLeftRadius, padding: parseFloat(getComputedStyle(el).paddingLeft) },
          icon: { left: icon.left, width: icon.width, height: icon.height, center: icon.top + icon.height / 2 },
          title: { left: t.left, right: t.right, height: t.height, center: t.top + t.height / 2, lineHeight: parseFloat(getComputedStyle(title).lineHeight), clipped: title.scrollWidth > title.clientWidth, ellipsis: getComputedStyle(title).textOverflow },
          page: p && { left: p.left, right: p.right, center: p.top + p.height / 2, clipped: pageLabel!.scrollWidth > pageLabel!.clientWidth },
        };
      }));
      expect(boxes.length).toBeGreaterThan(1);
      for (const box of boxes) {
        expect(box.row.height).toBe(nav.height);
        expect(box.row.padding).toBe(nav.inset);
        expect(box.row.radius).toBe(nav.radius);
        expect(box.row.left).toBe(boxes[0].row.left);
        expect(box.icon).toMatchObject({ width: 16, height: 16, left: box.row.left + nav.inset });
        expect(Math.abs(box.icon.center - (box.row.top + box.row.height / 2))).toBeLessThanOrEqual(0.5);
        // One line: the title is never taller than its line, and overflow ends in an ellipsis.
        expect(box.title.height).toBeLessThanOrEqual(box.title.lineHeight);
        expect(Math.abs(box.title.center - box.icon.center)).toBeLessThanOrEqual(1);
        if (box.title.clipped) expect(box.title.ellipsis).toBe('ellipsis');
        expect(box.page).toBeTruthy();
        expect(box.page!.clipped).toBe(false);
        expect(box.page!.right).toBeCloseTo(box.row.right - nav.inset, 0);
        expect(box.page!.left).toBeGreaterThanOrEqual(box.title.right);
        expect(Math.abs(box.page!.center - box.icon.center)).toBeLessThanOrEqual(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }
}

test('results from one page drop the page name, and no results reads as one quiet line', async ({ page }) => {
  const results = await search(page, 'appearance', 'light');
  const row = results.getByRole('button', { name: /^Appearance/ });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.settings-search-result-page')).toHaveCount(0);
  // The description stays reachable without a second visible line.
  await expect(row).toHaveAccessibleName('Appearance');
  await expect(row).toHaveAccessibleDescription('Theme, accent, contrast, and color controls');
  await expect(page.locator('.settings-sidebar [aria-current=page]')).toHaveCount(0);

  await page.getByRole('searchbox', { name: 'Search all settings' }).fill('microphone');
  // A row whose page name is hidden still names its page to assistive tech.
  await expect(results.getByRole('button', { name: 'Microphone, Recording' })).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search all settings' }).fill('xyznotasetting');
  await expect(results).toHaveText('No results');
  await expect(results.locator('.settings-card, h2')).toHaveCount(0);
  const empty = results.locator('.settings-search-empty');
  const lineHeight = await empty.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
  const height = await empty.evaluate(el => el.getBoundingClientRect().height - parseFloat(getComputedStyle(el).paddingTop) * 2);
  expect(height).toBe(lineHeight);
});

test('the search field icon and clear button sit centered inside the field', async ({ page }) => {
  await search(page, 'audio', 'light');
  const field = page.getByRole('searchbox', { name: 'Search all settings' });
  const clear = page.getByRole('button', { name: 'Clear settings search' });
  const [f, icon, c] = await Promise.all([
    field.boundingBox(), page.locator('.settings-search-icon').boundingBox(), clear.boundingBox(),
  ]);
  for (const box of [icon!, c!]) expect(Math.abs(box.y + box.height / 2 - (f!.y + f!.height / 2))).toBeLessThanOrEqual(0.5);
  // Magnifier and clear button centers sit the same distance in from each edge.
  expect(icon!.x + icon!.width / 2 - f!.x).toBe(f!.x + f!.width - (c!.x + c!.width / 2));
  expect(c!.width).toBe(20);
  await clear.click();
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
});
