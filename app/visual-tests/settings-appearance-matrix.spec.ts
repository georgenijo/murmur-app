import { expect, test } from '@playwright/test';
import { compact } from './surface-matrix';

// Theme editor pinned footer visibility is theme-independent;
// verify pinned actions at the tighter compact viewport height.
test.use({ viewport: compact, colorScheme: 'light' });

test('Live theme editor pins real actions and restores Create theme focus', async ({ page }) => {
  await page.goto('/visual-fixtures.html?state=settings-appearance&appearance=light');
  await page.getByRole('button', { name: 'Create theme', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create theme', exact: true });
  for (const name of ['Reset to Sonic', 'Export', 'Done']) {
    const action = dialog.getByRole('button', { name, exact: true });
    await expect(action).toBeInViewport({ ratio: 1 });
    const box = (await action.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(compact.height);
  }
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  const contrast = dialog.getByRole('slider', { name: 'Contrast', exact: true });
  await contrast.focus();
  await expect(contrast).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Create theme', exact: true })).toBeFocused();
});
