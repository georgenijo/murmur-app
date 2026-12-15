import { expect, test, type Locator } from '@playwright/test';

// Every "more of this" or inline follow-up action (Show all, Copy what was
// heard, Show N older, Show older meetings) is the same quiet accent text:
// no fill, no border, caption size. Before, History alone had a grey chip,
// a grey hover pill and blue links for the same job.
async function paint(locator: Locator) {
  return locator.evaluate((node) => {
    const style = getComputedStyle(node);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--murmur-primary').trim();
    const probe = document.createElement('span');
    probe.style.color = accent;
    document.body.append(probe);
    const accentColor = getComputedStyle(probe).color;
    probe.remove();
    return {
      background: style.backgroundColor,
      border: style.borderTopWidth,
      color: style.color === accentColor,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      height: node.getBoundingClientRect().height,
    };
  });
}

test('History text actions share one quiet style', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-04T20:00:00Z'));
  await page.goto('/visual-fixtures.html?state=home-history-changes&appearance=light');

  const card = page.locator('[data-testid="transcript-card"]').filter({ hasText: 'History owns the window' });
  await card.hover();
  await card.getByRole('button', { name: 'More transcript actions' }).click();
  await page.getByRole('menuitem', { name: 'Show what changed' }).click();
  const copyHeard = card.getByRole('button', { name: 'Copy what was heard' });
  await expect(copyHeard).toBeVisible();
  const reference = await paint(copyHeard);
  expect(reference).toMatchObject({ background: 'rgba(0, 0, 0, 0)', border: '0px', color: true });
  // Compact, but still a comfortable pointer target on macOS.
  expect(reference.height).toBeGreaterThanOrEqual(16);

  await page.getByRole('button', { name: 'Search transcripts' }).click();
  await page.getByRole('searchbox', { name: 'Search transcripts' }).fill('zzzz-no-such-transcript');
  const showAll = page.getByRole('button', { name: 'Show all' }).last();
  await expect(showAll).toBeVisible();
  expect(await paint(showAll)).toEqual(reference);
});
