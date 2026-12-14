import { expect, test } from '@playwright/test';

test.describe('pricing country', () => {
  test('detects the country at the edge, lets the visitor change it, and returns to auto', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-vercel-ip-country': 'GB' } });
    const page = await ctx.newPage();
    await page.goto('/pricing');
    const select = page.getByLabel('Prices for');
    await expect(select).toHaveValue('auto');
    await expect(select.locator('option:checked')).toHaveText(
      'United Kingdom (detected automatically)',
    );
    // No approved UK prices yet, so the page says the prices are in dollars.
    await expect(page.getByText('Prices are in US dollars (USD).')).toBeVisible();
    await expect(page.getByText('$2.99').first()).toBeVisible();

    await select.selectOption('JP');
    await expect(select).toHaveValue('JP');
    await expect
      .poll(async () => (await ctx.cookies()).find((c) => c.name === 'st_country')?.value)
      .toBe('JP');
    await page.reload();
    await expect(page.getByLabel('Prices for')).toHaveValue('JP');

    await page.getByLabel('Prices for').selectOption('auto');
    await expect
      .poll(async () => (await ctx.cookies()).find((c) => c.name === 'st_country')?.value)
      .toBe('auto');
    await page.reload();
    await expect(page.getByLabel('Prices for').locator('option:checked')).toHaveText(
      'United Kingdom (detected automatically)',
    );
    await ctx.close();
  });

  test('a U.S. visitor sees no currency note', async ({ browser }) => {
    const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-vercel-ip-country': 'US' } });
    const page = await ctx.newPage();
    await page.goto('/pricing');
    await expect(page.getByText('Prices are in US dollars (USD).')).toHaveCount(0);
    await ctx.close();
  });
});
