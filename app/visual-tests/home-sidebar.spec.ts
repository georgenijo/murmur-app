import { expect, test } from '@playwright/test';
import { expectNativeChromeClearance } from './native-chrome';

const fixture = (appearance = 'light', state = 'idle') => `/visual-fixtures.html?state=${state}&appearance=${appearance}`;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
});

// Sidebar width, chrome clearance, and typography geometry are theme-independent.
const appearance = 'light';
test(`${appearance} Home sidebar expanded, collapsed, and narrow geometry`, async ({ page }) => {
  const assertSidebar = async (state: 'expanded' | 'collapsed' | 'narrow') => {
    const sidebar = page.getByRole('complementary', { name: 'Murmur navigation' });
    const collapsed = state !== 'expanded';
    await expect(sidebar).toHaveCSS('width', collapsed ? '48px' : '208px');
    await expect(sidebar).toHaveAttribute('data-collapsed', String(collapsed));
    await expect(page.locator('.ui-window-header').getByRole('button', { name: collapsed ? 'Expand sidebar' : 'Collapse sidebar' })).toHaveAttribute('aria-expanded', String(!collapsed));
    await expectNativeChromeClearance(page, page.locator('.ui-window-header'), 1, !collapsed);
    const selected = sidebar.locator('[aria-current="page"]');
    await expect(selected).toHaveCSS('box-shadow', 'none');
    await expect(sidebar.getByRole('note')).toHaveCount(0);
    const indicator = await selected.evaluate(el => { const style = getComputedStyle(el, '::before'); return { content: style.content, top: style.top, height: style.height, transform: style.transform }; });
    if (collapsed) expect(indicator.content).toBe('none');
    else {
      const height = (await selected.boundingBox())!.height;
      expect(parseFloat(indicator.top)).toBeCloseTo(height / 2, 1);
      expect(indicator.transform).not.toBe('none');
    }
    for (const selector of ['.home-month-stat-value', '.home-dashboard .dashboard-eyebrow', '.history-date-label']) {
      const text = page.locator(selector).first();
      if (await text.count()) {
        await expect(text).toHaveCSS('font-variant-numeric', 'tabular-nums');
        expect(await text.evaluate(el => getComputedStyle(el).fontFamily)).toBe(await page.locator('html').evaluate(el => getComputedStyle(el).fontFamily));
      }
    }
    for (const label of ['Home', 'Notetaker', 'Insights']) {
      const item = sidebar.getByRole('button', { name: label, exact: true });
      await expect(item).toBeVisible();
      await expect(item).toBeEnabled();
      if (collapsed) {
        await expect(item).toHaveCSS('width', '32px');
        await expect(item).toHaveCSS('height', '32px');
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(state === 'narrow' ? 720 : 1100);
  };
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(fixture(appearance, 'idle'));
  await assertSidebar('expanded');
  await page.setViewportSize({ width: 720, height: 560 });
  await assertSidebar('narrow');
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(fixture(appearance, 'home-sidebar-collapsed'));
  await assertSidebar('collapsed');
});

test('T3 breakpoint collapses Home only and restores width and desktop preference', async ({ page }) => {
  await page.goto(fixture());
  const sidebar = page.locator('.home-sidebar');
  const resize = page.getByRole('separator', { name: 'Sidebar width' });
  await resize.focus();
  await page.keyboard.press('ArrowRight');
  await expect(sidebar).toHaveCSS('width', '224px');
  await page.getByRole('button', { name: 'Insights', exact: true }).click();
  const insights = page.getByRole('navigation', { name: 'Main destinations' }).getByRole('button', { name: 'Insights', exact: true });
  await insights.focus();
  await page.setViewportSize({ width: 767, height: 620 });
  await expect(sidebar).toHaveCSS('width', '48px');
  await expect(insights).toBeFocused();
  await expect(insights).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-base-ui-portal] [data-current]')).toHaveText('Insights');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar).toHaveCSS('width', '224px');
  await page.setViewportSize({ width: 768, height: 620 });
  await expect(sidebar).toHaveCSS('width', '224px');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.setViewportSize({ width: 720, height: 560 });
  await page.setViewportSize({ width: 840, height: 620 });
  await expect(sidebar).toHaveCSS('width', '48px');
  await expect(insights).toHaveAttribute('aria-current', 'page');
  // Settings remains owned by #848, including its old compact breakpoint.
  await page.goto('/visual-fixtures.html?state=settings');
  for (const width of [720, 767, 840]) {
    await page.setViewportSize({ width, height: 620 });
    await expect(page.locator('.settings-sidebar')).toHaveCSS('width', width < 768 ? '56px' : '208px');
  }
});

test('keyboard toggle, bounded separator and collapsed navigation keep accessible names', async ({ page }) => {
  await page.goto(fixture());
  const sidebar = page.locator('.home-sidebar');
  const toggle = page.getByRole('button', { name: 'Collapse sidebar' });
  const separator = page.getByRole('separator', { name: 'Sidebar width' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(sidebar).toHaveCSS('width', '48px');
  await expect(page.getByRole('separator')).toHaveCount(0);
  // Header actions precede navigation now that the toggle lives in native chrome.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Open customization and settings' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Home', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Notetaker', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Main destinations' }).getByRole('button', { name: 'Notetaker' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Insights', exact: true }).hover();
  await expect(page.locator('[data-base-ui-portal] [data-current]')).toHaveText('Insights');
  await page.getByRole('button', { name: 'Expand sidebar' }).focus();
  await page.keyboard.press('Space');
  await expect(sidebar).toHaveCSS('width', '208px');
  await separator.focus();
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
  await expect(separator).toHaveAttribute('aria-valuemin', '208');
  await expect(separator).toHaveAttribute('aria-valuemax', '384');
  for (const [key, width] of [['End', 384], ['ArrowRight', 384], ['Home', 208], ['ArrowLeft', 208], ['ArrowRight', 224], ['Shift+ArrowRight', 256], ['ArrowLeft', 240]] as const) {
    await page.keyboard.press(key);
    await expect(separator).toHaveAttribute('aria-valuenow', String(width));
    await expect(sidebar).toHaveCSS('width', `${width}px`);
  }
  // Automatic collapse returns keyboard focus from the removed separator to the toggle.
  await page.setViewportSize({ width: 720, height: 560 });
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeFocused();
});

test('pointer resizing clamps, commits, and rolls back on cancellation, lost capture, blur and breakpoint', async ({ page }) => {
  await page.goto(fixture());
  const sidebar = page.locator('.home-sidebar');
  const separator = page.getByRole('separator', { name: 'Sidebar width' });
  const start = async () => {
    const box = (await separator.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 80);
    await page.mouse.down();
  };
  await start();
  await page.mouse.move(1000, 130);
  await expect(sidebar).toHaveCSS('width', '384px');
  await page.mouse.move(0, 130);
  await expect(sidebar).toHaveCSS('width', '208px');
  await page.mouse.move(300, 130);
  await page.mouse.up();
  const committed = await sidebar.evaluate((el) => el.getBoundingClientRect().width);
  expect(committed).toBeGreaterThan(208);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar).toHaveCSS('width', `${committed}px`);
  for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'breakpoint']) {
    await start();
    await page.mouse.move(380, 130);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else if (cancel === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else if (cancel === 'breakpoint') await page.setViewportSize({ width: 720, height: 560 });
    else await separator.evaluate((el, type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true })), cancel);
    await page.mouse.up();
    if (cancel === 'breakpoint') await page.setViewportSize({ width: 880, height: 720 });
    await expect(sidebar, cancel).toHaveCSS('width', `${committed}px`);
    await expect(sidebar).toHaveAttribute('data-resizing', 'false');
  }
});

