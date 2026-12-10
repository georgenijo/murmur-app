import { expect, test } from '@playwright/test';

// Opt-in "Find transcripts in the command palette". Geometry only: transcript
// rows sit under their own heading inside the dialog, a long snippet truncates
// on one line instead of pushing the date label out, and the footer verb
// follows the selected row.
const appearance = 'light' as const;
for (const size of [{ width: 840, height: 620 }]) {
    test(`palette transcript rows stay inside the dialog (${appearance} ${size.width}x${size.height})`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
      await page.goto(`/visual-fixtures.html?state=palette-transcripts&appearance=${appearance}`);

      const dialog = page.getByRole('dialog', { name: 'Command palette' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('combobox')).toHaveValue('transcript');
      await expect(dialog.getByRole('combobox')).toHaveAttribute('placeholder', 'Search commands and transcripts');
      await expect(dialog.locator('.palette-section', { hasText: 'Transcripts' })).toHaveCount(1);

      const rows = dialog.locator('[id^="command-transcript-"]');
      await expect(rows).toHaveCount(5);
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox).toBeTruthy();
      for (const row of await rows.all()) {
        const box = await row.boundingBox();
        const title = await row.locator('.palette-title').boundingBox();
        const meta = await row.locator('.palette-meta').boundingBox();
        expect(box && title && meta).toBeTruthy();
        expect(box!.x).toBeGreaterThanOrEqual(dialogBox!.x - 0.5);
        expect(box!.x + box!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 0.5);
        // Title and date label share one line without overlapping.
        expect(title!.x + title!.width).toBeLessThanOrEqual(meta!.x + 0.5);
        expect(meta!.x + meta!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
        expect(box!.height).toBeLessThanOrEqual(44);
        await expect(row.locator('.palette-meta')).toContainText('·');
      }
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

      const footer = dialog.locator('.palette-footer');
      await expect(footer).toContainText('Run');
      const input = dialog.getByRole('combobox');
      const firstTranscript = await rows.first().getAttribute('id');
      // Step down past any matching commands to the first transcript row.
      for (let step = 0; step < 10; step++) {
        if ((await input.getAttribute('aria-activedescendant')) === firstTranscript) break;
        await input.press('ArrowDown');
      }
      await expect(input).toHaveAttribute('aria-activedescendant', firstTranscript!);
      await expect(footer).toContainText('Copy');
    });
}

// Reduced motion collapses declared transitions to ~0 ms. It must not give the
// palette's undeclared rows an `all` transition: axe once caught a row whose
// highlight had switched while its text still held the old color.
test('reduced motion: moving the palette selection starts no transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=palette-transcripts&appearance=light');
  const combobox = page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox');
  await expect(combobox).toHaveValue('transcript');
  await combobox.press('ArrowDown');
  const running = await page.evaluate(() => document.getAnimations()
    .filter(animation => (animation as CSSTransition).transitionProperty !== undefined)
    .map(animation => ((animation.effect as KeyframeEffect).target as Element).closest('.palette-row')?.id)
    .filter(Boolean));
  expect(running).toEqual([]);
});
