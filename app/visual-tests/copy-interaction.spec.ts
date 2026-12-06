import { expect, test } from '@playwright/test';

const paneTitles: Record<string, string> = {
  general: 'General', recording: 'Recording', delivery: 'Delivery', meetings: 'Meetings',
  text: 'Text & vocabulary', ai: 'AI & models', 'ai-transcription': 'Speech-to-text',
  appearance: 'Appearance', performance: 'Performance Lab',
  diagnostics: 'Diagnostics', shortcuts: 'Keyboard shortcuts',
  'editor-aliases': 'Aliases', 'editor-scan': 'Project scan', 'editor-vocabulary': 'Vocabulary',
};

// Copy text and disclosure expansion are theme-independent; navigate every
// settings pane and editor inside one page load instead of 14 cold loads.
test('copy audit covers every settings pane and editor', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
  // Start on ?page=appearance so visual-fixtures mounts AppearanceProvider,
  // enabling in-page navigation across all 11 panes and 3 editors in 1 load.
  await page.goto('/visual-fixtures.html?state=settings-copy&appearance=light&page=appearance');
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();

  const auditCurrent = async (pane: string, editor: boolean) => {
    const heading = page.locator(editor ? '.settings-editor-sheet > div:first-child h2' : '.settings-workspace .settings-page-title');
    await expect(heading).toBeVisible();
    await expect(heading).toHaveText(paneTitles[pane]);
    const content = page.locator(editor ? '.settings-editor-sheet' : '[data-testid=settings-content]');
    const triples = await content.innerText();
    expect(triples, pane).not.toContain('...');
    expect(triples, pane).not.toContain('Text & Vocabulary');
    expect(triples, pane).not.toContain('AI & Models');
    const advanced = content.locator('.settings-advanced-toggle');
    for (const button of await advanced.all()) {
      if (await button.isVisible() && await button.getAttribute('aria-expanded') === 'false') {
        await button.click();
        await expect(button).toHaveAttribute('aria-expanded', 'true');
      }
    }
    const summaries = content.locator('summary');
    for (const summary of await summaries.all()) {
      if (await summary.isVisible() && !(await summary.locator('..').getAttribute('open') !== null)) {
        await summary.click();
        await expect(summary.locator('..')).toHaveAttribute('open', '');
      }
    }
  };

  const sidebar = page.locator('.settings-sidebar');
  await auditCurrent('appearance', false);
  await sidebar.getByRole('button', { name: 'General', exact: true }).click();
  await auditCurrent('general', false);
  await page.getByRole('button', { name: /^Keyboard shortcuts/ }).click();
  await auditCurrent('shortcuts', false);

  for (const [pane, label] of [
    ['recording', 'Recording'],
    ['delivery', 'Delivery'],
    ['meetings', 'Meetings'],
    ['ai', 'AI & models'],
  ] as const) {
    await sidebar.getByRole('button', { name: label, exact: true }).click();
    await auditCurrent(pane, false);
  }
  await page.getByRole('button', { name: /^Speech-to-text/ }).click();
  await auditCurrent('ai-transcription', false);

  for (const [pane, label] of [
    ['performance', 'Performance Lab'],
    ['diagnostics', 'Diagnostics'],
    ['text', 'Text & vocabulary'],
  ] as const) {
    await sidebar.getByRole('button', { name: label, exact: true }).click();
    await auditCurrent(pane, false);
  }

  for (const [pane, buttonName] of [
    ['editor-aliases', /^Aliases/],
    ['editor-vocabulary', /^Vocabulary/],
  ] as const) {
    await page.getByTestId('settings-content').getByRole('button', { name: buttonName }).first().click();
    await auditCurrent(pane, true);
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-editor-sheet')).toHaveCount(0);
  }
  const devTerms = page.getByRole('switch', { name: 'Developer terms', exact: true });
  if (!(await devTerms.isChecked())) await devTerms.check();
  await page.getByRole('button', { name: 'Manage project scan', exact: true }).click();
  await auditCurrent('editor-scan', true);
  await page.keyboard.press('Escape');
});

// Combines armed alias deletion geometry and modified-Return guards (formerly
// duplicated across light/dark here and 4× in settings-editors-matrix.spec.ts).
test('armed alias delete keeps action column geometry, blocks Return variants, and respects Space', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=settings-copy&page=text&editor=aliases&appearance=light');
  const remove = page.getByRole('button', { name: 'Delete Murmur…', exact: true });
  await remove.focus();
  await page.keyboard.press('Space');
  const confirm = page.getByRole('button', { name: 'Confirm delete Murmur…', exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toBeFocused();
  const actionColumn = await page.locator('[aria-label="Saved spellings"] > div').first().evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').at(-1));
  expect(actionColumn).toBe('120px');
  const toggleBounds = await page.getByRole('switch').first().boundingBox();
  const deleteBounds = await confirm.boundingBox();
  expect(toggleBounds!.x + toggleBounds!.width).toBeLessThanOrEqual(deleteBounds!.x);
  for (const key of ['Enter', 'Shift+Enter', 'Meta+Enter', 'Control+Enter', 'Alt+Enter']) {
    await page.keyboard.press(key);
    await expect(confirm).toBeVisible();
    await expect(confirm).toBeFocused();
  }
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Delete Murmur…', exact: true })).toHaveCount(0);
});
