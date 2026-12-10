import { expect, test, type Page } from '@playwright/test';

// Settings rows say what they are; explanations of self-evident settings live
// in a hover hint. This guards the quiet layout: most rows are label-only and
// standard height, visible captions never clip, and hints stay reachable.

async function open(page: Page, pane: string) {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=settings&appearance=light');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  await page.locator('.settings-sidebar').getByRole('button', { name: pane, exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
}

for (const pane of ['General', 'Recording', 'Delivery', 'Meetings', 'Text & vocabulary']) {
  test(`${pane} rows stay label-first and captions never clip`, async ({ page }) => {
    await page.setViewportSize({ width: 840, height: 620 });
    await open(page, pane);
    const result = await page.locator('.settings-section .settings-setting-row').evaluateAll((rows) => {
      const visible = rows.filter((row) => row.getBoundingClientRect().height > 0 && !row.closest('[aria-hidden="true"], [inert]'));
      const failures: string[] = [];
      let captioned = 0;
      for (const row of visible) {
        const label = row.querySelector('.settings-row-title, .settings-title-description > :first-child')?.textContent?.trim() ?? '?';
        const box = row.getBoundingClientRect();
        const caption = row.querySelector<HTMLElement>('.settings-row-description');
        if (caption) {
          captioned += 1;
          const c = caption.getBoundingClientRect();
          // Wider Linux fonts must wrap, never overflow the row or clip.
          if (caption.scrollWidth > caption.clientWidth + 1 || c.right > box.right + 0.5 || c.bottom > box.bottom + 0.5) failures.push(`${label}: caption clipped`);
          const lines = Math.round(c.height / parseFloat(getComputedStyle(caption).lineHeight));
          if (lines > 2) failures.push(`${label}: caption runs ${lines} lines`);
        }
        const hint = row.querySelector<HTMLElement>(':scope > .settings-row-layout > .settings-title-description > .sr-only');
        if (hint && !caption && row.querySelector('[role="switch"]') && Math.round(box.height) !== 52) failures.push(`${label}: hinted switch row is ${box.height}px, not 52px`);
        if (hint && getComputedStyle(hint).position !== 'absolute') failures.push(`${label}: hint takes layout space`);
      }
      return { failures, captioned, total: visible.length };
    });
    expect(result.failures).toEqual([]);
    // Captions are the exception, not the rule.
    expect(result.captioned).toBeLessThanOrEqual(Math.floor(result.total / 2));
  });
}

test('a hinted title shows its hint on hover and describes its switch', async ({ page }) => {
  await open(page, 'Delivery');
  const row = page.locator('[data-setting-target="history-changes"]');
  const toggle = row.getByRole('switch');
  await expect(toggle).toHaveAccessibleDescription('Add a History action that compares what was heard with what was delivered');
  await expect(row.locator('.settings-row-description')).toHaveCount(0);
  const title = row.locator('.settings-row-hinted');
  await title.hover();
  const tip = page.locator('.ui-tooltip', { hasText: 'compares what was heard' });
  await expect(tip).toBeVisible();
  const [t, r] = [await tip.boundingBox(), await row.boundingBox()];
  // The hint opens above the title, inside the row's horizontal extent.
  expect(t!.y + t!.height).toBeLessThanOrEqual(r!.y + 12);
  expect(t!.x).toBeGreaterThanOrEqual(r!.x - 1);
  expect(t!.x + t!.width).toBeLessThanOrEqual(r!.x + r!.width + 1);
});
