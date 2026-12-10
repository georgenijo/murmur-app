import { expect, test } from '@playwright/test';
import { PILL_FIT_CHROME, PILL_FIT_PAD, PILL_FIT_REST_W } from '../src/lib/overlayPillFit';
import { TRANSCRIPT_LINES } from '../src/components/overlay/OverlayTranscript';
import geometry from '../src/components/overlay/overlay-geometry.fixture.json' with { type: 'json' };

// Notch is always dark regardless of system appearance; pill follows light/dark.
// Motion does not affect these static state assertions, so test the 3 distinct cases.
for (const [placement, appearance] of [
  ['notch', 'dark'],
  ['pill', 'light'],
  ['pill', 'dark'],
] as const) {
  test(`${placement} ${appearance} production island states`, async ({ page }) => {
    const pill = placement === 'pill';
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: pill ? appearance : null });
    await page.setViewportSize({ width: 680, height: 900 });
    await page.goto(`/visual-fixtures.html?state=voice-island&placement=${placement}&appearance=${appearance}`);
    const fixture = page.locator('[data-fixture-synthetic="voice-island"]');
    await expect(fixture).toBeVisible();
    for (const [variant, key] of [
      ['idle', pill ? 'pillIdle' : 'idleNotched'],
      ['recording', pill ? 'pillRecording' : 'recordingNotched'],
      ['processing', pill ? 'pillProcessing' : 'processingNotched'],
      ['expanded', pill ? 'pillExpanded' : 'expandedNotched'],
      ['meeting', pill ? 'pillMeetingSuggestion' : 'expandedMeetingNotched'],
    ] as const) {
      const island = fixture.locator(`[data-variant="${variant}"] .overlay-island`);
      const g = geometry[key];
      await expect(island).toHaveCSS('width', `${g.windowW}px`);
      await expect(island).toHaveCSS('height',
        `${variant === 'expanded' || variant === 'meeting' ? g.expandedH : g.collapsedH}px`);
      await expect(island).toHaveCSS('background-color',
        // Without the native material (as here) Bezel draws its tone opaque.
        !pill ? 'rgba(20, 20, 20, 0.92)' : appearance === 'dark' ? 'rgb(28, 28, 30)' : 'rgb(246, 246, 248)');
    }
    if (pill) {
      // The always-mounted dropdown must not squeeze the collapsed status row,
      // which fills the island inside its 1px border so it centres exactly.
      const row = fixture.locator('[data-variant="recording"] .overlay-pill-row');
      await expect(row).toHaveCSS('height', `${geometry.pillRecording.collapsedH - 2}px`);
    }
    // The idle pill is fully hidden; the notch island always shows.
    await expect(fixture.locator('[data-variant="idle"] .overlay-island'))
      .toHaveCSS('opacity', pill ? '0' : '1');
    await expect(fixture.locator('[data-variant="recording"] .overlay-island')).toHaveCSS('opacity', '1');
    await expect(fixture.locator('[data-variant="recording"] .overlay-waveform-bar'))
      .toHaveCount(pill ? 12 : 7);
    for (const priority of ['cancelled', 'miss', 'microphone']) {
      // The pill swaps the waveform for a word; the notch fades it out.
      if (pill) await expect(fixture.locator(`[data-variant="${priority}"] .overlay-waveform`)).toHaveCount(0);
      else await expect(fixture.locator(`[data-variant="${priority}"] .overlay-waveform`)).toHaveCSS('opacity', '0');
    }
    await expect(fixture.locator('[data-variant="delivery"] .overlay-waveform')).toHaveCount(0);
    await expect(fixture.locator('[data-variant="delivery"]').getByRole('button', { name: 'Try delivery again' })).toBeVisible();
    const words = fixture.locator('.live-words-card');
    if (pill) {
      // One object: the floating pill has no separate words box at all.
      await expect(words).toHaveCount(0);
      await expect(fixture.locator('.live-words-window')).toHaveCount(0);
      await expect(fixture.locator('[data-variant="words"] .bezel-wheel')).toBeVisible();
      await expect(fixture.locator('[data-variant="words"] .overlay-island')).toHaveCSS('height', `${geometry.pillWords.collapsedH}px`);
    } else {
      await expect(words).toHaveCSS('padding-left', '14px');
      await expect(words).toHaveCSS('font-size', '13px');
      await expect(words.locator('button, input, textarea, [title], [contenteditable]')).toHaveCount(0);
    }
  });
}

