import { expect, type Locator, type Page } from '@playwright/test';

/** Browser layout only: native buttons remain AppKit's responsibility. */
export async function expectNativeChromeClearance(page: Page, header: Locator, zoom: number, main = false) {
  const layout = await header.evaluate((element) => {
    const style = getComputedStyle(element);
    const stops = [...style.backgroundImage.matchAll(/([\d.]+)px/g)].map(match => Number(match[1]));
    return {
      strip: Math.max(0, ...stops),
      inset: parseFloat(style.paddingLeft),
      background: style.backgroundImage,
    };
  });
  expect(layout.strip === 0 || layout.strip * zoom >= 70, `painted strip ${layout.strip}px at zoom ${zoom}: ${layout.background}`).toBe(true);
  if (main) {
    expect(layout.strip).toBe(0);
    const nav = header.getByRole('navigation', { name: 'Main destinations' });
    const bounds = (await nav.boundingBox())!;
    expect(bounds.x * zoom).toBeGreaterThanOrEqual(layout.inset * zoom - 0.1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual((await header.locator('.daybook-tools').boundingBox())!.x);
    await expect(nav.getByRole('button', { name: 'Dictations' })).not.toHaveAttribute('data-tauri-drag-region');
  }
}
