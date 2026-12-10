import { expect, test, type Page } from '@playwright/test';
import { compact, desktop } from './surface-matrix';

// Apple-style first run: quiet dot progress, one centred idea per step, and a
// summary whose values share one trailing edge.
const progress = (page: Page) => page.locator('.onboarding-stages').evaluate((list) => {
  const items = Array.from(list.querySelectorAll('li'));
  const box = list.getBoundingClientRect();
  const dots = items.map((item) => {
    const r = item.getBoundingClientRect();
    return { width: r.width, height: r.height, current: item.hasAttribute('aria-current'), name: item.textContent };
  });
  const first = items[0].getBoundingClientRect();
  const last = items[items.length - 1].getBoundingClientRect();
  return { dots, centerOffset: (first.left + last.right) / 2 - (box.left + box.right) / 2 };
});

const contentBalance = (page: Page) => page.locator('.onboarding-content').evaluate((content) => {
  const box = content.getBoundingClientRect();
  const style = getComputedStyle(content);
  const children = Array.from(content.children).filter((child) => getComputedStyle(child).position !== 'absolute');
  const top = children[0].getBoundingClientRect().top - box.top - parseFloat(style.paddingTop);
  const bottom = box.bottom - parseFloat(style.paddingBottom) - children[children.length - 1].getBoundingClientRect().bottom;
  return { top, bottom, overflow: content.scrollHeight > content.clientHeight + 1 };
});

for (const size of [compact, desktop]) {
  test.describe(`Onboarding layout ${size.width}x${size.height}`, () => {
    test.use({ viewport: size, colorScheme: 'light' });

    test('progress is a quiet row of named dots and permission steps centre one idea', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/visual-fixtures.html?state=copy-onboarding&permission=unknown&appearance=light&installed=true');
      await expect(page.getByRole('heading', { name: 'Welcome to Murmur', exact: true })).toBeVisible();

      const welcome = await progress(page);
      expect(welcome.dots.map((dot) => dot.name)).toEqual(['Welcome', 'Permissions', 'Speech model', 'Shortcut', 'Ready']);
      for (const dot of welcome.dots) {
        expect(dot.height).toBe(6);
        expect(dot.width).toBe(dot.current ? 18 : 6);
      }
      expect(Math.abs(welcome.centerOffset)).toBeLessThan(1);

      await page.getByRole('button', { name: 'Get started', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Microphone access', exact: true })).toBeVisible();
      await expect(page.locator('.onboarding-stages [aria-current=step]')).toHaveText('Permissions');
      // The heading names the permission; no card repeats it.
      await expect(page.locator('.dialog-card')).toHaveCount(0);
      const status = await page.locator('.onboarding-permission-state').boundingBox();
      const heading = await page.locator('.onboarding-heading h1').boundingBox();
      expect(Math.abs((status!.x + status!.width / 2) - (heading!.x + heading!.width / 2))).toBeLessThan(1);
      // Subtitle stays one short sentence: at most two lines even with wide fallback fonts.
      const subtitle = await page.locator('.onboarding-heading p').evaluate((p) => p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight));
      expect(subtitle).toBeLessThanOrEqual(2.05);
      await expect.poll(async () => {
        const balance = await contentBalance(page);
        return !balance.overflow && Math.abs(balance.top - balance.bottom) < 2;
      }).toBe(true);
    });

    test('summary values share one trailing edge and the subtitle names the real shortcut', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/visual-fixtures.html?state=copy-onboarding&permission=granted&appearance=light&installed=true');
      await page.getByRole('button', { name: 'Get started', exact: true }).click();
      for (let index = 0; index < 6; index += 1) {
        await page.locator('[data-default-scope] button[data-default-button]').click();
      }
      await expect(page.getByRole('heading', { name: "You're all set", exact: true })).toBeVisible();
      await expect(page.locator('.onboarding-heading p')).toHaveText('Hold or double-tap ⇧ Left Shift to dictate.');
      const rows = await page.locator('.onboarding-summary-row').evaluateAll((nodes) => nodes.map((row) => {
        const box = row.getBoundingClientRect();
        const label = row.querySelector('.onboarding-summary-label')!.getBoundingClientRect();
        const value = row.querySelector('.onboarding-summary-value')!.getBoundingClientRect();
        return { height: box.height, gap: box.right - value.right, overlap: label.right > value.left, text: value.width > 0 };
      }));
      expect(rows).toHaveLength(5);
      for (const row of rows) {
        expect(row.overlap).toBe(false);
        expect(row.height).toBeLessThanOrEqual(40);
        expect(Math.abs(row.gap - rows[0].gap)).toBeLessThan(1);
      }
      await expect(page.getByRole('list', { name: 'Setup summary' }).getByRole('listitem')).toHaveCount(5);
    });
  });
}