test('external pretend-notch geometry and long live words remain bounded', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=voice-island&display=external&variant=recording');
  const island = page.locator('.overlay-island');
  await expect(island).toHaveCSS('width', '241px');
  await expect(island).toHaveCSS('height', '30px');
  await page.setViewportSize({ width: 560, height: 160 });
  await page.goto('/visual-fixtures.html?state=dictation-preview&text=' + encodeURIComponent('Synthetic provisional words '.repeat(24)));
  const words = page.locator('.live-words-card');
  await expect(words).toBeVisible();
  await expect(words.locator('.live-words-stable')).toHaveCount(0);
  const box = await words.boundingBox();
  expect(box!.height).toBeLessThanOrEqual(104);
  expect(await words.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(460);
});

const WORDS = {
  short: 'okay so',
  sentence: 'And it did not show up on the pill, so I think we can make it more minimal',
  longWord: 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(3),
  cjk: '今日は天気がとても良いので、公園まで散歩に行きたいと思います。'.repeat(4),
  fast: 'one two three four five six seven eight nine ten eleven twelve '.repeat(10),
};

/** Text whose tail word, re-guessed, falls just past the front line's edge
 * (checked by the test itself). */
const REVISE = { text: 'okay so this is a good state here', word: 'you' };

type LineState = {
  top: number; bottom: number; left: number; right: number;
  opacity: number; visible: boolean; front: boolean; blur: string;
  transform: string; scrollWidth: number; clientWidth: number; text: string;
};

/** The front line's laid-out text width, from its words (not its box, which
 * spans the wheel). */
async function frontTextWidth(page: import('@playwright/test').Page) {
  return page.locator('.bezel-wheel-line[data-front]').evaluate((line) => {
    const range = document.createRange();
    range.selectNodeContents(line);
    return range.getBoundingClientRect().width;
  });
}

/** Waits for the wheel to come to rest: the front line fully lit and no
 * other line drawn, then the word fade-ins. Uses virtual clock when installed. */
async function settleWheel(page: import('@playwright/test').Page, useClock = false) {
  if (useClock) {
    // Advance past the 800ms line-commit delay, wheel roll animation, and 450ms fade-ins.
    await page.clock.runFor(2500);
  }
  await page.waitForFunction(() => {
    const lines = [...document.querySelectorAll<HTMLElement>('.bezel-wheel-line')];
    const lit = (el: HTMLElement) => getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0.02;
    return lines.some(el => el.hasAttribute('data-front') && getComputedStyle(el).opacity === '1')
      && lines.filter(el => !el.hasAttribute('data-front')).every(el => !lit(el));
  }, undefined, { timeout: 4000 });
  if (!useClock) await page.waitForTimeout(450);
}

/** Waveform bars at least half inside the waveform's clip. */
async function visibleBars(page: import('@playwright/test').Page) {
  return page.locator('.overlay-island .overlay-waveform').first().evaluate((wave) => {
    const clip = wave.getBoundingClientRect();
    return [...wave.querySelectorAll('.overlay-waveform-bar')].filter((bar) => {
      const r = bar.getBoundingClientRect();
      return Math.min(r.right, clip.right) - Math.max(r.left, clip.left) >= r.width / 2;
    }).length;
  });
}