test('default, minimum and small browser windows measure the real Home resize bounds', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 620 });
  await page.goto(fixture());
  for (const width of [1100, 840, 768, 720]) {
    await page.setViewportSize({ width, height: width === 720 ? 560 : 620 });
    if (width === 720) await page.goto(fixture());
    const sidebar = page.locator('.home-sidebar');
    await expect(sidebar).toHaveCSS('width', width <= 767 ? '48px' : '208px');
    if (width <= 767) await page.getByRole('button', { name: 'Expand sidebar' }).click();
    const separator = page.getByRole('separator', { name: 'Sidebar width' });
    await expect(separator).toHaveCSS('width', '8px');
    await expect(separator).toHaveCSS('touch-action', 'none');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCSS('width', '32px');
    await expect(sidebar.locator('.home-nav-icon').first()).toHaveCSS('width', '16px');
    await separator.focus();
    for (const [key, expected] of [['End', 384], ['Home', 208]] as const) {
      await page.keyboard.press(key);
      await expect(sidebar).toHaveCSS('width', `${expected}px`);
      const bounds = await page.locator('.main-dashboard-workspace').boundingBox();
      expect(bounds!.x).toBe(expected);
      expect(bounds!.width).toBe(width - expected);
      expect(await page.locator('.home-dashboard').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  }
});

test('a delayed initial narrow media notification preserves explicit expansion and resize geometry', async ({ page }) => {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    const sidebarMedia: MediaQueryList[] = [];
    Object.assign(window, { sidebarMedia });
    window.matchMedia = (query) => {
      const media = matchMedia(query);
      if (query === '(max-width: 767px)') sidebarMedia.push(media);
      return media;
    };
  });
  await page.setViewportSize({ width: 720, height: 560 });
  await page.goto(fixture());
  const sidebar = page.locator('.home-sidebar');
  await expect(sidebar).toHaveCSS('width', '48px');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  const separator = page.getByRole('separator', { name: 'Sidebar width' });
  await separator.focus();
  await page.keyboard.press('End');
  await expect(sidebar).toHaveCSS('width', '384px');
  await page.keyboard.press('Home');
  await expect(sidebar).toHaveCSS('width', '208px');
  // Deliver the query's initial notification after the user's expansion and
  // keyboard resize, exactly between the width check and workspace measurement.
  await page.evaluate(() => {
    const { sidebarMedia } = window as unknown as { sidebarMedia: MediaQueryList[] };
    if (!sidebarMedia.length) throw new Error('Home media subscription was not created');
    for (const media of sidebarMedia) {
      media.dispatchEvent(new MediaQueryListEvent('change', { matches: media.matches, media: media.media }));
    }
  });
  await expect(sidebar).toHaveAttribute('data-collapsed', 'false');
  await expect(sidebar).toHaveCSS('width', '208px');
  await expect(separator).toHaveAttribute('aria-valuenow', '208');
  const bounds = (await page.locator('.main-dashboard-workspace').boundingBox())!;
  expect(bounds.x).toBe(208);
  expect(bounds.width).toBe(512);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(720);
});
