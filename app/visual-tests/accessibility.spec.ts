import axe from 'axe-core';
import { expect, test } from '@playwright/test';

function allowed(pane: string, rule: string, html: string) {
  // The overlay webviews are transient status widgets, with no page title.
  if (pane === 'overlays' && rule === 'page-has-heading-one') return true;
  // Base UI portals the active menu outside the main landmark to avoid clipping.
  return pane === 'notetaker' && rule === 'region'
    && html.includes('role="menu"') && html.includes('class="ui-menu-popup meeting-action-menu"');
}

// Each state dispatched by visual-fixtures.tsx, plus query variants that expose
// different controls. Keep the matrix grouped so CI can audit panes in parallel.
const fixtures = {
  home: [
    'idle', 'home-empty', 'home-mic-denied', 'home-sidebar-collapsed', 'home-update-check',
    'recording', 'processing', 'update-recovering', 'discovery-hint',
  ],
  history: ['home-history-changes', 'home-history-profile'],
  notetaker: [
    'meetings-empty', 'meetings-many', 'meetings-recording', 'meetings-stopping', 'meetings-finishing',
    'meetings-permission-denied', 'meetings-review', 'meetings-review&speaker-labels=long',
    'meetings-review-audio', 'meetings-export-menu', 'meetings-more-menu',
  ],
  insights: [
    'insights', 'insights-empty', 'insights-speed', 'insights-gap', 'insights-no-speed',
    'insights-more', 'insights-goal', 'insights-goal-met', 'insights-bests',
    'insights-hours', 'insights-hours-empty', 'insights-pace', 'insights-pace-empty',
  ],
  settings: [
    'settings', 'settings-general', 'settings-appearance', 'settings-shortcuts', 'settings-geometry',
    'settings-smart-auto', 'settings-smart-auto-empty', 'settings-smart-auto-no-probes',
    'settings-folding&page=recording', 'settings-folding&page=ai-transcription&runtime=failed',
    'settings-folding&page=delivery', 'settings-folding&page=advanced&profile=1',
    'settings-copy&page=recording', 'settings-copy&page=delivery', 'settings-copy&page=text&editor=aliases&suggestions=1',
    'settings-copy&page=text&editor=vocabulary', 'select-fold-review',
  ],
  dialogs: [
    'palette', 'palette-transcripts', 'about', 'update-flow', 'update-dialog-cumulative',
    'update-dialog-short', 'update-dialog-long', 'update-downloading', 'update-ready',
  ],
  onboarding: [
    'first-run-model', 'first-run-model&download=failed', 'first-run-onboarding',
    'copy-onboarding', 'copy-onboarding&permission=granted', 'copy-onboarding&permission=granted&installed=true',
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

for (const appearance of ['light', 'dark']) {
  for (const [pane, states] of Object.entries(fixtures)) {
    test(`axe: ${pane} in ${appearance}`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ colorScheme: appearance === 'dark' ? 'dark' : 'light', reducedMotion: 'reduce' });
      const report = [];
      for (const state of states) {
        await page.goto(`/visual-fixtures.html?state=${state}&appearance=${appearance}`);
        await expect(page.locator('#root > *').first()).toBeVisible();
        if (state.startsWith('meetings-review')) await expect(page.locator('.meeting-workspace')).toBeVisible();
        if (state === 'meetings-export-menu' || state === 'meetings-more-menu') await expect(page.getByRole('menu')).toBeVisible();
        if (state.includes('&editor=')) await expect(page.getByRole('dialog')).toBeVisible();
        await page.evaluate(async () => {
          await document.fonts.ready;
          // Don't measure colors mid-fade. Infinite status/spinner animations
          // never finish and aren't relevant to the settled text colors.
          await Promise.allSettled(document.getAnimations()
            .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
            .map(animation => animation.finished));
        });
        await page.addScriptTag({ content: axe.source });
        const results = await page.evaluate(() => (window as Window & { axe: typeof axe }).axe.run());
        report.push({ state, pane, appearance, ...results });
        const failures = results.violations.flatMap(({ id, nodes }) =>
          nodes.filter(node => !allowed(pane, id, node.html))
            .map(({ target, failureSummary }) => ({ rule: id, target, failureSummary })));
        expect.soft(failures, `${state} / ${appearance}`).toEqual([]);
      }
      await testInfo.attach('axe-results', { body: JSON.stringify(report), contentType: 'application/json' });
    });
  }
}

// The Trash flow renders the real App, so it is audited by driving it rather
// than through the static fixture matrix above.
for (const appearance of ['light', 'dark']) {
  test(`axe: Trash undo notice and Trash dialog in ${appearance}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: appearance === 'dark' ? 'dark' : 'light', reducedMotion: 'reduce' });
    await page.goto(`/visual-fixtures.html?state=trash-flow&appearance=${appearance}`);
    const row = page.getByTestId('transcript-card').first();
    await expect(row).toBeVisible();
    await row.hover();
    await row.getByRole('button', { name: 'More transcript actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const notice = page.getByTestId('trash-undo-notice');
    await expect(notice).toBeVisible();
    const audit = async (label: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.allSettled(document.getAnimations()
          .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map(animation => animation.finished));
      });
      await page.addScriptTag({ content: axe.source });
      const results = await page.evaluate(() => (window as Window & { axe: typeof axe }).axe.run());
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