/** Every wheel line's projected box and effective visibility. */
async function wheelLines(page: import('@playwright/test').Page) {
  return page.locator('.bezel-wheel').evaluate((wheel) => {
    const lines = [...wheel.querySelectorAll<HTMLElement>('.bezel-wheel-line')].map((el): LineState => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        opacity: Number(cs.opacity), visible: cs.visibility === 'visible', front: el.hasAttribute('data-front'),
        blur: cs.filter, transform: cs.transform, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        text: el.textContent ?? '',
      };
    });
    const w = wheel.getBoundingClientRect();
    return { wheel: { top: w.top, bottom: w.bottom, left: w.left, right: w.right, height: w.height }, lines };
  });
}

// Geometry is theme-independent. Exercise every word shape once (plus
// reduce-motion on sentence) under a virtual clock so commit/fade timers do
// not sleep wall-clock seconds.
test('floating pill wheel keeps all word shapes inside the fixed capsule', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 420, height: 200 });
  for (const [name, motion] of [
    ['short', 'no-preference'],
    ['sentence', 'reduce'],
    ['longWord', 'no-preference'],
    ['cjk', 'no-preference'],
    ['fast', 'no-preference'],
  ] as const) {
    const text = WORDS[name];
    await page.emulateMedia({ reducedMotion: motion, colorScheme: 'dark' });
    await page.goto(`/visual-fixtures.html?state=voice-island&placement=pill&variant=words&appearance=dark&text=${encodeURIComponent(text)}`);
    const pill = page.locator('.overlay-island');
    const wheel = pill.locator('.bezel-wheel');
    await expect(wheel).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settleWheel(page, true);
    // Under non-reduced motion the capsule width uses a real CSS transition;
    // poll briefly for the compositor transition to finish.
    await expect.poll(async () => {
      const box = await pill.boundingBox();
      const ft = await frontTextWidth(page);
      return Math.abs(box!.width - Math.min(geometry.pillWords.island.pillW, PILL_FIT_CHROME + ft));
    }, { message: name }).toBeLessThanOrEqual(2);
    const [capsule, glyph, wave] = await Promise.all([
      pill.boundingBox(), pill.locator('.bezel-glyph').boundingBox(), pill.locator('.overlay-waveform').boundingBox(),
    ]);
    // The capsule stays 34pt tall and hugs its front line, never past the
    // words size: dot, four bars and the words, nothing to spare.
    expect(capsule!.height, name).toBe(geometry.pillWords.collapsedH);
    expect(capsule!.width, name).toBeLessThanOrEqual(geometry.pillWords.island.pillW);
    expect(await visibleBars(page), name).toBe(4);
    await expect(pill.locator('[class*="ring"], [class*="pulse"]')).toHaveCount(0);
    await expect(pill.locator('.bezel-dot')).toHaveCSS('animation-name', 'none');
    const { wheel: w, lines } = await wheelLines(page);
    // Dot, waveform and the wheel sit side by side, inside the capsule.
    expect(wave!.x, name).toBeGreaterThanOrEqual(glyph!.x + glyph!.width);
    expect(w.left, name).toBeGreaterThanOrEqual(wave!.x + wave!.width);
    expect(w.right, name).toBeLessThanOrEqual(capsule!.x + capsule!.width - 1);
    // Tight edges: 1pt hairline plus 6pt padding each side, no more.
    expect(glyph!.x - capsule!.x, name).toBeLessThanOrEqual(1 + PILL_FIT_PAD + 0.5);
    expect(capsule!.x + capsule!.width - w.right, name).toBeLessThanOrEqual(1 + PILL_FIT_PAD + 0.5);
    expect(w.top, name).toBeGreaterThanOrEqual(capsule!.y);
    expect(w.bottom, name).toBeLessThanOrEqual(capsule!.y + capsule!.height);
    const shown = lines.filter(l => l.visible && l.opacity > 0.02);
    expect(lines.length, name).toBeLessThanOrEqual(4);
    // Every visible line stays inside the wheel and never overflows sideways
    // (a long word or CJK is cut into lines, never wider than the pill).
    for (const line of shown) {
      expect(line.left, name).toBeGreaterThanOrEqual(w.left - 0.5);
      expect(line.right, name).toBeLessThanOrEqual(w.right + 0.5);
      expect(line.top, name).toBeGreaterThanOrEqual(w.top - 0.5);
      expect(line.bottom, name).toBeLessThanOrEqual(w.bottom + 0.5);
      expect(line.scrollWidth, name).toBeLessThanOrEqual(line.clientWidth + 1);
    }
    // The front line is the newest words, fully lit, sharp, vertically
    // centred in the slim pill and inside the mask's opaque band (22% to 78%).
    const front = shown.filter(l => l.front);
    expect(front, name).toHaveLength(1);
    expect(front[0].opacity, name).toBe(1);
    expect(front[0].blur, name).toBe('none');
    expect(front[0].top, name).toBeGreaterThanOrEqual(w.top + 0.22 * w.height - 0.5);
    expect(front[0].bottom, name).toBeLessThanOrEqual(w.top + 0.78 * w.height + 0.5);
    expect(Math.abs((front[0].top + front[0].bottom) / 2 - (capsule!.y + capsule!.height / 2)), name).toBeLessThanOrEqual(1);
    expect(front[0].bottom - front[0].top, name).toBeLessThanOrEqual(16);
    expect(text.replace(/\s+/g, ' ').trim().endsWith(front[0].text.replace(/\s+/g, ' ').trim().slice(-8)), name).toBe(true);
    // At rest only the front line is drawn: the previous line has rolled
    // out of the top and is gone, not a blurred smudge above it.
    expect(shown.filter(l => !l.front), name).toHaveLength(0);
    // No selection band or any other box behind the words.
    expect(await wheel.evaluate(el => [...el.children].every(c => c.matches('[role="status"], .bezel-wheel-line'))), name).toBe(true);
    await expect(page.locator('[class*="band"]')).toHaveCount(0);
    // Reduce Motion: flat lines, no 3D transform anywhere in the wheel.
    if (motion === 'reduce') {
      for (const line of lines) expect(line.transform, name).not.toContain('matrix3d');
      expect(await wheel.evaluate(el => el.querySelectorAll('[style*="rotate"], [style*="translateZ"]').length), name).toBe(0);
    }
    // No separate words box exists anywhere.
    await expect(page.locator('.live-words-card, .live-words-window')).toHaveCount(0);
  }
});

