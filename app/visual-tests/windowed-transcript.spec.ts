import { expect, test, type Page } from '@playwright/test';

test.use({ browserName: 'webkit', viewport: { width: 1100, height: 780 }, timezoneId: 'UTC' });

const ROW = '.meeting-transcript-row';

async function open(page: Page, params: string) {
  await page.goto(`/visual-fixtures.html?state=meetings-review-long&appearance=light&${params}`);
  await expect(page.locator(ROW).first()).toBeVisible();
}

/** Scroll the transcript and let the frame that shows it finish. */
async function scrollTo(page: Page, top: number) {
  await page.evaluate(async (value) => {
    document.querySelector('.meeting-workspace')!.scrollTop = value;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, top);
}

const settled = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));

/** Rows on screen: id, position in the scroll area, and the boxes inside them. */
const visibleRows = (page: Page) => page.evaluate((selector) => {
  const area = document.querySelector('.meeting-workspace')!.getBoundingClientRect();
  const round = (value: number) => Math.round(value * 4) / 4;
  // With every line mounted, a narrow continuation's hidden play button does not
  // scroll with its line, so only its presence compares. `strayControls` checks where it is.
  const hidden = (child: Element) => child.matches('button') && getComputedStyle(child).position === 'absolute';
  return [...document.querySelectorAll<HTMLElement>(selector)].flatMap((row) => {
    const box = row.getBoundingClientRect();
    if (box.bottom <= area.top || box.top >= area.bottom) return [];
    return [{
      id: row.id,
      top: round(box.top - area.top),
      height: round(box.height),
      inner: [...row.children].map((child) => {
        if (hidden(child)) return [-1, -1, -1, -1];
        const inner = child.getBoundingClientRect();
        return [inner.left, inner.top - box.top, inner.width, inner.height].map(round);
      }),
    }];
  });
}, ROW);

/** Play buttons laid out anywhere but inside their own line. */
const strayControls = (page: Page) => page.evaluate((selector) => [...document.querySelectorAll(selector)].flatMap((row) => {
  const box = row.getBoundingClientRect();
  const control = row.querySelector('button')?.getBoundingClientRect();
  return control && (control.top < box.top - 1 || control.bottom > box.bottom + 1) ? [row.id] : [];
}), ROW);

/** Every mounted row's height, those next to a gap included. */
const mountedHeights = (page: Page) => page.evaluate((selector) => Object.fromEntries(
  [...document.querySelectorAll(selector)].map((row) => [row.id, Math.round(row.getBoundingClientRect().height * 4) / 4]),
), ROW);

const counts = (page: Page) => page.evaluate((selector) => ({
  rows: document.querySelectorAll(selector).length,
  nodes: document.querySelector('.meeting-transcript')!.querySelectorAll('*').length,
}), ROW);

/** Blank pixels inside the viewport: the area no mounted row covers. */
const blank = (page: Page) => page.evaluate(() => {
  const area = document.querySelector('.meeting-workspace')!.getBoundingClientRect();
  return [...document.querySelectorAll('.meeting-transcript-gap')].reduce((sum, gap) => {
    const box = gap.getBoundingClientRect();
    return sum + Math.max(0, Math.min(box.bottom, area.bottom) - Math.max(box.top, area.top));
  }, 0);
});

/** The row at the top edge of the scroll area: the one being read. */
const topRow = async (page: Page) => (await visibleRows(page))[0];
const placeOf = (page: Page, id: string) => page.evaluate((row) => {
  const element = document.getElementById(row);
  return element && element.getBoundingClientRect().top - document.querySelector('.meeting-workspace')!.getBoundingClientRect().top;
}, id);

test('the setting changes nothing when off, or for a meeting below the threshold', async ({ page }) => {
  const markup = async () => {
    // Play buttons are disabled until the meeting's audio has loaded.
    await expect(page.locator(`${ROW} button`).first()).toBeEnabled();
    return page.locator('.meeting-transcript').evaluate((element) => element.outerHTML);
  };
  await open(page, 'lines=1200&audio');
  expect(await counts(page)).toMatchObject({ rows: 1_200 });
  expect(await markup()).not.toMatch(/meeting-transcript-(window|gap)|data-continued|aria-posinset/);

  await open(page, 'lines=999&audio');
  const off = await markup();
  await open(page, 'lines=999&audio&windowed');
  expect(await markup()).toBe(off);
});

