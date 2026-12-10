import { expect, test } from '@playwright/test';

// Notetaker layout and hover geometry tests are theme-independent.
const appearance = 'light';

test('Notetaker state geometry across desktop and compact widths', async ({ page }) => {
  for (const state of ['meetings-many', 'meetings-empty', 'meetings-recording', 'meetings-stopping', 'meetings-finishing', 'meetings-permission-denied']) {
    await page.setViewportSize({ width: 1100, height: 780 });
    await page.goto(`/visual-fixtures.html?state=${state}&appearance=${appearance}`);
    for (const [width, height] of [[1100, 780], [840, 620]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole('heading', { name: 'Notetaker', exact: true })).toBeVisible();
      const overflow = await page.locator('.meetings-panel').evaluate((panel) => [...panel.querySelectorAll('.meetings-list,.meeting-workspace'), panel].some((element) => element.scrollWidth > element.clientWidth + 1));
      expect(overflow, `${state} ${width}`).toBe(false);
      // Idle capture says nothing; the bar only carries live capture, a denial or an access check.
      const statusbar = page.locator('.meetings-statusbar');
      if (await statusbar.count()) {
        const live = await page.locator('.meetings-phase').count() > 0;
        await expect(statusbar).toHaveCSS('height', live && width === 840 ? '56px' : '40px');
        const status = (await statusbar.boundingBox())!;
        for (const part of await statusbar.locator('.meetings-phase, .meetings-statusbar-detail').all()) {
          const box = (await part.boundingBox())!;
          expect(box.y).toBeGreaterThanOrEqual(status.y);
          expect(box.y + box.height).toBeLessThanOrEqual(status.y + status.height);
        }
      }
      await expect(page.getByText('Meeting capture is idle')).toHaveCount(0);
      if (state === 'meetings-empty') {
        await expect(page.getByRole('button', { name: 'Start meeting', exact: true })).toHaveCount(1);
        await expect(page.getByRole('heading', { name: 'Record your first meeting' })).toBeVisible();
        await expect(page.locator('.meetings-split')).toHaveCount(0);
      } else {
        const actions = await page.locator('.meeting-header-actions').boundingBox();
        const transcript = await page.locator('.meeting-transcript').boundingBox();
        expect(actions!.x + actions!.width).toBeCloseTo(transcript!.x + transcript!.width, 1);
      }
      if (state === 'meetings-recording') {
        await expect(page.getByRole('button', { name: 'Stop meeting', exact: true })).toBeVisible();
        await expect(page.locator('.meeting-more')).toHaveCount(0);
        await expect(page.locator('.meeting-transcript-row')).toHaveCount(3);
      }
      if (state === 'meetings-stopping' || state === 'meetings-finishing') {
        const label = state === 'meetings-stopping' ? 'Stopping…' : 'Finishing…';
        await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
        await expect(page.locator('.meetings-row[data-live="true"] .meetings-row-preview')).toContainText(label);
        await expect(page.locator('.meeting-detail-meta')).toContainText(label);
        await expect(page.locator('.meeting-listening')).toContainText(state === 'meetings-stopping' ? 'Stopping capture…' : 'Finishing pending transcript chunks…');
        await expect(page.locator('.meetings-row-preview, .meeting-detail-meta, .meeting-listening').filter({ hasText: /Recording|Listening/ })).toHaveCount(0);
      }
      if (state === 'meetings-permission-denied') {
        await expect(page.getByRole('button', { name: 'Open System Settings…' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Start meeting', exact: true })).toBeEnabled();
        await expect(page.locator('.meetings-statusbar-detail')).toHaveCount(0);
      }
    }
  }
});

test('Notetaker notice leaves the last saved meeting and transcript row visible', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 840, height: 520 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  });
  await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
  const copy = page.getByRole('button', { name: 'Copy transcript', exact: true });
  await expect(copy).toBeVisible();
  const split = page.locator('.meetings-split');
  const before = (await split.boundingBox())!;
  await copy.click();
  const notice = page.locator('.meetings-notice');
  await expect(notice).toHaveText(/copied/);

  for (const [scrollport, row] of [['.meetings-list', '.meetings-row'], ['.meeting-workspace', '.meeting-transcript-row']]) {
    const bounds = await page.locator(scrollport).evaluate((element) => {
      const overflow = element.scrollHeight - element.clientHeight;
      element.scrollTop = element.scrollHeight;
      return { overflow, bottom: element.getBoundingClientRect().bottom };
    });
    expect(bounds.overflow).toBeGreaterThan(0);
    const last = (await page.locator(row).last().boundingBox())!;
    const toast = (await notice.boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(bounds.bottom);
    expect(last.y + last.height).toBeLessThanOrEqual(toast.y);
  }

  // The notice doesn't shift the top of either pane and gives the space back when it clears.
  expect((await split.boundingBox())!.y).toBe(before.y);
  await page.clock.runFor(5000);
  await expect(notice).toBeHidden();
  expect(await split.boundingBox()).toEqual(before);
});

test(`Notetaker transcript hints never start with a separator ${appearance}`, async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
  await page.locator('.meetings-row').nth(1).click();
  const hint = page.locator('.meeting-transcript-hint');
  await expect(hint).toContainText("Audio wasn't kept");
  // A real echo toggle exists only with echo data; give the stylesheet a stand-in to inspect.
  await page.evaluate(() => {
    const header = document.querySelector('.meeting-transcript-header')!;
    const toggle = Object.assign(document.createElement('button'), { className: 'meeting-echo-toggle', textContent: 'Show 3 speaker echoes' });
    header.append(toggle);
  });
  for (const width of [1100, 840, 620]) {
    await page.setViewportSize({ width, height: 780 });
    const lines = await page.evaluate(() => {
      const header = document.querySelector('.meeting-transcript-header')!;
      const elements = [...header.querySelectorAll<HTMLElement>('.meeting-transcript-count, .meeting-transcript-hint, .meeting-echo-toggle')];
      const result = elements.map((element) => ({
        className: element.className,
        text: element.textContent!.trim(),
        before: getComputedStyle(element, '::before').content,
        left: element.getBoundingClientRect().left,
      }));
      return { result, headerLeft: header.getBoundingClientRect().left };
    });
    for (const item of lines.result) {
      expect(item.text.startsWith('·')).toBe(false);
      expect(['none', 'normal']).toContain(item.before);
    }
    // The hint sentence owns a row, so it starts at the header's left edge however the header wraps.
    const hintLine = lines.result.find((item) => item.className.includes('meeting-transcript-hint'))!;
    expect(hintLine.left).toBeCloseTo(lines.headerLeft, 0);
  }
});