test('streamed words roll finished lines up and back over the wheel', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
  await page.setViewportSize({ width: 420, height: 200 });
  const text = WORDS.sentence + ' and then a few more words so that it keeps on rolling';
  await page.goto(`/visual-fixtures.html?state=voice-island&placement=pill&variant=words&stream=60&text=${encodeURIComponent(text)}`);
  await expect(page.locator('.bezel-wheel')).toBeVisible();
  // Sample the roll while words arrive under the virtual clock: the outgoing
  // line turns through 3D above the front line and is glimpsed only while leaving.
  let rolling = false;
  for (let i = 0; i < 60 && !rolling; i++) {
    await page.clock.runFor(60);
    const { lines } = await wheelLines(page);
    const front = lines.find(l => l.front);
    rolling = !!front && lines.some(l => !l.front && l.visible && l.opacity > 0.02
      && l.transform.startsWith('matrix3d') && l.top < front.top);
  }
  expect(rolling).toBe(true);
  for (let i = 0; i < 10; i++) {
    if (await page.evaluate(() => (window as unknown as { __wheelStream?: string }).__wheelStream === 'done')) break;
    await page.clock.runFor(500);
  }
  expect(await page.evaluate(() => (window as unknown as { __wheelStream?: string }).__wheelStream)).toBe('done');
  await settleWheel(page, true);
  const { wheel: w, lines } = await wheelLines(page);
  const front = lines.filter(l => l.front);
  expect(front).toHaveLength(1);
  expect(front[0].opacity).toBe(1);
  expect(front[0].text.trim().endsWith('rolling')).toBe(true);
  expect(lines.filter(l => l.visible && l.opacity > 0.02 && !l.front)).toHaveLength(0);
  for (const line of lines.filter(l => l.visible && l.opacity > 0.02)) {
    expect(line.top).toBeGreaterThanOrEqual(w.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(w.bottom + 0.5);
  }
});

