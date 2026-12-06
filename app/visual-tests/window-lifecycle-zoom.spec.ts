import { expectNativeChromeClearance } from './native-chrome';
import { expect, test, type Page } from '@playwright/test';

async function mountDiagnostics(page: Page) {
  await page.evaluate(async () => {
    const paths = ['/node_modules/.vite/deps/react.js', '/node_modules/.vite/deps/react-dom_client.js', '/src/components/log-viewer/DiagnosticsWindowApp.tsx'];
    const [{ default: React }, { default: ReactDOM }, { DiagnosticsWindowApp }] = await Promise.all(paths.map(path => import(path)));
    document.getElementById('root')!.style.display = 'none';
    const host = document.createElement('div');
    host.id = 'zoom-diagnostics';
    document.body.append(host);
    ReactDOM.createRoot(host).render(React.createElement(DiagnosticsWindowApp));
  });
  await expect(page.locator('#zoom-diagnostics .ui-window-header')).toContainText('Diagnostics');
}

async function startLifecycle(page: Page) {
  await page.evaluate(async () => {
    const path = '/src/lib/windowLifecycle.tsx';
    const { startWindowLifecycle } = await import(path);
    // The browser has no native webview. Exercise the production bridge's
    // shortcuts and CSS updates, and measure in CSS coordinates below.
    startWindowLifecycle(async () => {}, false);
  });
}

async function setZoom(page: Page, zoom: number) {
  await page.keyboard.press('Control+0');
  for (let count = 0; count < Math.abs(Math.round((zoom - 1) * 10)); count++) {
    await page.keyboard.press(zoom < 1 ? 'Control+-' : 'Control++');
  }
  await page.setViewportSize({ width: Math.round(840 / zoom), height: Math.round(620 / zoom) });
}

// Zoom and traffic-light clearance are pure CSS/layout geometry independent of
// light/dark theme; reuse one loaded page per workspace across zoom steps.
test('Home native chrome clearance across zoom levels (expanded and collapsed)', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 620 });
  await page.goto('/visual-fixtures.html?state=idle&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  await startLifecycle(page);
  const header = page.locator('#root .ui-window-header');

  for (const zoom of [0.5, 1, 1.1, 1.2]) {
    await setZoom(page, zoom);
    expect(await header.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBeCloseTo(80 / zoom, 2);
    for (const collapse of [false, true]) {
      const action = page.getByRole('button', { name: collapse ? 'Collapse sidebar' : 'Expand sidebar', exact: true });
      if (await action.count()) await action.click();
      await expect(page.locator('.home-sidebar')).toHaveAttribute('data-collapsed', String(collapse));
      await expectNativeChromeClearance(page, header, zoom, !collapse);
    }
  }
});

for (const workspace of ['Settings', 'Diagnostics'] as const) {
  test(`${workspace} reserves native traffic-light width and clearance across zoom levels`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 620 });
    await page.goto('/visual-fixtures.html?state=settings&appearance=light');
    await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
    if (workspace === 'Diagnostics') await mountDiagnostics(page);
    const header = page.locator(workspace === 'Settings'
      ? '#root .ui-window-header' : '#zoom-diagnostics .ui-window-header');
    await expect(header).toBeVisible();
    await startLifecycle(page);

    const nativeInset = await header.evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft));
    expect(nativeInset).toBe(80);

    for (const zoom of [0.5, 1, 1.1, 1.2]) {
      await setZoom(page, zoom);
      expect(await header.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))).toBeCloseTo(80 / zoom, 2);
      if (zoom === 0.5) {
        await expect(header).toHaveCSS('padding-left', '160px');
        const layout = await header.evaluate((element) => {
          const content = element.querySelector('.ui-window-header-content')!;
          const first = content.firstElementChild!;
          return {
            headerHeight: element.getBoundingClientRect().height,
            contentLeft: content.getBoundingClientRect().left,
            firstLeft: first.getBoundingClientRect().left,
            firstWidth: first.getBoundingClientRect().width,
            zoom: document.documentElement.style.getPropertyValue('--ui-window-page-zoom'),
          };
        });
        expect(layout.zoom).toBe('0.5');
        expect(layout.headerHeight).toBeGreaterThan(0);
        expect(layout.contentLeft * 0.5).toBe(nativeInset);
        expect(layout.firstLeft * 0.5).toBeGreaterThanOrEqual(nativeInset);
        expect(layout.firstWidth).toBeGreaterThan(0);
      }
      await expectNativeChromeClearance(page, header, zoom, undefined);
      if (workspace === 'Settings' && zoom === 1.1) await expect(page.locator('.settings-sidebar')).toHaveCSS('width', '56px');
    }

    // Changing the design token must still control the compensated inset;
    // the bridge never duplicates the 5rem measurement in JavaScript.
    await setZoom(page, 0.5);
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-window-controls-inset', 'calc(4rem + 20px)'));
    await expect(header).toHaveCSS('padding-left', '168px');
    await page.keyboard.press('Control+0');
    await page.setViewportSize({ width: 840, height: 620 });
    await expect(header).toHaveCSS('padding-left', '84px');
    await page.keyboard.press('Control++');
    await page.keyboard.press('Control++');
    await expect(header).toHaveCSS('padding-left', '70px');
  });
}