for (const [name, params, viewport] of [
  ['default size', 'audio', { width: 1100, height: 780 }],
  ['narrow layout with uneven and unbroken text', 'audio&long&echo', { width: 620, height: 700 }],
  // Page zoom lays out like a viewport this many CSS pixels wide.
  ['200% zoom', 'long', { width: 550, height: 390 }],
  ['50% zoom', 'long', { width: 2200, height: 1560 }],
] as const) {
  test(`windowed lines sit exactly where every line mounted puts them: ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, `lines=1200&${params}`);
    const height = await page.locator('.meeting-workspace').evaluate((element) => element.scrollHeight);
    // Bring one line to the top edge in both versions, then compare the viewport.
    const anchors = [1, 400, 803, 1_100];
    const bringTo = (id: number) => page.evaluate(async ([row, selector]) => {
      const area = document.querySelector('.meeting-workspace')!;
      const edge = area.getBoundingClientRect().top;
      const visible = () => [...document.querySelectorAll(selector)].find((element) => element.getBoundingClientRect().bottom > edge)!;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const target = document.getElementById(`meeting-segment-${row}`);
        const at = Number(visible().id.split('-').pop());
        const delta = target ? target.getBoundingClientRect().top - edge : (row - at) * 45;
        if (target && Math.abs(delta) < 1) return;
        area.scrollTop += Math.round(delta);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      throw new Error(`line ${row} never reached the top`);
    }, [id, ROW] as const);
    // Whole rows only: a row cut by the edge can fall either side of it by a fraction of a pixel.
    const shown = async () => (await visibleRows(page)).filter((row) => row.top >= -1 && row.top + row.height < viewport.height - 200);
    const heights = await mountedHeights(page);
    const full = [];
    for (const anchor of anchors) { await bringTo(anchor); full.push(await shown()); }

    await open(page, `lines=1200&${params}&windowed`);
    const estimated = await page.locator('.meeting-workspace').evaluate((element) => element.scrollHeight);
    expect(Math.abs(estimated - height) / height).toBeLessThan(0.02);
    for (const [index, anchor] of anchors.entries()) {
      await bringTo(anchor);
      // Speaker grouping must not depend on whether the neighbouring row is mounted.
      const mounted = await mountedHeights(page);
      expect(mounted).toEqual(Object.fromEntries(Object.keys(mounted).map((id) => [id, heights[id]])));
      expect(await strayControls(page)).toEqual([]);
      const rows = await shown();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((row) => row.id)).toEqual(full[index].map((row) => row.id));
      for (const [position, row] of rows.entries()) {
        const expected = full[index][position];
        expect(Math.abs(row.top - expected.top)).toBeLessThanOrEqual(1);
        expect(row.height).toBe(expected.height);
        // Text snaps to whole pixels from wherever the row starts.
        const drift = row.inner.flat().map((value, part) => Math.abs(value - expected.inner.flat()[part]));
        expect(Math.max(...drift)).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

test('the number of mounted lines does not grow with the meeting', async ({ page }) => {
  const seen = [];
  for (const lines of [1_000, 2_500, 10_000]) {
    await open(page, `lines=${lines}&windowed`);
    const top = await counts(page);
    await scrollTo(page, 15_000);
    const middle = await counts(page);
    expect(Math.max(top.rows, middle.rows)).toBeLessThanOrEqual(120);
    expect(Math.max(top.nodes, middle.nodes)).toBeLessThan(700);
    seen.push(top.nodes);
  }
  expect(new Set(seen).size).toBe(1);
});

test('scrolling never moves the lines on screen by anything but the scroll, and never shows a gap', async ({ page }) => {
  await open(page, 'lines=2500&windowed&long&audio');
  const moved = await page.evaluate(async (selector) => {
    const area = document.querySelector('.meeting-workspace')!;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const place = () => {
      const view = area.getBoundingClientRect();
      return new Map([...document.querySelectorAll(selector)].map((row) => [row.id, row.getBoundingClientRect()] as const)
        .filter(([, box]) => box.bottom > view.top && box.top < view.bottom).map(([id, box]) => [id, box.top]));
    };
    const blanks = () => [...document.querySelectorAll('.meeting-transcript-gap')].some((gap) => {
      const box = gap.getBoundingClientRect();
      const view = area.getBoundingClientRect();
      return box.bottom > view.top + 1 && box.top < view.bottom - 1;
    });
    let worst = 0;
    let gaps = 0;
    // A scrollbar drag to unread places, then reading upwards from each.
    for (const part of [1, 0.5, 0.05, 0.8]) {
      area.scrollTop = area.scrollHeight * part;
      await frame(); await frame();
      if (blanks()) gaps += 1;
      for (let step = 0; step < 25; step += 1) {
        const before = place();
        area.scrollTop -= 160;
        await frame(); await frame();
        if (blanks()) gaps += 1;
        for (const [id, top] of place()) if (before.has(id)) worst = Math.max(worst, Math.abs(top - before.get(id)! - 160));
      }
    }
    return { worst, gaps };
  }, ROW);
  expect(moved.gaps).toBe(0);
  expect(moved.worst).toBeLessThanOrEqual(1);
});

test('resizing, renaming a speaker, toggling echoes and new lines keep the line being read in place', async ({ page }) => {
  await open(page, 'lines=1500&windowed&long&echo');
  await scrollTo(page, 40_000);
  const holds = async (change: () => Promise<unknown>, tolerance = 1.5) => {
    const row = await topRow(page);
    await change();
    await settled(page);
    const now = await placeOf(page, row.id);
    expect(now).not.toBeNull();
    const edge = await page.evaluate(() => document.querySelector('.meeting-workspace')!.scrollTop);
    expect(edge).toBeGreaterThan(0);
    expect(Math.abs(now! - row.top)).toBeLessThanOrEqual(tolerance);
    expect(await blank(page)).toBe(0);
  };
  const alignTop = async () => scrollTo(page, await page.evaluate((selector) => {
    const area = document.querySelector('.meeting-workspace')!;
    const top = area.getBoundingClientRect().top;
    const row = [...document.querySelectorAll(selector)].find((element) => element.getBoundingClientRect().top >= top)!;
    return Math.ceil(area.scrollTop + 1 + row.getBoundingClientRect().top - top);
  }, ROW));

  await alignTop();
  await holds(() => page.setViewportSize({ width: 700, height: 780 }), 2);
  await alignTop();
  await holds(() => page.setViewportSize({ width: 1100, height: 600 }), 2);
  await alignTop();
  await holds(() => page.evaluate(() => (document.querySelector('.meeting-echo-toggle') as HTMLElement).click()));
  await alignTop();
  await holds(() => page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="Me speaker label"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alexandria Perseverance the Second');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    [...document.querySelectorAll<HTMLElement>('.meeting-speakers button')].find((button) => button.textContent === 'Save labels')!.click();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }));
  await expect(page.locator('.meeting-transcript-speaker', { hasText: 'Alexandria' }).first()).toBeAttached();
  await alignTop();
  const rows = await page.locator('[role=feed]').evaluate((list) => (list as HTMLElement).offsetHeight);
  await holds(() => page.evaluate(async () => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string, args: unknown) => Promise<void> } }).__TAURI_INTERNALS__;
    for (const [id, startMs] of [[90_001, 9_000_000], [90_002, 9_004_300], [90_003, 1]]) {
      await internals.invoke('plugin:event|emit', { event: 'meeting-segment-finalized', payload: { id, sessionId: 'meeting-fixture', speaker: 'them', remoteSpeakerId: null, sequence: id, startMs, endMs: startMs + 1, status: 'final', text: 'A line that arrived later.', audioAvailable: false, errorCode: null, echoOfSegmentId: null } });
    }
  }));
  expect(await page.locator('[role=feed]').evaluate((list) => (list as HTMLElement).offsetHeight)).toBeGreaterThan(rows);
});

test('hiding lines near the end keeps the last line reachable', async ({ page }) => {
  await open(page, 'lines=1200&windowed&echo');
  await page.locator('.meeting-echo-toggle').click();
  await scrollTo(page, 1e7);
  await page.evaluate(() => (document.querySelector('.meeting-echo-toggle') as HTMLElement).click());
  await settled(page);
  expect(await blank(page)).toBe(0);
  await scrollTo(page, 1e7);
  await expect(page.locator('#meeting-segment-1200')).toBeInViewport();
});

test('select all, and a selection across lines that were not mounted, copy the full text', async ({ page }) => {
  const selected = () => page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    let copied = '';
    document.addEventListener('copy', () => { copied = document.getSelection()!.toString(); }, { once: true });
    document.execCommand('copy');
    return { copied, text: document.getSelection()!.toString() };
  });
  // Linux WebKit binds no key to Select All, so CI runs the command the key and
  // the Edit menu run. On a Mac the real Cmd+A has to select the same text too.
  const selectAll = async () => {
    await page.evaluate(() => document.execCommand('selectAll'));
    if (!await page.evaluate(() => navigator.platform.startsWith('Mac'))) return;
    const { text } = await selected();
    await page.evaluate(() => document.getSelection()!.removeAllRanges());
    await page.keyboard.press('Meta+a');
    expect((await selected()).text).toBe(text);
  };
  // Press in line 2, scroll to the end with the button held, let go. Set
  // positions, not wheel events: engines turn those into different distances.
  const across = async () => {
    const from = (await page.locator('#meeting-segment-2 p').boundingBox())!;
    await page.mouse.move(from.x + 2, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, 400, { steps: 3 });
    for (const [turn, top] of [3_000, 9_000, 20_000, 1e7].entries()) {
      await scrollTo(page, top);
      await page.mouse.move(from.x + 61 + turn, 400);
    }
    await page.mouse.up();
    return selected();
  };
  await open(page, 'lines=1200');
  await selectAll();
  const everything = await selected();
  expect(everything.text.length).toBeGreaterThan(50_000);
  await page.reload();
  const span = await across();
  expect(everything.copied.length).toBeGreaterThan(50_000);
  expect(span.copied.length).toBeGreaterThan(50_000);

  await open(page, 'lines=1200&windowed');
  await selectAll();
  expect(await selected()).toEqual(everything);
  expect(await counts(page)).toMatchObject({ rows: 1_200 });
  // Letting go of the selection lets go of the lines.
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect.poll(async () => (await counts(page)).rows).toBeLessThan(121);

  await page.reload();
  expect(await across()).toEqual(span);
});

test('a selection survives scrolling away and back', async ({ page }) => {
  await open(page, 'lines=2500&windowed');
  await page.locator('#meeting-segment-5 p').click({ clickCount: 3 });
  const before = await page.evaluate(() => document.getSelection()!.toString());
  expect(before.length).toBeGreaterThan(10);
  await scrollTo(page, 30_000);
  expect(await page.evaluate(() => document.getSelection()!.toString())).toBe(before);
  expect((await counts(page)).rows).toBeLessThan(121);
});

test('keyboard focus stays on its line and Tab continues from it', async ({ page }) => {
  await open(page, 'lines=1200&windowed&audio');
  const focus = () => page.evaluate(() => document.activeElement?.closest('article')?.id ?? null);
  await page.locator('#meeting-segment-3 button').focus();
  await scrollTo(page, 20_000);
  expect(await focus()).toBe('meeting-segment-3');
  // Alt+Tab is WebKit's "all controls" Tab.
  await page.keyboard.press('Alt+Tab');
  expect(await focus()).toBe('meeting-segment-4');
  await settled(page);
  await expect(page.locator('#meeting-segment-4')).toBeInViewport();
  for (let line = 5; line < 80; line += 1) {
    await page.keyboard.press('Alt+Tab');
    expect(await focus()).toBe(`meeting-segment-${line}`);
  }
  await page.keyboard.press('Shift+Alt+Tab');
  expect(await focus()).toBe('meeting-segment-78');
  // From above the list, Tab still lands on the first line, not the first mounted one.
  await scrollTo(page, 20_000);
  await page.locator('.meeting-speakers > summary').focus({ timeout: 2_000 });
  await scrollTo(page, 20_000);
  await page.keyboard.press('Alt+Tab');
  expect(await focus()).toBe('meeting-segment-1');
});

test('each mounted line tells assistive technology its place in the whole transcript', async ({ page }) => {
  await open(page, 'lines=1200&windowed');
  await scrollTo(page, 20_000);
  const feed = page.getByRole('feed', { name: 'Transcript' });
  await expect(feed).toBeVisible();
  const row = await topRow(page);
  const number = row.id.split('-').pop()!;
  await expect(page.locator(`#${row.id}`)).toHaveAttribute('aria-posinset', number);
  await expect(page.locator(`#${row.id}`)).toHaveAttribute('aria-setsize', '1200');
  await expect(page.locator('.meeting-transcript-gap').first()).toHaveAttribute('aria-hidden', 'true');
});