/** Records the wheel's newest line index and the capsule width on every
 * frame until stopped. */
async function recordWheel(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __wheelLog: { line: number; width: number; front: string; said: string }[]; __wheelStop?: boolean };
    w.__wheelLog = [];
    const tick = () => {
      const wheel = document.querySelector<HTMLElement>('.bezel-wheel');
      const island = document.querySelector<HTMLElement>('.overlay-island');
      if (wheel && island) w.__wheelLog.push({
        line: Number(wheel.dataset.line), width: island.getBoundingClientRect().width,
        front: wheel.querySelector('[data-front]')?.textContent ?? '',
        said: wheel.querySelector('[role="status"]')?.textContent ?? '',
      });
      if (!w.__wheelStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

test('before words the fitted pill hugs the dot and the full waveform', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.setViewportSize({ width: 420, height: 200 });
  // A very slow stream: no word has arrived yet.
  await page.goto('/visual-fixtures.html?state=voice-island&placement=pill&variant=words&stream=600000');
  const pill = page.locator('.overlay-island');
  await expect(pill).toBeVisible();
  const box = (await pill.boundingBox())!;
  expect([box.width, box.height]).toEqual([PILL_FIT_REST_W, 34]);
  expect(await visibleBars(page)).toBe(12);
  await expect(pill.locator('.bezel-wheel-hint')).toHaveCount(0);
  await expect(pill.locator('[class*="ring"], [class*="pulse"]')).toHaveCount(0);
  await expect(pill.locator('.bezel-dot')).toHaveCSS('animation-name', 'none');
  // Dot and waveform centred in the capsule, and nothing overflows it.
  const [glyph, wave] = await Promise.all([pill.locator('.bezel-glyph').boundingBox(), pill.locator('.overlay-waveform').boundingBox()]);
  const left = glyph!.x - box.x;
  const right = box.x + box.width - (wave!.x + wave!.width);
  expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  // Tight edges, like the pill with words: no wide empty margins.
  expect(left).toBeLessThanOrEqual(1 + PILL_FIT_PAD + 1.5);
});

test('hovering while dictating unrolls the wheel above the front line', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.setViewportSize({ width: 420, height: 240 });
  await page.goto('/visual-fixtures.html?state=voice-island&placement=pill&variant=transcript&appearance=dark');
  const island = page.locator('[data-variant="transcript"] .overlay-island');
  const g = geometry.pillTranscript;
  // The card keeps the words pill's width and only grows taller.
  await expect(island).toHaveCSS('width', `${g.windowW}px`);
  await expect(island).toHaveCSS('height', `${g.expandedH}px`);
  const card = page.getByTestId('overlay-transcript');
  await expect(card).toHaveCSS('opacity', '1');
  const lines = card.locator('.bezel-transcript-line');
  await expect(lines).toHaveCount(TRANSCRIPT_LINES);
  const box = (await island.boundingBox())!;
  const front = (await page.locator('.bezel-wheel-line[data-front]').evaluate((line) => {
    const range = document.createRange();
    range.selectNodeContents(line);
    const r = range.getBoundingClientRect();
    return { left: r.left, top: r.top, bottom: r.bottom, text: line.textContent ?? '' };
  }));
  const rows = await lines.evaluateAll((els) => els.map((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, opacity: Number(getComputedStyle(el).opacity),
      clipped: el.scrollWidth > el.clientWidth };
  }));
  // Same x as the front line, one 16px pitch apart, inside the capsule,
  // nothing cut, and dimmer the older the line.
  let below = front.top;
  for (const row of [...rows].reverse()) {
    expect(Math.abs(row.left - front.left)).toBeLessThanOrEqual(0.5);
    expect(row.bottom).toBeLessThanOrEqual(below + 0.5);
    expect(below - row.bottom).toBeLessThanOrEqual(4);
    expect(row.top).toBeGreaterThanOrEqual(box.y + 1);
    expect(row.right).toBeLessThanOrEqual(box.x + box.width - 1 - PILL_FIT_PAD + 0.5);
    expect(row.clipped).toBe(false);
    below = row.top;
  }
  expect(rows.map((row) => row.opacity)).toEqual([...rows.map((row) => row.opacity)].sort((a, b) => a - b));
  expect(rows[rows.length - 1].opacity).toBeLessThan(1);
  // The front line keeps its place at the bottom of the card.
  expect(front.bottom).toBeLessThanOrEqual(box.y + box.height - 1);
  expect(front.top).toBeGreaterThanOrEqual(box.y + box.height - g.collapsedH);
});

