import { expect, test, type Page } from '@playwright/test';
import { expectConcentricSegments } from './segmented-geometry';

async function expectTitleBarHitTarget(page: Page) {
  const hits = await page.evaluate(() => {
    const header = document.querySelector('.ui-window-header')!;
    const bounds = header.getBoundingClientRect();
    return [120, innerWidth / 2, innerWidth - 24].map((x) => {
      const hit = document.elementFromPoint(x, bounds.top + bounds.height / 2);
      return !!hit && header.contains(hit) && hit.hasAttribute('data-tauri-drag-region');
    });
  });
  expect(hits).toEqual([true, true, true]);
}

// `setViewportSize` resolves before the renderer has produced a frame at the new size, so
// `(max-height: 660px)` rules and centering can still reflect the previous viewport (the
// model step briefly keeps its 32px padding at 840x620, shifting `.model-options` by 2px).
// Wait for two animation frames so every geometry read sees the resized layout.
async function resizeViewport(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

// Centered welcome/model coordinates and drag-region hit targets are theme-independent;
// check both desktop and minimum viewports on one walkthrough instead of reloading twice.
test('first-run native chrome and model focus stay reachable at 1100x780 and 840x620 (light)', async ({ page }) => {
  const sizes = [{ width: 1100, height: 780 }, { width: 840, height: 620 }] as const;
  await page.setViewportSize(sizes[0]);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=copy-onboarding&permission=granted&installed=true&appearance=light');
  await expect(page.getByRole('heading', { name: 'Welcome to Murmur', exact: true })).toBeVisible();
  for (const size of sizes) {
    await resizeViewport(page, size);
    await expectTitleBarHitTarget(page);
    // Raising the header must leave the approved Welcome composition intact.
    expect(await page.locator('.onboarding-content').boundingBox()).toEqual({
      x: (size.width - 440) / 2, y: (size.height - 48 - 202) / 2, width: 440, height: 202,
    });
  }

  await page.getByRole('button', { name: 'Get started', exact: true }).click();
  for (const title of ['Microphone access', 'Accessibility access', 'System audio access', 'Calendar access', 'Speech model', 'Recording shortcut', "You're all set"]) {
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expectTitleBarHitTarget(page);
    if (title === 'Speech model') {
      const cards = page.locator('.model-option');
      await page.keyboard.press('Tab'); // Establish keyboard modality before moving focus.
      for (const size of sizes) {
        await resizeViewport(page, size);
        for (const card of [cards.first(), cards.last()]) {
          await card.focus();
          await expect(card).toBeFocused();
          const focus = await card.evaluate((node) => {
            const style = getComputedStyle(node);
            const bounds = node.getBoundingClientRect();
            const clip = node.closest('.onboarding-content')!.getBoundingClientRect();
            const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            return {
              visible: node.matches(':focus-visible'), width: style.outlineWidth,
              inside: reach <= 0 && bounds.left >= clip.left && bounds.right <= clip.right,
              withinViewport: bounds.top >= 0 && bounds.bottom <= innerHeight,
              cardWidth: bounds.width,
            };
          });
          expect(focus).toEqual({ visible: true, width: '2px', inside: true, withinViewport: true, cardWidth: 620 });
        }
      }
    }
    if (title === 'Recording shortcut') await expectConcentricSegments(page.getByRole('group', { name: 'Recording trigger' }));
    if (title === "You're all set") await expect(page.getByText('Try it out', { exact: true })).toHaveCount(0);
    if (title !== "You're all set") await page.getByRole('navigation', { name: 'Setup step actions' }).getByRole('button', { name: 'Continue', exact: true }).click();
  }

  await page.goto('/visual-fixtures.html?state=first-run-model&appearance=light');
  await expect(page.getByRole('heading', { name: 'Speech model', exact: true })).toBeVisible();
  for (const size of sizes) {
    await resizeViewport(page, size);
    await expectTitleBarHitTarget(page);
    expect(await page.locator('.model-options').boundingBox()).toEqual({ x: (size.width - 620) / 2, y: size.height / 2 - 122, width: 620, height: 258 });
  }
});