test('Notetaker play affordance and keyboard menus', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
  const play = page.locator('.meeting-transcript-time[data-playable]').first();
  const glyph = play.locator('.meeting-segment-play');
  const resting = await play.boundingBox();
  await expect(glyph).toBeHidden();
  await play.hover();
  await expect(glyph).toBeVisible();
  expect((await play.boundingBox())!.x).toBe(resting!.x);
  await page.mouse.move(0, 0);
  await play.focus();
  await expect(glyph).toBeVisible();
  expect((await play.boundingBox())!.x).toBe(resting!.x);
  await page.locator('.meeting-more').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Copy as', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'JSON', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.meeting-more')).toBeFocused();
  await page.locator('.meeting-more').click();
  await page.getByRole('menuitem', { name: 'Edit speakers…', exact: true }).click();
  await expect(page.getByLabel('Me speaker label')).toBeFocused();
  const panel = await page.locator('.meeting-speakers-panel').boundingBox();
  const detail = await page.locator('.meetings-detail-column').boundingBox();
  expect(panel!.x).toBeGreaterThanOrEqual(detail!.x);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(detail!.x + detail!.width);
});

test('Notetaker shares the app rhythm: title line, row columns, quiet status', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 720 });
  await page.goto(`/visual-fixtures.html?state=insights&appearance=${appearance}`);
  const insightsTitle = (await page.getByRole('heading', { level: 1, name: 'Insights' }).boundingBox())!;
  await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
  const title = (await page.getByRole('heading', { level: 1, name: 'Notetaker' }).boundingBox())!;
  // Page titles start on the same line on every main-window page.
  expect(Math.abs(title.y - insightsTitle.y)).toBeLessThanOrEqual(0.5);
  expect(title.height).toBeCloseTo(insightsTitle.height, 0);

  // Untitled meetings keep their time in the same right-hand column as named ones.
  const titled = page.locator('.meetings-row').filter({ has: page.locator('.meetings-row-title[data-untitled="false"]') }).first();
  const untitled = page.locator('.meetings-row').filter({ has: page.locator('.meetings-row-title[data-untitled="true"]') }).first();
  await expect(untitled.locator('.meetings-row-title-text')).toHaveText('Meeting');
  const titledTime = (await titled.locator('.meetings-row-time').boundingBox())!;
  const untitledTime = (await untitled.locator('.meetings-row-time').boundingBox())!;
  expect(Math.abs(titledTime.x + titledTime.width - (untitledTime.x + untitledTime.width))).toBeLessThanOrEqual(0.5);
  // Time and length use the same caption size as the preview line beside them.
  for (const selector of ['.meetings-row-time', '.meetings-row-duration', '.meetings-row-preview']) {
    await expect(untitled.locator(selector)).toHaveCSS('font-size', '12px');
  }

  // A state word is quiet coloured text, not a tinted capsule.
  await page.evaluate(() => {
    const status = Object.assign(document.createElement('span'), { className: 'meetings-row-status', textContent: 'Interrupted' });
    status.dataset.status = 'interrupted';
    document.querySelector('.meetings-row-title')!.append(status);
  });
  const status = page.locator('.meetings-row-status').first();
  await expect(status).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(status).toHaveCSS('font-size', '12px');
});
