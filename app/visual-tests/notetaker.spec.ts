import { expect, test } from '@playwright/test';

// Notetaker layout and hover geometry tests are theme-independent.
const appearance = 'light';

test('Notetaker state geometry across desktop and compact widths', async ({ page }) => {
  for (const state of ['meetings-many', 'meetings-empty', 'meetings-recording', 'meetings-stopping', 'meetings-finishing', 'meetings-permission-denied']) {
    await page.setViewportSize({ width: 1100, height: 780 });
    await page.goto(`/visual-fixtures.html?state=${state}&appearance=${appearance}`);
    for (const [width, height] of [[1100, 780], [840, 620]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('#meetings-view-title')).toHaveCount(1);
      const overflow = await page.locator('.meetings-panel').evaluate((panel) => [...panel.querySelectorAll('.meetings-list,.meeting-workspace'), panel].some((element) => element.scrollWidth > element.clientWidth + 1));
      expect(overflow, `${state} ${width}`).toBe(false);
      // Idle capture says nothing; the bar only carries live capture, a denial or an access check.
      const statusbar = page.locator('.meetings-statusbar');
      if (await statusbar.count()) {
        const live = await page.locator('.meetings-phase').count() > 0;
        if (live && state !== 'meetings-permission-denied') await expect(page.locator('.almanac-dock .meetings-statusbar')).toBeVisible();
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
        await expect(page.locator('.almanac-dock')).toContainText(label);
        await expect(page.locator('.meetings-elapsed')).toHaveCount(1);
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
  const split = page.locator('.meetings-detail-column');
  const before = (await split.boundingBox())!;
  await copy.click();
  const notice = page.locator('.meetings-notice');
  await expect(notice).toHaveText(/copied/);

  for (const [scrollport, row] of [['.meeting-workspace', '.meeting-transcript-row']]) {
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
  await page.getByRole('button', { name: 'All meetings' }).click();
  await page.getByRole('button', { name: 'Search meetings' }).click();
  await page.getByRole('searchbox').fill('sync');
  await page.getByRole('searchbox').press('Enter');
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

test('Almanac keeps daily columns aligned, even for untitled meetings', async ({ page }) => {
  await page.goto(`/visual-fixtures.html?state=meetings-almanac&appearance=${appearance}`);
  for (const [width, height] of [[1100, 780], [840, 620]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.almanac-date')).toHaveCount(7);
    await expect(page.locator('.almanac-date[aria-pressed=true]')).toHaveCount(1);
    await expect(page.locator('.meetings-row')).toHaveCount(14);
    const geometry = await page.locator('.almanac-row').evaluateAll(rows => rows.map(row =>
      ['.meetings-row-time', '.meetings-row-title', '.meetings-row-duration', '.almanac-more'].map(selector => {
        const box = row.querySelector(selector)!.getBoundingClientRect();
        return [box.left, box.right];
      })));
    for (const row of geometry) {
      expect(row).toEqual(geometry[0]);
      expect(row[0][1]).toBeLessThanOrEqual(row[1][0]);
      expect(row[1][1]).toBeLessThanOrEqual(row[2][0]);
      expect(row[2][1]).toBeLessThanOrEqual(row[3][0]);
    }
    const first = page.locator('.meetings-row').first();
    await expect(first.locator('[data-lead]')).toBeVisible();
    await expect(first.locator('.meetings-row-preview')).toHaveCount(0);
    const dock = await page.locator('.almanac-dock').boundingBox();
    const list = await page.locator('.meetings-list').boundingBox();
    expect(list!.y + list!.height).toBeLessThanOrEqual(dock!.y);
    expect(dock!.y + dock!.height).toBeLessThan(height);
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
        expect(row.border).toBe('0px');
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

test('Almanac copies the chosen row without changing dates or opening the reader', async ({ page }) => {
  await page.addInitScript(() => {
    let writes = 0;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async write(items: ClipboardItem[]) {
        const value = await (await items[0].getType('text/plain')).text();
        document.body.dataset.correctMeeting = String(value.startsWith('Launch checklist sync\n\n') && value.split('\n').length > 12);
        document.body.dataset.copyCount = String(++writes);
      },
    } });
  });
  await page.goto('/visual-fixtures.html?state=meetings-almanac');
  const trigger = page.locator('.almanac-more').nth(1);
  await trigger.focus();
  await page.keyboard.press('Space');
  const first = page.getByRole('menuitem').first();
  await expect(first).toHaveText('Copy transcript');
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-correct-meeting', 'true');
  await expect(page.locator('body')).toHaveAttribute('data-copy-count', '1');
  await expect(page.locator('.meetings-notice')).toHaveText('Meeting transcript copied.');
  await expect(page.locator('.meeting-workspace')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.locator('.meetings-row').nth(1).click();
  await expect(page.locator('.meeting-detail-title')).toContainText('Launch checklist sync');
  await page.getByRole('button', { name: 'All meetings' }).click();
  await expect(page.locator('.meetings-row').nth(1)).toBeFocused();
  await page.locator('.almanac-date').first().click();
  await expect(page.getByText('No meetings on this day.')).toBeVisible();
  await page.locator('.almanac-date').nth(4).click();
  await expect(page.locator('.meetings-row')).toHaveCount(14);
});

test('closing meeting search returns focus to the originating control', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=meetings-almanac');
  const search = page.getByRole('searchbox', { name: 'Search meetings' });
  const dock = page.getByRole('button', { name: 'Find meeting' });
  const header = page.getByRole('button', { name: 'Search meetings' });
  await dock.click();
  await expect(search).toBeFocused();
  await search.fill('sample');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(dock).toBeFocused();
  await header.click();
  await expect(search).toBeFocused();
  await page.getByRole('button', { name: 'Close search' }).click();
  await expect(header).toBeFocused();
});
