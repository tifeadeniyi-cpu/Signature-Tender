import { test, expect } from '@playwright/test';
import postgres from 'postgres';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';

/** The redesigned site is staging-only; these tests switch it on for the test environment. */
async function setV2(on: boolean) {
  const sql = postgres(OWNER, { max: 1 });
  await sql`update feature_flags set environments = ${on ? ['development', 'test', 'staging'] : ['development', 'staging']} where key = 'marketing_v2_enabled'`;
  await sql.end();
}

test.describe('redesigned homepage and pricing (staging flag)', () => {
  test.beforeAll(() => setV2(true));
  test.afterAll(() => setV2(false));

  test('homepage: hero, tools from the registry, labelled examples, FAQ', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('One Place');
    await expect(page.getByRole('link', { name: 'Start Free' })).toHaveAttribute(
      'href',
      '/sign-up',
    );
    await expect(page.getByRole('link', { name: 'See Pricing' })).toHaveAttribute(
      'href',
      '/pricing',
    );
    // Built tools open; unbuilt ones are marked and are not links.
    await expect(page.getByRole('link', { name: /Merge PDF/ }).first()).toHaveAttribute(
      'href',
      '/app/tools/merge',
    );
    await expect(page.getByRole('link', { name: /Fill Forms/ })).toHaveCount(0);
    await expect(
      page.getByText('Example reviews for the staging preview. Not real customers.'),
    ).toBeVisible();
    // FAQ opens.
    await page.getByText('Do recipients need to pay to sign documents?').click();
    await expect(
      page.getByText('Recipients sign from a secure email link without an account and never pay.'),
    ).toBeVisible();
    // Document Tools menu marks unbuilt tools.
    await page.getByRole('button', { name: 'Document Tools' }).click();
    await expect(
      page.locator('#nav-tools').getByRole('link', { name: 'Compress PDF' }),
    ).toBeVisible();
    await expect(page.locator('#nav-tools').getByText('Fill PDF Forms')).toBeVisible();
    await expect(
      page.locator('#nav-tools').getByRole('link', { name: 'Fill PDF Forms' }),
    ).toHaveCount(0);
  });

  test('pricing: live pay-per-use price, proposed credits not purchasable, tabs', async ({
    page,
  }) => {
    await page.goto('/pricing');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Flexible Ways to Pay' }),
    ).toBeVisible();
    await expect(page.getByText(/Staging preview: Document Credit packages/)).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Pricing sections' })
      .getByRole('link', { name: 'Document Credits' })
      .click();
    await expect(page).toHaveURL(/#credits$/);
    await page.getByRole('radio', { name: /^5,000 Credits/ }).click();
    await expect(page.getByRole('button', { name: 'Buy 5,000' })).toBeDisabled();
    await expect(
      page.getByText('Selected: 5,000 credits for $50.00.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose Team' })).toBeDisabled();
    await expect(page.getByText(/Save \d+%|Best Value/i)).toHaveCount(0);
  });
});
