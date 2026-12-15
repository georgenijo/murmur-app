import { expect, test } from '@playwright/test';

for (const appearance of ['light', 'dark']) {
  test(`Daybook aligns the timeline and keeps the dock fixed in ${appearance}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
    await page.goto(`/visual-fixtures.html?state=idle&appearance=${appearance}`);
    const masthead = page.locator('.daybook-date');
    await expect(masthead.getByRole('heading')).toHaveText('Today');
    await expect(masthead.locator('time')).toHaveText('Friday, September 4');
    expect(await masthead.evaluate(n => getComputedStyle(n, '::before').backgroundImage))
      .toContain(appearance === 'light' ? 'daybook-day' : 'daybook-night');
    const pane = page.locator('.home-dashboard');
    const rows = pane.locator('.transcript-card');
    const lead = rows.first().locator('.transcript-text');
    await expect(lead).toHaveCSS('font-family', /Iowan/);
    await expect(rows.nth(1).locator('.transcript-text')).toHaveCSS('font-size', '15px');
    for (const width of [700, 840, 1100, 1440]) {
      await page.setViewportSize({ width, height: 620 });
      const nav = (await page.locator('.home-nav').boundingBox())!;
      expect(nav.x + nav.width / 2).toBeCloseTo(width / 2, 0);
      const column = (await page.locator('.home-history').boundingBox())!;
      const inset = Math.max(20, width * 0.14 - 92);
      expect(Math.abs(column.x - inset)).toBeLessThan(1);
      expect(Math.abs(column.width - (width - 2 * inset))).toBeLessThan(1);
      expect((await masthead.boundingBox())!.x).toBe(column.x);
      const row = (await rows.first().boundingBox())!;
      expect(row.x).toBe(0);
      expect(row.width).toBe(width);
      expect(row.y).toBeLessThanOrEqual(160);
      expect((await masthead.boundingBox())!.height).toBeLessThanOrEqual(100);
      // The second row is an import with a filename. Measure a single-line spoken entry.
      if (width >= 1100) expect((await rows.nth(2).boundingBox())!.height).toBe(44);
      const first = (await lead.boundingBox())!;
      expect(first.x).toBeCloseTo((await rows.nth(1).locator('.transcript-text').boundingBox())!.x);
      expect(first.y).toBeGreaterThan((await masthead.boundingBox())!.height);
      const dock = page.locator('.home-talk');
      const before = (await dock.boundingBox())!;
      expect(before.y + before.height).toBe(606);
      expect(before.height).toBe(56);
      expect(before.width).toBeLessThan(440);
      expect(before.x + before.width / 2).toBeCloseTo(width / 2, 0);
      await expect(dock.getByText('Import audio')).toBeVisible();
      await pane.evaluate(n => { n.scrollTop = n.scrollHeight; });
      await expect(masthead).not.toBeInViewport();
      expect(await dock.boundingBox()).toEqual(before);
      const last = (await rows.last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(before.y + 1);
      await pane.evaluate(n => { n.scrollTop = 0; });
    }
  });
}

test('typing opens search from the timeline and Escape restores the day and focus', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=idle');
  const trigger = page.getByRole('button', { name: 'Search transcripts' });
  const search = page.getByRole('searchbox', { name: 'Search transcripts' });
  await page.locator('.transcript-card').last().focus();
  await page.keyboard.type('compact');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('compact');
  await expect(search).toBeInViewport();
  await expect(page.locator('.daybook-date')).toHaveCount(0);
  await expect(page.locator('.transcript-card').first().locator('mark').first()).toHaveText(/compact/i);
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.type('again');
  await expect(search).toHaveValue('again');
  await page.keyboard.press('Escape');
  await expect(page.locator('.daybook-date')).toBeVisible();
  await page.getByRole('button', { name: 'Meetings', exact: true }).click();
  await expect(trigger).toHaveCount(0);
  await page.getByRole('button', { name: 'Dictations', exact: true }).click();
  await expect(search).toBeHidden();
});

test('transient notices leave both dock actions uncovered', async ({ page }) => {
  for (const state of ['error', 'file-transcribing', 'file-stack']) {
    await page.goto(`/visual-fixtures.html?state=banners&banner=${state}`);
    const dock = page.locator('.home-talk');
    await expect(dock).toBeVisible();
    const notice = page.locator('.ui-notice').first();
    await expect(notice).toBeVisible();
    const bounds = (await notice.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual((await dock.boundingBox())!.y);
  }
});

test('pinning from the menu works without moving the timeline or copying the row', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=idle');
  const row = page.locator('.transcript-card').first();
  await row.hover();
  const before = await row.boundingBox();
  const more = row.getByRole('button', { name: 'More transcript actions' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Pin transcript', exact: true }).click();
  await expect(row.locator('.transcript-pin')).toBeVisible();
  await expect(row).toHaveAttribute('data-copied', 'false');
  expect(await row.boundingBox()).toEqual(before);
  await more.click();
  await page.getByRole('menuitem', { name: 'Unpin transcript' }).click();
  await expect(row.locator('.transcript-pin')).toHaveCount(0);
});

test('the title bar, dock and empty meeting use one unbroken wave', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=idle');
  const brand = page.locator('.home-brand .murmur-wave path');
  const path = (await brand.getAttribute('d'))!;
  expect(path).toMatch(/^M[^M]+$/);
  await expect(page.locator('.home-talk .murmur-wave path')).toHaveAttribute('d', path);
  const dictate = page.getByTestId('home-record-button');
  await expect(dictate).toHaveCSS('box-shadow', 'none');
  await expect(dictate).toHaveCSS('height', '44px');
  await page.goto('/visual-fixtures.html?state=meetings-empty');
  await expect(page.locator('.meetings-first-meeting .murmur-wave path')).toHaveAttribute('d', path);
  const start = page.getByRole('button', { name: 'Start meeting', exact: true });
  await expect(start).toHaveCSS('box-shadow', 'none');
  await expect(start).toHaveCSS('background-image', 'none');
  await expect(start).toHaveCSS('height', '40px');
});

test('dock switches the saved input and returns keyboard focus without starting a recording', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow');
  const trigger = page.getByRole('button', { name: 'Choose microphone' });
  const external = page.getByRole('menuitemradio', { name: 'Anker USB Microphone' });
  const follow = page.getByRole('menuitemradio', { name: /Follow macOS default/ });
  await trigger.click();
  await expect(follow).toHaveAttribute('aria-checked', 'true');
  await external.click();
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('home-record-button')).toContainText('Dictate');
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('dictation-settings')!));
  await expect.poll(stored).toMatchObject({ microphone: 'fixture-anker', smartAutoMicrophoneEnabled: false });
  await expect(page.locator('html')).not.toHaveAttribute('data-audio-cancelled', 'true');
  await trigger.press('Space');
  await expect(external).toHaveAttribute('aria-checked', 'true');
  await follow.click();
  await expect.poll(stored).toMatchObject({ microphone: 'system_default' });
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Microphone settings…' }).click();
  await expect(page.getByRole('button', { name: /^Microphone input/ })).toBeVisible();
});

test('dock locks input changes during capture and keeps import available', async ({ page }) => {
  for (const state of ['recording', 'processing', 'update-recovering']) {
    await page.goto('/visual-fixtures.html?state=' + state);
    await expect(page.getByRole('button', { name: 'Choose microphone' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Import audio' })).toBeEnabled();
  }
});

test('returning to Smart Auto unpins the device and preserves prior approvals and probe consent', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow&dockSmartAuto=1');
  const trigger = page.getByRole('button', { name: 'Choose microphone' });
  const smart = page.getByRole('menuitemradio', { name: 'Smart Auto' });
  await trigger.click();
  await expect(smart).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'Anker USB Microphone' }).click();
  await trigger.click();
  await expect(smart).toHaveAttribute('aria-checked', 'false');
  await smart.click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('dictation-settings')!))).toMatchObject({
    microphone: 'system_default', smartAutoMicrophoneEnabled: true, smartAutoProbeEnabled: true,
    smartAutoApprovedDeviceIds: ['fixture-built-in'], smartAutoPreferredDeviceIds: ['fixture-built-in'],
  });
});

test('app shortcuts dismiss the dock menu when another surface takes focus', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow');
  const trigger = page.getByRole('button', { name: 'Choose microphone' });
  const menu = page.getByRole('menu');
  for (const shortcut of ['Meta+Comma', 'Meta+k']) {
    await trigger.press('ArrowDown');
    await expect(menu).toBeVisible();
    await page.keyboard.press(shortcut);
    await expect(menu).toHaveCount(0);
    if (shortcut === 'Meta+Comma') {
      const search = page.getByRole('searchbox', { name: 'Search all settings' });
      await search.click();
      await expect(search).toBeFocused();
      await page.getByRole('button', { name: 'Done', exact: true }).click();
    } else {
      await expect(page.getByRole('combobox', { name: 'Command' })).toBeFocused();
      await page.keyboard.press('Escape');
    }
    await expect(trigger).toBeEnabled();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toHaveCount(0);
  }
});

test('reselecting Smart Auto clears a stale manual pin during idle microphone standby', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=trash-flow&dockSmartAuto=pinned&dockStandby=1');
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('dictation-settings')!));
  await page.getByRole('button', { name: 'Choose microphone' }).click();
  const smart = page.getByRole('menuitemradio', { name: 'Smart Auto' });
  await expect(smart).toHaveAttribute('aria-checked', 'true');
  expect(await stored()).toMatchObject({ microphone: 'fixture-anker' });
  await smart.click();
  await expect.poll(stored).toMatchObject({
    microphone: 'system_default', smartAutoMicrophoneEnabled: true, smartAutoProbeEnabled: true,
    smartAutoApprovedDeviceIds: ['fixture-built-in'], smartAutoPreferredDeviceIds: ['fixture-built-in'],
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-audio-cancelled', 'true');
});
