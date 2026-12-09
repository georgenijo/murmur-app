import { expect, test, type Locator, type Page } from '@playwright/test';

async function open(page: Page, state: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/visual-fixtures.html?state=${state}`);
  await expect(page.locator('[data-visual-ready=true]')).toBeVisible();
}

async function tabThrough(page: Page, stops: Locator[]) {
  for (const stop of stops) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
}

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

function mainNavigation(page: Page) {
  return [
    ...['Collapse sidebar', 'Open customization and settings', 'Home', 'Notetaker', 'Insights']
      .map(name => button(page, name)),
    page.getByRole('separator', { name: 'Sidebar width' }),
  ];
}

test('Home and History tab through the recording card, toolbar, and transcript actions', async ({ page }) => {
  await open(page, 'idle');
  const first = page.getByRole('article', { name: /^Transcription from / }).first();
  const toolbar = button(page, 'More history actions');
  await tabThrough(page, [
    ...mainNavigation(page), button(page, /^Click to start dictating/), button(page, 'View insights'),
    toolbar, page.getByRole('searchbox', { name: 'Search transcripts' }),
    button(page, 'Filter transcripts'), first, button(first, 'Copy transcript'), button(first, 'More transcript actions'),
  ]);
  // Murmur reserves Return for the pane's default action; Space activates controls.
  await page.keyboard.press('Space');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button(first, 'More transcript actions')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('article', { name: /^Transcription from / }).nth(1)).toBeFocused();
});

test('Notetaker tabs from saved meetings to review controls and dismisses the speaker popover', async ({ page }) => {
  await open(page, 'meetings-list');
  const meeting = page.locator('.meetings-row').first();
  await tabThrough(page, [
    ...mainNavigation(page), button(page, 'Start meeting'), button(page, 'More meeting history actions'),
    page.getByRole('searchbox', { name: 'Search meetings' }), meeting,
  ]);
  await page.keyboard.press('Space');
  await expect(meeting).toHaveAttribute('aria-current', 'true');
  const review = page.getByRole('region', { name: 'Meeting detail', exact: true });
  const name = button(review, /^Name Meeting ·/);
  const speakers = review.locator('summary').filter({ hasText: /^Speakers:/ });
  await tabThrough(page, [
    name, button(review, 'Copy transcript'), button(review, 'Export'), button(review, 'More meeting actions'), speakers,
  ]);
  await page.keyboard.press('Space');
  await tabThrough(page, [review.getByRole('textbox', { name: 'Me speaker label' })]);
  await page.keyboard.press('Escape');
  await expect(speakers).toBeFocused();
  await expect(review.getByRole('textbox', { name: 'Me speaker label' })).toHaveCount(0);
  await name.focus();
  await page.keyboard.press('Space');
  await expect(review.getByRole('textbox', { name: 'Meeting title' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(name).toBeFocused();
});

test('Insights gives each chart one tab stop and allows arrow navigation within the chart', async ({ page }) => {
  await open(page, 'insights');
  const bars = page.locator('[data-plot="bars"] button');
  const calendar = page.getByRole('group', { name: 'Words per day heatmap' }).getByRole('button');
  await tabThrough(page, [
    ...mainNavigation(page), button(page, 'Back to Home'), page.getByRole('combobox', { name: 'Daily word goal' }),
    button(page, 'Words'), button(page, 'Speed'), bars.first(),
  ]);
  await page.keyboard.press('ArrowRight');
  await expect(bars.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(bars.last()).toBeFocused();
  await tabThrough(page, [calendar.first()]);
  await page.keyboard.press('ArrowRight');
  await expect(calendar.nth(7)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(calendar.nth(7)).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(calendar.nth(7)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(bars.last()).toBeFocused();
});

const settingsNav = [
  'General', 'Recording', 'Customize', 'Delivery', 'Meetings', 'Text & vocabulary',
  'AI & models', 'Appearance', 'Performance Lab', 'Diagnostics',
];

test('Settings tabs from search and navigation through Recording controls, Picker Escape restores focus', async ({ page }) => {
  await open(page, 'settings-folding&page=recording');
  const mic = button(page, /^Microphone input /);
  const search = page.getByRole('searchbox', { name: 'Search all settings' });
  await tabThrough(page, [
    button(page, 'Done'), search, ...settingsNav.map(name => button(page, name)), mic,
  ]);
  await page.keyboard.press('Space');
  await expect(page.getByRole('dialog', { name: 'Choose microphone mode' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Choose microphone mode' })).toHaveCount(0);
  await expect(mic).toBeFocused();
  await tabThrough(page, [
    page.getByRole('slider', { name: 'Sensitivity' }), page.getByRole('switch', { name: 'Mute speakers while dictating' }),
    button(page, 'Hold down'), button(page, 'Double-tap'), button(page, 'Both'),
    page.getByRole('switch', { name: 'Different key when the lid is closed' }), button(page, /^Hold key: /), button(page, 'Off'),
    button(page, '1.5s'), button(page, '2.5s'), button(page, '4s'), button(page, /^Advanced/),
  ]);
});

test('Settings editor wraps forward and back and restores focus on Escape', async ({ page }) => {
  await open(page, 'settings-folding&page=text');
  const opener = button(page.locator('main'), /^Aliases Map/);
  await opener.focus();
  await page.keyboard.press('Space');
  const dialog = page.getByRole('dialog', { name: 'Aliases', exact: true });
  const close = button(dialog, 'Close editor');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(close).not.toBeFocused();
  expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('Appearance import menu opens by arrow, navigates items, and returns focus on Escape', async ({ page }) => {
  await open(page, 'settings-appearance');
  const trigger = button(page, 'Import theme');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'Import theme' });
  await expect(menu.getByRole('menuitem', { name: 'Import file' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: /Browse Open VSX/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('Theme removal starts on Cancel, contains Tab, and returns focus to the still-mounted actions trigger', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('murmur-theme-library', JSON.stringify({
    version: 1, revision: 1, themes: [{
      version: 1, id: 'synthetic-theme', label: 'Synthetic theme', modes: ['dark'],
      theme: { version: 1, presetId: 'custom', dark: { background: '#151923' } },
      source: { kind: 'local' },
    }],
  })));
  await open(page, 'settings-appearance');
  const actions = button(page, 'Theme actions for Synthetic theme');
  await actions.focus();
  await page.keyboard.press('Space');
  const remove = button(page, 'Remove Synthetic theme');
  await remove.focus();
  await page.keyboard.press('Space');
  const dialog = page.getByRole('dialog', { name: 'Remove Synthetic theme?' });
  const cancel = button(dialog, 'Cancel');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(button(dialog, 'Remove')).toBeFocused();
  await tabThrough(page, [cancel]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(actions).toBeFocused();
  await page.keyboard.press('Space');
  await remove.focus();
  await page.keyboard.press('Space');
  await tabThrough(page, [button(dialog, 'Remove')]);
  await page.keyboard.press('Space');
  await expect(actions).toHaveCount(0);
  await expect(button(page, 'Import theme')).toBeFocused();
});

test('Overlay quick controls are out of the collapsed Tab order and named when expanded', async ({ page }) => {
  await open(page, 'voice-island&placement=pill&variant=idle');
  await expect(page.locator('.overlay-dropdown')).toHaveAttribute('inert', '');
  await expect(page.getByRole('group', { name: 'Quick settings' })).toHaveCount(0);
  await open(page, 'voice-island&placement=pill&variant=expanded');
  const controls = page.getByRole('group', { name: 'Quick settings' });
  await tabThrough(page, [
    button(controls, 'Power — disable Murmur'), controls.getByRole('switch', { name: 'Auto-paste' }),
    button(controls, 'Open settings'),
  ]);
});
