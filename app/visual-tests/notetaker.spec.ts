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
        await expect(page.getByRole('heading', { name: 'No meetings yet' })).toBeVisible();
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

test(`Notetaker says a meeting is transcript-only once, and transcript header items never start with a separator ${appearance}`, async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 780 });
  await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
  await page.locator('.meetings-row').nth(1).click();
  // The header meta carries "Transcript only"; no sentence under Transcript repeats it.
  await expect(page.locator('.meeting-detail-meta')).toContainText('Transcript only');
  await expect(page.locator('.meeting-transcript-hint')).toHaveCount(0);
  await expect(page.getByText("Audio wasn't kept")).toHaveCount(0);
  const header = page.locator('.meeting-transcript-header');
  const titleBox = (await header.getByRole('heading', { name: 'Transcript' }).boundingBox())!;
  const firstRow = (await page.locator('.meeting-transcript-row').first().boundingBox())!;
  // With nothing between them, the first line of speech sits directly under the Transcript header row.
  expect(firstRow.y - (titleBox.y + titleBox.height)).toBeLessThan(40);
  // A real echo toggle exists only with echo data; give the stylesheet a stand-in to inspect.
  await page.evaluate(() => {
    const element = document.querySelector('.meeting-transcript-header')!;
    const toggle = Object.assign(document.createElement('button'), { className: 'meeting-echo-toggle', textContent: 'Show 3 speaker echoes' });
    element.append(toggle);
  });
  for (const width of [1100, 840, 620]) {
    await page.setViewportSize({ width, height: 780 });
    const items = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.meeting-transcript-header .meeting-transcript-count, .meeting-transcript-header .meeting-echo-toggle')]
      .map((element) => ({ text: element.textContent!.trim(), before: getComputedStyle(element, '::before').content })));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.text.startsWith('·')).toBe(false);
      expect(['none', 'normal']).toContain(item.before);
    }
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
  const titledTime = (await titled.locator('.meetings-row-time').boundingBox())!;
  const untitledTime = (await untitled.locator('.meetings-row-time').boundingBox())!;
  expect(Math.abs(titledTime.x + titledTime.width - (untitledTime.x + untitledTime.width))).toBeLessThanOrEqual(0.5);
  for (const selector of ['.meetings-row-time', '.meetings-row-duration', '.meetings-row-preview']) {
    await expect(titled.locator(selector)).toHaveCSS('font-size', '12px');
  }

  // No column of identical "Meeting" titles: an untitled meeting leads with its opening line,
  // once, at reading weight, and its length sits under its time on the right.
  await expect(page.locator('.meetings-row-title-text').filter({ hasText: /^Meeting$/ })).toHaveCount(0);
  const lead = untitled.locator('.meetings-row-title-text');
  await expect(lead).toHaveText(/\S{4,}.*\S{4,}/);
  await expect(untitled.locator('.meetings-row-preview')).toHaveCount(0);
  await expect(untitled.locator('.meetings-row-title')).toHaveCSS('font-weight', '400');
  await expect(lead).toHaveCSS('font-size', '13px');
  const leadBox = (await lead.boundingBox())!;
  const lineHeight = parseFloat(await lead.evaluate((element) => getComputedStyle(element).lineHeight));
  expect(leadBox.height).toBeLessThanOrEqual(lineHeight * 2 + 0.5);
  const untitledDuration = (await untitled.locator('.meetings-row-duration').boundingBox())!;
  expect(Math.abs(untitledDuration.x + untitledDuration.width - (untitledTime.x + untitledTime.width))).toBeLessThanOrEqual(0.5);
  expect(untitledDuration.y).toBeGreaterThanOrEqual(untitledTime.y + untitledTime.height - 0.5);
  expect(leadBox.x + leadBox.width).toBeLessThanOrEqual(Math.min(untitledTime.x, untitledDuration.x));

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

test('Notetaker transcript reads in paragraphs: one label per speaker turn', async ({ page }) => {
  for (const width of [1100, 720]) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto(`/visual-fixtures.html?state=meetings-many&appearance=${appearance}`);
    const rows = page.locator('.meeting-transcript-row');
    await expect(rows).toHaveCount(12);
    // The fixture's speakers run me, them, them, me, me, them, me, me, them, them, me, them.
    expect(await rows.evaluateAll((elements) => elements.map((row) => row.hasAttribute('data-continues'))))
      .toEqual([false, false, true, false, true, false, false, true, false, true, false, false]);
    const geometry = await rows.evaluateAll((elements) => elements.map((row) => {
      const text = row.querySelector('p')!.getBoundingClientRect();
      const speaker = row.querySelector<HTMLElement>('.meeting-transcript-speaker')!;
      return { top: row.getBoundingClientRect().top, textTop: text.top, textBottom: text.bottom, textLeft: text.left,
        border: getComputedStyle(row).borderTopWidth, speakerText: speaker.textContent,
        speakerVisible: speaker.getBoundingClientRect().width > 0 && getComputedStyle(speaker).display !== 'none' };
    }));
    // Every line starts on one text edge, so a paragraph's lines stack cleanly.
    expect(new Set(geometry.map((row) => Math.round(row.textLeft))).size).toBe(1);
    geometry.forEach((row, index) => {
      if (index === 0) return;
      const continues = [2, 4, 7, 9].includes(index);
      if (continues) {
        // No divider and no label: the line sits right under the one before it.
        expect(row.border).toBe('0px');
        expect(row.speakerText).toBe('');
        expect(row.textTop - geometry[index - 1].textBottom).toBeLessThanOrEqual(4);
      } else {
        expect(row.border).toBe('1px');
        expect(row.speakerText).not.toBe('');
        expect(row.textTop - geometry[index - 1].textBottom).toBeGreaterThanOrEqual(12);
      }
    });
  }
});

test('Notetaker empty state says how to start in one calm block', async ({ page }) => {
  for (const [width, height] of [[1100, 780], [840, 620]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/visual-fixtures.html?state=meetings-empty&appearance=${appearance}`);
    const block = page.locator('.meetings-first-meeting > div');
    await expect(block.getByRole('heading', { name: 'No meetings yet' })).toBeVisible();
    await expect(page.locator('.meetings-statusbar')).toHaveCount(0);
    const parts = await block.evaluate((element) => [...element.children].map((child) => {
      const box = child.getBoundingClientRect();
      return { tag: child.tagName.toLowerCase(), top: box.top, bottom: box.bottom, centre: box.left + box.width / 2 };
    }));
    const panel = (await page.locator('.meetings-first-meeting').boundingBox())!;
    const blockBox = (await block.boundingBox())!;
    // Glyph, title, one line of help and the action stack in order on one centre line.
    for (let index = 1; index < parts.length; index += 1) expect(parts[index].top).toBeGreaterThanOrEqual(parts[index - 1].bottom - 0.5);
    for (const part of parts) expect(part.centre).toBeCloseTo(blockBox.x + blockBox.width / 2, 0);
    expect(blockBox.y).toBeGreaterThan(panel.y);
    expect(blockBox.y + blockBox.height).toBeLessThan(panel.y + panel.height);
    expect(blockBox.width).toBeLessThanOrEqual(360);
  }
});