test('re-guessing the tail word across the line edge never rolls the wheel back', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
  await page.setViewportSize({ width: 420, height: 200 });
  // The model keeps adding and dropping its last word during a pause; that
  // word lands just past the front line's edge.
  await page.goto(`/visual-fixtures.html?state=voice-island&placement=pill&variant=words&stream=40&revise=${REVISE.word}&text=${encodeURIComponent(REVISE.text)}`);
  await expect(page.locator('.bezel-wheel')).toBeVisible();
  await recordWheel(page);
  for (let i = 0; i < 20; i++) {
    if (await page.evaluate(() => (window as unknown as { __wheelStream?: string }).__wheelStream === 'done')) break;
    await page.clock.runFor(400);
  }
  expect(await page.evaluate(() => (window as unknown as { __wheelStream?: string }).__wheelStream)).toBe('done');
  await page.clock.runFor(800);
  const log = await page.evaluate(() => {
    const w = window as unknown as { __wheelLog: { line: number; width: number; front: string; said: string }[]; __wheelStop?: boolean };
    w.__wheelStop = true;
    return w.__wheelLog;
  });
  // The revised word was really past the edge: announced, but held back
  // from the front line rather than starting a new one.
  expect(log.some(f => f.said.endsWith(REVISE.word) && !f.front.includes(REVISE.word))).toBe(true);
  for (let i = 1; i < log.length; i++) expect(log[i].line).toBeGreaterThanOrEqual(log[i - 1].line);
  // The width follows the words, inside the words size, and under Reduce
  // Motion it jumps straight to each new width.
  expect(Math.max(...log.map(f => f.width))).toBeLessThanOrEqual(geometry.pillWords.island.pillW);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await expect(page.locator('.overlay-island')).toHaveCSS('transition-duration', /^(0\.01ms|1e-05s|0s)/);
});

