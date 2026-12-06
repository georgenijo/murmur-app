import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, pane: string, appearance = 'light', motion: 'reduce' | 'no-preference' = 'reduce') {
  await page.emulateMedia({ reducedMotion: motion, colorScheme: appearance as 'light' | 'dark' });
  await page.goto(`/visual-fixtures.html?state=settings-folding&page=${pane}&appearance=${appearance}`);
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
}
const advanced = (page: Page) => page.getByRole('button', { name: /^Advanced/ });

// Representative real-browser sheet checks: non-focusing WKWebView click
// activation, inert backdrop, Tab focus trap, and caller focus restoration
// across both Text & vocabulary and Delivery editors in one page load.
test('editor sheets trap Tab focus, mark sidebar inert, and restore non-focusing callers', async ({ page }) => {
  await open(page, 'text');
  const sidebarParent = page.locator('.settings-sidebar').locator('..');
  for (const [label, sheet] of [
    ['Aliases Map', 'Aliases'],
    ['Vocabulary Review', 'Vocabulary'],
  ] as const) {
    const opener = page.locator('main').getByRole('button', { name: new RegExp(`^${label}`) }).first();
    await page.getByRole('searchbox').focus();
    // WKWebView pointer activation can leave focus on the previous control.
    await opener.dispatchEvent('click');
    const dialog = page.getByRole('dialog', { name: sheet, exact: true });
    await expect(dialog).toBeVisible();
    await expect(sidebarParent).toHaveAttribute('inert', '');
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  await page.locator('.settings-sidebar').getByRole('button', { name: 'Delivery', exact: true }).click();
  await advanced(page).click();
  const overridesOpener = page.locator('main').getByRole('button', { name: /^Manage app overrides/ }).first();
  await page.getByRole('searchbox').focus();
  await overridesOpener.dispatchEvent('click');
  const overridesDialog = page.getByRole('dialog', { name: 'App overrides', exact: true });
  await expect(overridesDialog).toBeVisible();
  await expect(sidebarParent).toHaveAttribute('inert', '');
  await page.keyboard.press('Tab');
  expect(await overridesDialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(overridesOpener).toBeFocused();
});

test('folds use the requested timing, preserve values, and immediately exclude closing rows from AX/Tab', async ({ page }) => {
  await open(page, 'text', 'light', 'no-preference');
  const cleanup = page.getByRole('switch', { name: 'Transcript cleanup', exact: true });
  await cleanup.check();
  const child = page.getByRole('switch', { name: 'Remove filler words', exact: true });
  await child.uncheck();
  const branch = page.locator('[data-setting-target=cleanup] + .settings-dependent-branch');
  await expect(branch).toHaveCSS('transition-duration', '0.3s, 0.3s, 0s');
  await expect(child).toBeVisible();
  await child.focus();
  // Keyboard focus can also leave via an external config update; the component
  // test covers that path. Here the real pointer owner closes the branch.
  await cleanup.uncheck();
  await expect(branch).toHaveAttribute('inert', '');
  await expect(branch).toHaveAttribute('aria-hidden', 'true');
  await expect(branch).toHaveCSS('transition-duration', '0.45s, 0.45s, 0s');
  await expect(page.getByRole('switch', { name: 'Remove filler words', exact: true })).toHaveCount(0);
  await expect(branch).toHaveCSS('opacity', '0.4');
  await expect(branch).toHaveCSS('grid-template-rows', '0px');
  await cleanup.check();
  await expect(child).not.toBeChecked();
  const childRow = branch.locator('[data-setting-target=cleanup-filler]');
  await expect(childRow).toHaveCSS('border-top-width', '1px');
  await expect(childRow).toHaveCSS('padding', '7px 16px');
  await expect(childRow.locator('.settings-row-title')).toHaveCSS('font-size', '13px');
  await expect(childRow.locator('.settings-row-title')).toHaveCSS('line-height', '18px');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await cleanup.uncheck();
  expect(parseFloat(await branch.evaluate(el => getComputedStyle(el).transitionDuration))).toBeLessThan(.001);
  await expect(branch).toHaveCSS('grid-template-rows', '0px');
});

test('search for hidden child reveals its off parent with pulse animation without enabling it', async ({ page }) => {
  await open(page, 'delivery', 'light', 'no-preference');
  // Auto-paste defaults on, so turn it off first as a real user would.
  await page.getByRole('switch', { name: 'Auto paste', exact: true }).uncheck();
  for (const [query, parent, child] of [
    ['Project scan', 'developer-terms', 'project-scan'],
    ['Remove filler words', 'cleanup', 'cleanup-filler'],
    ['Paste delay', 'auto-paste', 'paste-delay'],
  ] as const) {
    await page.getByRole('searchbox').fill(query);
    await page.getByRole('button', { name: new RegExp(`^${query}`) }).last().click();
    const target = page.locator(`[data-setting-target="${parent}"]`);
    await expect(target).toHaveClass(/settings-target-flash/);
    await expect(target.getByRole('switch')).not.toBeChecked();
    await expect(page.locator(`[data-setting-target="${child}"]`).filter({ visible: true })).toHaveCount(0);
    await expect(target).toHaveCSS('animation-name', 'settings-search-target-pulse');
  }
});

for (const appearance of ['light', 'dark']) {
  test(`${appearance} settings editor uses the shared modal layer`, async ({ page }) => {
    await open(page, 'text', appearance);
    await advanced(page).click();
    await page.getByRole('switch', { name: 'Developer terms', exact: true }).check();
    await page.getByRole('button', { name: 'Manage project scan', exact: true }).click();
    const modal = await page.evaluate(() => {
      const backdrop = document.querySelector<HTMLElement>('.settings-sheet-backdrop')!;
      const sheet = document.querySelector<HTMLElement>('.settings-editor-sheet')!;
      const token = (style: string, property: keyof CSSStyleDeclaration) => {
        const probe = document.createElement('div');
        probe.style.cssText = `transition:none;${style}`;
        document.body.append(probe);
        const value = getComputedStyle(probe)[property] as string;
        probe.remove();
        return value;
      };
      const backdropStyle = getComputedStyle(backdrop);
      const sheetStyle = getComputedStyle(sheet);
      return { backdrop: backdropStyle.backgroundColor, sheetBackground: sheetStyle.backgroundColor, shadow: sheetStyle.boxShadow, border: sheetStyle.borderTopColor, tokenBackdrop: token('background:var(--ui-scrim)', 'backgroundColor'), tokenSurface: token('background:var(--ui-tint-raised)', 'backgroundColor'), tokenShadow: token('box-shadow:var(--ui-shadow-3)', 'boxShadow'), tokenBorder: token('border:1px solid var(--ui-hairline-strong)', 'borderTopColor') };
    });
    expect(modal.backdrop).toBe(modal.tokenBackdrop);
    expect(modal.sheetBackground).toBe(modal.tokenSurface);
    expect(modal.shadow).toBe(modal.tokenShadow);
    expect(modal.border).toBe(modal.tokenBorder);
  });
}

test('Select recovers usable height when its opening ancestor stops clipping', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 560 });
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await page.goto('/visual-fixtures.html?state=select-fold-review&appearance=light');
  const trigger = page.getByRole('combobox', { name: 'Timeout' });
  await page.getByRole('button', { name: 'Expand timeout' }).click();
  // Invoke the real trigger during the fold, without Playwright waiting for
  // animation stability and thereby skipping the failing lifecycle window.
  const duringFold = await trigger.evaluate(element => {
    const clip = element.closest('.settings-dependent-branch-clip')!;
    const folding = !clip.classList.contains('settings-dependent-branch-settled');
    (element as HTMLButtonElement).click();
    return folding;
  });
  expect(duringFold).toBe(true);
  await expect(page.locator('.settings-dependent-branch-clip')).toHaveClass(/settings-dependent-branch-settled/);
  const menu = page.getByRole('listbox', { name: 'Timeout' });
  await expect.poll(async () => (await menu.boundingBox())?.height ?? 0).toBeGreaterThan(120);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveText('300 seconds');
  await expect(menu).toHaveCount(0);
});
