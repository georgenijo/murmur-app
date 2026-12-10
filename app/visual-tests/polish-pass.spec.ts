import { expect, test, type Page } from '@playwright/test';

// Geometry and paint are theme-independent except where a loop says otherwise.

async function box(page: Page, selector: string) {
  return (await page.locator(selector).first().boundingBox())!;
}

test('Notetaker toolbar buttons share one borderless 28pt shape', async ({ page }) => {
  for (const [width, height] of [[1100, 780], [840, 620]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/visual-fixtures.html?state=meetings-review&appearance=light');
    const actions = page.locator('.meeting-header-actions');
    const buttons = actions.locator(':scope > button');
    await expect(buttons).toHaveCount(3);
    await expect(actions.getByRole('button', { name: 'Copy transcript', exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'More meeting actions', exact: true })).toBeVisible();
    const shapes = await buttons.evaluateAll((elements) => elements.map((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        width: Math.round(rect.width), height: Math.round(rect.height), top: Math.round(rect.top),
        radius: style.borderTopLeftRadius, border: style.borderTopWidth, background: style.backgroundColor,
        text: element.textContent?.trim() ?? '',
      };
    }));
    for (const shape of shapes) {
      expect(shape, `${width}`).toMatchObject({ width: 28, height: 28, radius: shapes[0].radius, border: '0px', text: '' });
      expect(shape.top, `${width}`).toBe(shapes[0].top);
      expect(shape.background, `${width}`).toBe('rgba(0, 0, 0, 0)');
    }
    // The toolbar still ends flush with the transcript column.
    const toolbar = await box(page, '.meeting-header-actions');
    const transcript = await box(page, '.meeting-transcript');
    expect(toolbar.x + toolbar.width).toBeCloseTo(transcript.x + transcript.width, 1);
  }
});

test('Notetaker notices use the compact row: neutral surface and text, severity on the glyph only', async ({ page }) => {
  for (const appearance of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 840, height: 620 });
    await page.goto(`/visual-fixtures.html?state=meetings-review-audio&appearance=${appearance}&echo=bypassed&audio=error`);
    const echo = page.locator('.meetings-alerts .ui-inline-notice');
    const audio = page.locator('.meeting-workspace .ui-inline-notice');
    await expect(echo).toHaveAttribute('data-tone', 'warning');
    await expect(echo).toHaveAttribute('role', 'status');
    await expect(audio).toHaveAttribute('data-tone', 'error');
    await expect(audio).toHaveAttribute('role', 'alert');
    await expect(audio.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    const paint = await page.evaluate(() => {
      const probe = document.createElement('div');
      document.body.append(probe);
      const resolve = (value: string) => { probe.style.color = value; return getComputedStyle(probe).color; };
      const result = [...document.querySelectorAll<HTMLElement>('.ui-inline-notice')].map((notice) => ({
        background: getComputedStyle(notice).backgroundColor,
        text: getComputedStyle(notice.querySelector('.ui-notice-text')!).color,
        glyph: getComputedStyle(notice.querySelector('.ui-notice-glyph')!).color,
        tone: notice.dataset.tone,
        shadow: getComputedStyle(notice).boxShadow,
        height: notice.getBoundingClientRect().height,
        textClipped: (() => { const t = notice.querySelector<HTMLElement>('.ui-notice-text')!; return t.scrollWidth > t.clientWidth + 1; })(),
      }));
      const tokens = {
        raised: resolve('var(--ui-tint-raised)'),
        onSurface: resolve('var(--murmur-on-surface)'),
        warning: resolve('var(--murmur-warning)'),
        error: resolve('var(--murmur-error)'),
      };
      probe.remove();
      return { notices: result, tokens };
    });
    for (const notice of paint.notices) {
      expect(notice.background, appearance).toBe(paint.tokens.raised);
      expect(notice.text, appearance).toBe(paint.tokens.onSurface);
      expect(notice.glyph, appearance).toBe(notice.tone === 'error' ? paint.tokens.error : paint.tokens.warning);
      expect(notice.shadow, appearance).toBe('none');
      expect(notice.textClipped, appearance).toBe(false);
    }
    // A one-line notice with an action stays one compact row.
    const audioNotice = paint.notices.find((notice) => notice.tone === 'error')!;
    expect(audioNotice.height).toBeLessThanOrEqual(40);
    // The action and the text share one centre line.
    const text = (await audio.locator('.ui-notice-text').boundingBox())!;
    const action = (await audio.getByRole('button', { name: 'Try again' }).boundingBox())!;
    expect(Math.abs((text.y + text.height / 2) - (action.y + action.height / 2))).toBeLessThanOrEqual(1);
  }
});

test('the model repair notice is untinted, with only the glyph in the warning colour', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/visual-fixtures.html?state=settings-folding&page=ai-transcription&runtime=failed&appearance=dark');
  const notice = page.getByTestId('model-notice');
  await expect(notice).toHaveAttribute('data-tone', 'warning');
  const paint = await notice.evaluate((element) => {
    const probe = document.createElement('div');
    element.append(probe);
    probe.style.borderColor = 'var(--settings-divider)';
    probe.style.color = 'var(--murmur-warning)';
    const tokens = { divider: getComputedStyle(probe).borderTopColor, warning: getComputedStyle(probe).color };
    probe.remove();
    return {
      ...tokens,
      border: getComputedStyle(element).borderTopColor,
      glyph: getComputedStyle(element.querySelector('svg')!).color,
      text: getComputedStyle(element.querySelector('p')!).color,
    };
  });
  expect(paint.border).toBe(paint.divider);
  expect(paint.glyph).toBe(paint.warning);
  expect(paint.text).not.toBe(paint.warning);
});

test('the toolbar has no update button while there is nothing to report', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=idle&appearance=light');
  await expect(page.locator('.ui-window-header')).toBeVisible();
  await expect(page.getByTestId('update-indicator')).toHaveCount(0);
  await page.goto('/visual-fixtures.html?state=update-recovering&appearance=light');
  await expect(page.getByTestId('update-indicator')).toHaveAccessibleName('View update. Murmur v0.27.1 is available');
  const indicator = await page.getByTestId('update-indicator').evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(indicator).toBe('rgba(0, 0, 0, 0)');
});

test('Smart Auto names the microphone in use in plain words', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/visual-fixtures.html?state=settings-smart-auto&appearance=light&smartTurn=ready');
  await expect(page.locator('[data-visual-ready="true"]')).toBeVisible();
  await page.locator('.settings-sidebar').getByRole('button', { name: 'Recording', exact: true }).click();
  await page.getByRole('button', { name: 'Smart Auto microphones' }).click();
  const list = page.getByRole('group', { name: 'Smart Auto microphone inclusion' });
  await expect(list).toBeVisible();
  await expect(list).not.toContainText('Candidate');
  const badge = list.locator('.settings-microphone-active-badge');
  await expect(badge).toHaveText('In use');
  // The word sits on the device name's line and never clips.
  const name = (await badge.locator('xpath=preceding-sibling::span').boundingBox())!;
  const word = (await badge.boundingBox())!;
  expect(Math.abs((name.y + name.height / 2) - (word.y + word.height / 2))).toBeLessThanOrEqual(1);
  expect(await badge.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expect(page.getByRole('button', { name: 'Microphone input' })).not.toContainText('Available:');
});
