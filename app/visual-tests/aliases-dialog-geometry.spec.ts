import { expect, test, type Page } from '@playwright/test';

async function sheetTop(page: Page): Promise<number> {
  return (await page.locator('.settings-editor-sheet').boundingBox())!.y;
}

test.describe('Aliases editor sheet', () => {
  test('stays anchored while validation, the test panel, and its result change its height', async ({ page }) => {
    await page.goto('/visual-fixtures.html?state=settings-copy&page=text&editor=aliases&appearance=light');
    const sheet = page.locator('.settings-editor-sheet');
    await expect(sheet.locator('h2')).toHaveText('Aliases');
    const top = await sheetTop(page);
    const startHeight = (await sheet.boundingBox())!.height;

    await page.getByRole('button', { name: '+ Add spelling' }).click();
    const rows = page.locator('[aria-label="Saved spellings"] > div');
    const newRow = rows.last();
    const hears = newRow.getByRole('textbox').first();
    await hears.click();
    await hears.pressSequentially('mermer');
    // No error on the first keystrokes of a new row.
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await sheetTop(page)).toBe(top);

    // Leaving the row reveals the error; the sheet grows but its top stays put.
    await page.getByRole('button', { name: 'Test a phrase' }).click();
    await expect(page.getByRole('alert')).toHaveText('Every enabled vocabulary entry needs a written form.');
    expect(await sheetTop(page)).toBe(top);
    expect((await sheet.boundingBox())!.height).toBeGreaterThan(startHeight);

    await newRow.getByRole('textbox').nth(1).fill('Murmurline');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await sheetTop(page)).toBe(top);

    await page.getByRole('textbox', { name: 'Alias preview input' }).fill('I like mermer');
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(page.locator('output[aria-label="Alias preview output"]')).toBeVisible();
    expect(await sheetTop(page)).toBe(top);

    await page.getByRole('textbox', { name: 'Alias preview input' }).fill('I like mermers');
    await expect(page.locator('output[aria-label="Alias preview output"]')).toHaveCount(0);
    expect(await sheetTop(page)).toBe(top);
  });
});
