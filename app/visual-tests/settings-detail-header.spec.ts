import { expect, test, type Page } from '@playwright/test';

// Every Settings page shares one title bar. A detail page adds a borderless
// chevron beside its title instead of a bordered button above the content, so
// the bar's height, the title's line, and where content starts never move.

type HeaderGeometry = {
  barTop: number; barHeight: number;
  titleTop: number; titleCenter: number; titleLeft: number; titleHeight: number; titleLineHeight: number;
  titleClipped: boolean;
  back: null | { left: number; right: number; center: number; width: number; height: number; borderTop: string; background: string };
  contentTop: number; contentLeft: number;
  pageOverflow: number;
};

async function measure(page: Page): Promise<HeaderGeometry> {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('.settings-content-topbar')!.getBoundingClientRect();
    const h1 = document.querySelector<HTMLElement>('.settings-content-topbar h1')!;
    const title = h1.getBoundingClientRect();
    const backEl = document.querySelector<HTMLElement>('.settings-content-topbar .settings-back-btn');
    const back = backEl?.getBoundingClientRect();
    const first = document.querySelector<HTMLElement>('.settings-content-container .settings-section, .settings-content-container > section')!;
    const firstBox = first.getBoundingClientRect();
    return {
      barTop: bar.top, barHeight: bar.height,
      titleTop: title.top, titleCenter: title.top + title.height / 2, titleLeft: title.left,
      titleHeight: title.height, titleLineHeight: parseFloat(getComputedStyle(h1).lineHeight),
      titleClipped: h1.scrollWidth > h1.clientWidth,
      back: back ? {
        left: back.left, right: back.right, center: back.top + back.height / 2, width: back.width, height: back.height,
        borderTop: getComputedStyle(backEl!).borderTopWidth, background: getComputedStyle(backEl!).backgroundColor,
      } : null,
      contentTop: firstBox.top, contentLeft: firstBox.left,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function openPath(page: Page, path: readonly string[]) {
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: path[0], exact: true }).click();
  if (path[1]) await page.locator('main [data-testid=settings-content]').getByRole('button', { name: new RegExp(`^${path[1]}`) }).first().click();
  await expect(page.locator('.settings-content-topbar h1')).toHaveText(path[2] ?? path[0]);
}

const topLevel = [['General'], ['Recording'], ['Delivery'], ['Meetings'], ['Text & vocabulary'], ['AI & models']] as const;
const details = [
  ['General', 'Keyboard shortcuts', 'Keyboard shortcuts', 'Back to General'],
  ['AI & models', 'Speech-to-text', 'Speech-to-text', 'Back to AI & models'],
] as const;

for (const viewport of [{ width: 880, height: 720 }, { width: 640, height: 560 }]) {
  test(`Settings title bar keeps one geometry on top-level and detail pages at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/visual-fixtures.html?state=settings&appearance=light');
    await expect(page.locator('[data-visual-ready=true]')).toBeVisible();

    const reference: HeaderGeometry[] = [];
    for (const path of topLevel) {
      await openPath(page, path);
      const g = await measure(page);
      expect(g.back, path[0]).toBeNull();
      reference.push(g);
    }
    const base = reference[0];
    for (const g of reference) {
      expect(g.barHeight).toBe(base.barHeight);
      expect(g.titleTop).toBe(base.titleTop);
      expect(g.titleLeft).toBe(base.titleLeft);
      expect(g.contentTop).toBe(base.contentTop);
    }

    for (const [parent, row, title, backName] of details) {
      await openPath(page, [parent, row, title]);
      const g = await measure(page);
      // Same bar, same title line, content starts where it does on every page.
      expect(g.barTop, title).toBe(base.barTop);
      expect(g.barHeight, title).toBe(base.barHeight);
      expect(g.titleTop, title).toBe(base.titleTop);
      expect(g.contentTop, title).toBe(base.contentTop);
      expect(g.contentLeft, title).toBe(base.contentLeft);
      // One line, no wrap, no page overflow.
      expect(g.titleHeight, title).toBe(g.titleLineHeight);
      expect(g.pageOverflow, title).toBe(0);
      // A borderless 28pt chevron on the title's centerline, just before it.
      expect(g.back, title).not.toBeNull();
      const back = g.back!;
      expect(back.borderTop, title).toBe('0px');
      expect(back.background, title).toBe('rgba(0, 0, 0, 0)');
      expect(back.width, title).toBe(28);
      expect(back.height, title).toBe(28);
      expect(Math.abs(back.center - g.titleCenter), title).toBeLessThanOrEqual(0.5);
      expect(g.titleLeft - back.right, title).toBeGreaterThanOrEqual(4);
      expect(g.titleLeft - back.right, title).toBeLessThanOrEqual(8);
      // The chevron hangs into the gutter; the title moves by less than the button's width.
      expect(back.left, title).toBeLessThan(base.titleLeft);
      expect(g.titleLeft - base.titleLeft, title).toBeLessThan(back.width);
      await expect(page.getByRole('button', { name: backName, exact: true })).toBeVisible();
    }
  });
}

test('the back chevron is keyboard reachable, returns to its row, and keeps focus visible', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
  await openPath(page, ['General', 'Keyboard shortcuts', 'Keyboard shortcuts']);
  const back = page.getByRole('button', { name: 'Back to General', exact: true });
  // The chevron is the first stop after the sidebar.
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await expect(back).toHaveCSS('outline-style', 'solid');
  // Space presses the focused button; Return is reserved for default buttons.
  await page.keyboard.press('Space');
  await expect(page.locator('.settings-content-topbar h1')).toHaveText('General');
  await expect(page.locator('main').getByRole('button', { name: /^Keyboard shortcuts/ })).toBeFocused();

  await openPath(page, ['AI & models', 'Speech-to-text', 'Speech-to-text']);
  await page.locator('main [data-testid=settings-content]').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Meta+BracketLeft');
  await expect(page.locator('.settings-content-topbar h1')).toHaveText('AI & models');
  await expect(page.locator('main').getByRole('button', { name: /^Speech-to-text/ })).toBeFocused();
});

test('search results open with a count, not a second Search heading', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search all settings' }).fill('shortcut');
  const results = page.getByRole('region', { name: 'Settings search results' });
  await expect(page.locator('.settings-content-topbar h1')).toHaveText('Search');
  await expect(results.getByRole('heading', { name: 'Search', exact: true })).toHaveCount(0);
  const count = results.getByRole('heading', { level: 2 });
  await expect(count).toHaveText(/^\d+ results?$/);
  // The count starts on the same edge as the result icons beneath it.
  const [countLeft, iconLeft] = await Promise.all([
    count.evaluate((el) => el.getBoundingClientRect().left),
    results.locator('.settings-search-result svg').first().evaluate((el) => el.getBoundingClientRect().left),
  ]);
  expect(countLeft).toBe(iconLeft);
  await expect(results.getByRole('button', { name: /^Keyboard shortcuts/ })).toContainText('General');
});