test('the warning widens the slim pill and its phrase fits; every pill size is 34pt tall', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 420, height: 320 });
  await page.goto('/visual-fixtures.html?state=voice-island&placement=pill&appearance=dark');
  const boxOf = async (variant: string) =>
    (await page.locator(`[data-variant="${variant}"] .overlay-island`).boundingBox())!;
  // The words pill's window is 224×34; its capsule hugs the words inside it.
  const words = (await page.locator('[data-variant="words"] [data-native-frame]').boundingBox())!;
  const warning = await boxOf('warning');
  const compact = await boxOf('recording');
  expect((await boxOf('words')).width).toBeLessThanOrEqual(words.width);
  expect([compact.width, compact.height]).toEqual([geometry.pillRecording.windowW, geometry.pillRecording.collapsedH]);
  expect([words.width, words.height]).toEqual([geometry.pillWords.windowW, geometry.pillWords.collapsedH]);
  expect([warning.width, warning.height]).toEqual([geometry.pillWarning.windowW, geometry.pillWarning.collapsedH]);
  expect([words.width, words.height]).toEqual([224, 34]);
  expect(compact.width).toBeLessThan(words.width);
  expect(words.width).toBeLessThan(warning.width);
  expect(new Set([compact.height, words.height, warning.height])).toEqual(new Set([34]));
  const island = page.locator('[data-variant="warning"] .overlay-island');
  const phrase = island.getByText('Model incomplete', { exact: true });
  const chip = island.locator('.bezel-chip');
  await expect(phrase).toBeVisible();
  await expect(chip).toHaveText('Fix');
  const [capsule, phraseBox, chipBox] = await Promise.all([island.boundingBox(), phrase.boundingBox(), chip.boundingBox()]);
  expect(phraseBox!.x).toBeGreaterThanOrEqual(capsule!.x);
  expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(capsule!.x + capsule!.width - 1);
  expect(await island.locator('.bezel-row').evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true);
});

// The overlay renders inside a fixed 241px native frame independent of outer viewport
// or theme; verify both placements across all status states in one test per placement.
for (const geometry of ['notched', 'pill'] as const) {
  test(`Expanded ${geometry} reserves status separately from quick actions`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    const placement = geometry === 'pill' ? 'pill' : 'notch';
    for (const state of ['idle', 'starting', 'still-connecting', 'recording', 'recovering'] as const) {
      await page.goto(`/visual-fixtures.html?state=voice-island&variant=expanded&placement=${placement}&display=${geometry}&controls-state=${state}&appearance=dark`);
      const controls = page.getByRole('group', { name: 'Quick settings' });
      await expect(controls).toBeVisible();
      const row = controls.locator('[data-testid="overlay-controls-row"]');
      await page.evaluate(() => document.fonts.ready);
      await expect(row).toHaveCSS('display', 'flex');
      await expect(row.getByRole('button', { name: /Mode:/ })).toHaveCount(0);
      const positions = await row.locator('button').evaluateAll(elements => elements.map(element => {
        const { x, right, y, bottom } = element.getBoundingClientRect();
        return { x, right, y, bottom };
      }));
      expect(positions).toHaveLength(3);
      for (let index = 1; index < positions.length; index++) expect(positions[index].x).toBeGreaterThanOrEqual(positions[index - 1].right);
      const frame = await page.locator('[data-native-frame]').boundingBox();
      expect(frame!.width).toBe(241);
      for (const box of positions) {
        expect(box.x).toBeGreaterThanOrEqual(frame!.x);
        expect(box.right).toBeLessThanOrEqual(frame!.x + frame!.width);
      }
      if (state !== 'idle') {
        const status = row.locator('..').locator(':scope > span').last();
        const statusLayout = await status.evaluate(element => {
          const statusRect = element.getBoundingClientRect();
          const row = element.previousElementSibling!;
          const controlsBottom = Math.max(...[...row.querySelectorAll('button')].map(button => button.getBoundingClientRect().bottom));
          const frame = element.closest('[data-native-frame]')!.getBoundingClientRect();
          return { top: statusRect.top, bottom: statusRect.bottom, controlsBottom, frameBottom: frame.bottom };
        });
        expect(statusLayout.top).toBeGreaterThanOrEqual(statusLayout.controlsBottom);
        expect(statusLayout.bottom).toBeLessThanOrEqual(statusLayout.frameBottom + 1);
        expect(await status.textContent()).toBe(state === 'recording' ? '0:00' : state === 'recovering' ? 'Audio recovering' : state === 'starting' ? 'Connecting' : 'Still connecting');
      }
    }
  });
}

