import { expect, test } from '@playwright/test';

const navigationLabels = [
  'General',
  'Recording',
  'Delivery',
  'Meetings',
  'Text & vocabulary',
  'AI & models',
  'Appearance',
] as const;

// Pair light+desktop and dark+compact so both appearances and both widths are covered.
const cases = [
  { appearance: 'light' as const, width: 880, height: 720, label: 'desktop' },
  { appearance: 'dark' as const, width: 720, height: 560, label: 'compact' },
] as const;

for (const { appearance, ...viewport } of cases) {
  test(`${appearance} Settings selection remains clear at ${viewport.label} width`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/visual-fixtures.html?state=settings&appearance=${appearance}`);

      const fixture = page.locator('[data-visual-ready="true"]');
      const navigation = page.getByRole('navigation', { name: 'Settings pages' });
      await expect(fixture).toBeVisible();
      await expect(navigation).toBeVisible();
      await expect(navigation.getByRole('button')).toHaveText(navigationLabels);

      await expect(navigation.getByRole('button', { name: 'General', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { name: 'General', exact: true, level: 1 })).toBeVisible();
      const customize = navigation.getByRole('button', { name: 'Text & vocabulary', exact: true });
      await customize.click();
      await expect(customize).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { name: 'Text & vocabulary', exact: true, level: 1 })).toBeVisible();

      const customizeIcon = customize.locator('svg').evaluate((svg) => svg.innerHTML);
      const appearanceIcon = navigation.getByRole('button', { name: 'Appearance', exact: true }).locator('svg').evaluate((svg) => svg.innerHTML);
      expect(await customizeIcon).not.toBe(await appearanceIcon);

      await expect(customize).toHaveCSS('border-top-width', '0px');
      await expect(customize).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

      expect(await customize.evaluate(node => getComputedStyle(node, '::before').height)).toBe('16px');
      const delivery = navigation.getByRole('button', { name: 'Delivery', exact: true });
      await delivery.click();
      await expect(delivery).toHaveAttribute('aria-current', 'page');
      await expect(customize).not.toHaveAttribute('aria-current', 'page');
    });
}
