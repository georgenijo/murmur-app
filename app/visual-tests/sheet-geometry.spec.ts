import { expect, test, type Locator } from '@playwright/test';

// About, Update and What's New share one sheet shell: same radius, inset,
// title type and trailing default button. Release-note items align with
// their group title, not with the group glyph.
const sheets = [
  { state: 'about', name: 'About Murmur', primary: 'OK' },
  { state: 'update-dialog-long', name: 'Update available', primary: 'Download update', secondary: 'Later' },
  { state: 'update-ready', name: 'Ready to restart', primary: 'Restart now', secondary: 'Later' },
  { state: 'whats-new', name: 'What’s new in Murmur', primary: 'Continue' },
] as const;

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  expect(result).not.toBeNull();
  return result!;
}

test.use({ reducedMotion: 'reduce' });

test('sheets share radius, inset, title type and trailing default button', async ({ page }) => {
  const shells: string[] = [];
  for (const appearance of ['light', 'dark'] as const) {
    for (const sheet of sheets) {
      await page.goto(`/visual-fixtures.html?state=${sheet.state}&appearance=${appearance}`);
      const dialog = page.getByRole('dialog', { name: sheet.name, exact: true });
      await expect(dialog).toBeVisible();
      const title = dialog.locator('.sheet-title');
      shells.push(await dialog.evaluate((element) => {
        const style = getComputedStyle(element);
        const type = getComputedStyle(element.querySelector('.sheet-title')!);
        return [style.borderTopLeftRadius, style.paddingTop, style.paddingRight, type.fontSize, type.fontWeight].join(' ');
      }));
      await expect(title).toHaveCount(1);

      const dialogBox = await box(dialog);
      const primary = dialog.getByRole('button', { name: sheet.primary, exact: true });
      const primaryBox = await box(primary);
      expect(Math.round(primaryBox.height)).toBeGreaterThanOrEqual(28);
      expect(primaryBox.y + primaryBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height - 19);
      if ('secondary' in sheet) {
        const secondaryBox = await box(dialog.getByRole('button', { name: sheet.secondary, exact: true }));
        // Cancel-like action leading, default trailing, on one baseline.
        expect(secondaryBox.x + secondaryBox.width).toBeLessThanOrEqual(primaryBox.x);
        expect(Math.abs(secondaryBox.y - primaryBox.y)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(dialogBox.x + dialogBox.width - 20 - (primaryBox.x + primaryBox.width))).toBeLessThanOrEqual(1);
      }
      // Only Later/Escape dismiss; no duplicate close glyph.
      await expect(dialog.getByRole('button')).toHaveCount('secondary' in sheet ? 2 : 1);
    }
  }
  expect(new Set(shells).size, shells.join('\n')).toBe(1);
});

test('release notes align items under their group title and keep glyphs neutral', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=whats-new&appearance=light');
  const dialog = page.getByRole('dialog', { name: 'What’s new in Murmur', exact: true });
  const sections = dialog.locator('.release-section');
  await expect(sections).toHaveCount(3);
  await expect(dialog.getByRole('heading', { name: 'Bug Fixes', exact: true })).toBeVisible();
  for (let index = 0; index < 3; index += 1) {
    const section = sections.nth(index);
    const geometry = await section.evaluate((heading) => {
      const glyph = heading.querySelector('.release-glyph')!;
      const range = document.createRange();
      range.selectNodeContents(heading.lastChild!);
      const text = range.getBoundingClientRect();
      const item = heading.nextElementSibling!.querySelector('li')!;
      const itemRange = document.createRange();
      itemRange.selectNodeContents(item);
      return {
        glyphRight: glyph.getBoundingClientRect().right,
        textLeft: text.left,
        itemLeft: itemRange.getBoundingClientRect().left,
        glyphColor: getComputedStyle(glyph).color,
        headingColor: getComputedStyle(heading).color,
        itemColor: getComputedStyle(item).color,
      };
    });
    expect(Math.abs(geometry.textLeft - geometry.itemLeft)).toBeLessThanOrEqual(1);
    expect(geometry.glyphRight).toBeLessThanOrEqual(geometry.textLeft);
    expect(geometry.glyphColor).toBe(geometry.itemColor);
    expect(geometry.glyphColor).not.toBe(geometry.headingColor);
  }
});

test('notes without a group title start flush with the body, not under a missing glyph', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=whats-new-short&appearance=light');
  const dialog = page.getByRole('dialog', { name: 'What’s new in Murmur', exact: true });
  await expect(dialog.locator('.release-section')).toHaveCount(0);
  const [body, item] = await Promise.all([box(dialog.locator('.sheet-body')), box(dialog.locator('li').first())]);
  expect(Math.abs(item.x - body.x)).toBeLessThanOrEqual(1);
});

test('long What’s New keeps title and Continue in view while only the notes scroll', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 400 });
  await page.goto('/visual-fixtures.html?state=whats-new&appearance=dark');
  const dialog = page.getByRole('dialog', { name: 'What’s new in Murmur', exact: true });
  await expect(dialog.getByRole('heading', { level: 2 })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Continue', exact: true })).toBeInViewport();
  const scrolls = await dialog.locator('.sheet-body').evaluate(element => element.scrollHeight > element.clientHeight);
  expect(scrolls).toBe(true);
});

for (const [width, height] of [[2560, 1440], [3840, 2160], [420, 340]]) {
  test(`generated What’s New notes fit and scroll at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/visual-fixtures.html?state=whats-new-generated&appearance=light');
    const dialog = page.getByRole('dialog', { name: 'What’s new in Murmur', exact: true });
    const bounds = await box(dialog);
    expect(bounds.height).toBeLessThanOrEqual(Math.min(600, height - 40));
    expect(bounds.width).toBeLessThanOrEqual(width);
    expect(Math.abs(bounds.x + bounds.width / 2 - width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.y + bounds.height / 2 - height / 2)).toBeLessThanOrEqual(1);

    const button = dialog.getByRole('button', { name: 'Continue', exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    const notes = dialog.locator('.sheet-body');
    await expect(notes.getByRole('heading')).toHaveText(['New Features', 'Fixes', 'Performance', 'Improvements']);
    await expect(notes).not.toContainText(/@example-user|Full Changelog|New Contributors/);
    const scrollTop = await notes.evaluate(element => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);
    await expect(dialog.getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 });
    await expect(button).toBeInViewport({ ratio: 1 });
  });
}

test('download progress is one bar with its number on the same row', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=update-downloading&appearance=light');
  const dialog = page.getByRole('dialog', { name: 'Downloading update', exact: true });
  const bar = await box(dialog.getByRole('progressbar', { name: 'Download progress' }));
  const value = await box(dialog.getByText('65%', { exact: true }));
  expect(value.x).toBeGreaterThan(bar.x + bar.width);
  expect(Math.abs((value.y + value.height / 2) - (bar.y + bar.height / 2))).toBeLessThanOrEqual(2);
  await expect(dialog.getByText('Downloading…')).toHaveCount(0);
});