// The notch speaks the pill's vocabulary with the shape alone: every collapsed
// state is one glyph centred in its 28pt wing, with no words beside it; only
// the recording dot is red, anything to act on is the one attention amber,
// and idle nearly disappears.
test('notch wings carry one centred shape per state and no words', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto('/visual-fixtures.html?state=voice-island&placement=notch');
  const fixture = page.locator('[data-fixture-synthetic="voice-island"]');
  await expect(fixture).toBeVisible();
  const expected = {
    idle: ['mic', 'idle'], recording: ['dot', 'ink'], processing: ['spinner', 'ink'], cancelled: ['cross', 'ink'],
    miss: ['warn', 'attention'], microphone: ['micOff', 'attention'], delivery: ['clipboard', 'ink'],
  } as const;
  const tones = { ink: 'rgba(255, 255, 255, 0.92)', attention: 'rgb(255, 159, 10)', idle: 'rgba(255, 255, 255, 0.3)' };
  for (const [variant, [glyph, tone]] of Object.entries(expected)) {
    const island = fixture.locator(`[data-variant="${variant}"] .overlay-island`);
    const mark = island.locator('.notch-glyph');
    await expect(mark).toHaveAttribute('data-glyph', glyph);
    await expect(mark).toHaveCSS('color', tones[tone]);
    // No words in the collapsed notch (they belonged to 8px labels before).
    // The top bar is the glyph's wing's parent row (the dropdown stays mounted, inert).
    await expect(mark.locator('xpath=../..')).toHaveText('');
    await expect(island).toHaveCSS('box-shadow', 'none');
    const [islandBox, markBox] = await Promise.all([island.boundingBox(), mark.boundingBox()]);
    const wingCentre = islandBox!.x + geometry.recordingNotched.wingW / 2;
    expect(Math.abs(markBox!.x + markBox!.width / 2 - wingCentre)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(markBox!.y + markBox!.height / 2 - (islandBox!.y + geometry.recordingNotched.collapsedH / 2))).toBeLessThanOrEqual(0.5);
    expect(markBox!.width).toBeLessThanOrEqual(14);
  }
  // Red is the recording dot's alone.
  const reds = await fixture.evaluate(root => [...root.querySelectorAll('.overlay-island *')].filter(el => {
    const { color, backgroundColor } = getComputedStyle(el);
    return [color, backgroundColor].some(c => /^rgb\(2[2-5]\d, (?:[0-9]|[1-8]\d), (?:[0-9]|[1-8]\d)\)$/.test(c));
  }).map(el => el.className));
  expect(reds.every(name => name === 'bezel-dot')).toBe(true);
  // The retry sits wholly inside the right wing.
  const delivery = fixture.locator('[data-variant="delivery"] .overlay-island');
  const [d, retry] = await Promise.all([delivery.boundingBox(), delivery.getByRole('button', { name: 'Try delivery again' }).boundingBox()]);
  expect(retry!.x).toBeGreaterThanOrEqual(d!.x + d!.width - geometry.recordingNotched.wingW);
  expect(retry!.x + retry!.width).toBeLessThanOrEqual(d!.x + d!.width);
});

// Natively the notch never sees mouse-moved events, so :hover sticks to a tile
// after a click. Only "on" may light a tile; hover must not.
test('notch quick controls light only when on, never on hover', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/visual-fixtures.html?state=voice-island&variant=expanded&placement=notch&display=notched&controls-state=idle&appearance=dark');
  const row = page.getByRole('group', { name: 'Quick settings' }).locator('[data-testid="overlay-controls-row"]');
  await expect(row).toBeVisible();
  const off = 'rgba(255, 255, 255, 0.08)';
  const lit = 'rgba(255, 255, 255, 0.2)';
  await expect(row.getByRole('switch', { name: 'Auto-paste' })).toHaveCSS('background-color', lit);
  for (const name of ['Disable Murmur', 'Open settings']) {
    const control = row.getByRole('button', { name });
    await control.hover();
    await expect(control).toHaveCSS('background-color', off);
  }
});
