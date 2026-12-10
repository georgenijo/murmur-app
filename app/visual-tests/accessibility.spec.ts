import axe from 'axe-core';
import { expect, test, type Page } from '@playwright/test';

function allowed(pane: string, rule: string, html: string) {
  // The overlay webviews are transient status widgets, with no page title.
  if (pane === 'overlays' && rule === 'page-has-heading-one') return true;
  // Base UI portals the active menu outside the main landmark to avoid clipping.
  return pane === 'notetaker' && rule === 'region'
    && html.includes('role="menu"') && html.includes('class="ui-menu-popup meeting-action-menu"');
}

async function waitForSettledPaint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Don't measure colors mid-fade. Infinite status/spinner animations
    // never finish and aren't relevant to the settled text colors.
    await Promise.allSettled(document.getAnimations()
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished));
  });
}

// Each distinct state dispatched by visual-fixtures.tsx, grouped so CI can
// audit panes in parallel. Light runs the full WCAG/ARIA/contrast axe suite;
// dark runs `color-contrast` since DOM structure, ARIA roles, landmarks,
// headings, and labels are theme-independent.
const fixtures = {
  home: [
    'idle', 'home-empty', 'home-mic-denied', 'home-sidebar-collapsed', 'home-update-check',
    'recording', 'processing', 'update-recovering', 'discovery-hint',
  ],
  history: ['home-history-changes', 'home-history-profile'],
  notetaker: [
    'meetings-empty', 'meetings-many', 'meetings-recording', 'meetings-stopping',
    'meetings-permission-denied', 'meetings-review',
    'meetings-review-audio', 'meetings-export-menu', 'meetings-more-menu',
  ],
  insights: [
    'insights', 'insights-empty', 'insights-speed', 'insights-no-speed',
    'insights-more', 'insights-goal', 'insights-goal-met', 'insights-bests',
    'insights-hours', 'insights-pace',
  ],
  settings: [
    'settings-general', 'settings-appearance', 'settings-shortcuts', 'settings-geometry',
    'settings-smart-auto', 'settings-smart-auto-empty', 'settings-smart-auto-no-probes',
    'settings-folding&page=recording', 'settings-folding&page=ai-transcription&runtime=failed',
    'settings-folding&page=delivery', 'settings-folding&page=advanced&profile=1',
    'settings-folding&page=recording&lidKeys=1&lid=closed', 'settings-folding&page=delivery&lidKeys=1&lid=closed',
    'settings-copy&page=text&editor=aliases&suggestions=1',
    'settings-copy&page=text&editor=vocabulary', 'select-fold-review',
  ],
  dialogs: [
    'palette', 'palette-transcripts', 'about', 'update-flow', 'update-dialog-cumulative',
    'update-downloading', 'update-ready', 'whats-new',
  ],
  onboarding: [
    'first-run-model', 'first-run-model&download=failed', 'first-run-onboarding',
    'copy-onboarding', 'copy-onboarding&permission=granted',
    'copy-onboarding&permission=granted&downloading=true', 'copy-onboarding&permission=denied',
  ],
  overlays: [
    'dictation-preview', 'overlay-model-pill', 'overlay-meeting-suggestion', 'voice-island',
    'voice-island&placement=pill&variant=words', 'voice-island&placement=pill&variant=transcript',
    'voice-island&display=external&variant=recording', 'voice-island&variant=expanded',
    'voice-island&variant=expanded&placement=pill',
  ],
  primitives: ['typography', 'production-font-roots', 'copy-diagnostics', 'copy-diagnostics&panel=runs'],
};

// The notch island and its live-words card are always dark regardless of system
// appearance (see src/styles/overlay.css), so only floating-pill / Bezel overlays
// vary between light and dark.
const alwaysDarkOverlays = new Set([
  'dictation-preview',
  'voice-island',
  'voice-island&display=external&variant=recording',
  'voice-island&variant=expanded',
]);

for (const appearance of ['light', 'dark'] as const) {
  const contrastOnly = appearance === 'dark';
  for (const [pane, allStates] of Object.entries(fixtures)) {
    const states = contrastOnly && pane === 'overlays'
      ? allStates.filter(state => !alwaysDarkOverlays.has(state))
      : allStates;
    test(`axe: ${pane} in ${appearance}`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ colorScheme: appearance, reducedMotion: 'reduce' });
      // Inject axe-core once per test context instead of transferring and parsing
      // ~500 KB on every state navigation.
      await page.addInitScript({ content: axe.source });
      const report = [];
      let hadFailure = false;
      for (const state of states) {
        await page.goto(`/visual-fixtures.html?state=${state}&appearance=${appearance}`);
        await expect(page.locator('#root > *').first()).toBeVisible();
        if (state.startsWith('meetings-review')) await expect(page.locator('.meeting-workspace')).toBeVisible();
        if (state === 'meetings-export-menu' || state === 'meetings-more-menu') await expect(page.getByRole('menu')).toBeVisible();
        if (state.includes('&editor=')) await expect(page.getByRole('dialog')).toBeVisible();
        await waitForSettledPaint(page);
        const results = await page.evaluate((onlyContrast) => {
          const axeApi = (window as unknown as Window & { axe: typeof axe }).axe;
          return onlyContrast
            ? axeApi.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] }, resultTypes: ['violations'] })
            : axeApi.run(document, { resultTypes: ['violations'] });
        }, contrastOnly);
        const failures = results.violations.flatMap(({ id, nodes }) =>
          nodes.filter(node => !allowed(pane, id, node.html))
            .map(({ target, failureSummary }) => ({ rule: id, target, failureSummary })));
        if (failures.length > 0) {
          hadFailure = true;
          report.push({ state, pane, appearance, violations: results.violations });
        }
        expect.soft(failures, `${state} / ${appearance}`).toEqual([]);
      }
      if (hadFailure) {
        await testInfo.attach('axe-results', { body: JSON.stringify(report), contentType: 'application/json' });
      }
    });
  }
}

// The Trash flow renders the real App, so it is audited by driving it rather
// than through the static fixture matrix above.
for (const appearance of ['light', 'dark'] as const) {
  const contrastOnly = appearance === 'dark';
  test(`axe: Trash undo notice and Trash dialog in ${appearance}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: appearance, reducedMotion: 'reduce' });
    await page.addInitScript({ content: axe.source });
    await page.goto(`/visual-fixtures.html?state=trash-flow&appearance=${appearance}`);
    const row = page.getByTestId('transcript-card').first();
    await expect(row).toBeVisible();
    await row.hover();
    await row.getByRole('button', { name: 'More transcript actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const notice = page.getByTestId('trash-undo-notice');
    await expect(notice).toBeVisible();
    const audit = async (label: string) => {
      await waitForSettledPaint(page);
      const results = await page.evaluate((onlyContrast) => {
        const axeApi = (window as unknown as Window & { axe: typeof axe }).axe;
        return onlyContrast
          ? axeApi.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] }, resultTypes: ['violations'] })
          : axeApi.run(document, { resultTypes: ['violations'] });
      }, contrastOnly);
      const failures = results.violations.flatMap(({ id, nodes }) =>
        nodes.map(({ target, failureSummary }) => ({ rule: id, target, failureSummary })));
      expect.soft(failures, `${label} / ${appearance}`).toEqual([]);
    };
    await audit('undo notice');
    await page.getByRole('button', { name: 'More history actions' }).click();
    await page.getByRole('menuitem', { name: /^Trash \(\d+\)$/ }).click();
    await expect(page.getByRole('dialog', { name: 'Trash', exact: true })).toBeVisible();
    await audit('Trash dialog');
  });
}
