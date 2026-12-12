import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

test('founder: Global Pricing & Markets drafts, previews and the Sales & Usage Ledger', async ({
  page,
}) => {
  test.setTimeout(180_000);
  page.on('dialog', (d) => void d.accept());
  const email = await signUpWithWorkspace(page, 'Market Founder', 'Market Studio');
  const sql = postgres(
    process.env.TEST_DATABASE_URL_OWNER ??
      'postgres://st_owner:st_owner@localhost:5432/signature_tender_test',
    { max: 1, onnotice: () => {} },
  );
  try {
    await sql`insert into platform_admins (user_id, note, role) select id, 'e2e', 'founder' from "user" where email = ${email}`;
    await sql`update "user" set two_factor_enabled = true where email = ${email}`;

    await page.goto('/admin/pricing-markets');
    await expect(page.getByRole('heading', { name: 'Global Pricing & Markets' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('cell', { name: '100 Credits = $1.00' })).toBeVisible();
    for (const t of [
      'Credit Conversion',
      'Credit Packages',
      'Service Pricing',
      'Usage-Based Pricing',
      'Market & Currency Pricing',
      'Promotional Rewards',
      'Pricing History',
    ])
      await expect(
        page.getByRole('navigation', { name: 'Pricing sections' }).getByRole('link', { name: t }),
      ).toBeVisible();

    // A service price draft changes nothing until published; preview shows the change.
    await page.goto('/admin/pricing-markets?tab=services');
    await page.getByRole('button', { name: 'Edit prices (start a draft)' }).click();
    await expect(page.getByText('Draft open')).toBeVisible({ timeout: 30_000 });
    await page.getByLabel('Compress PDF credits', { exact: true }).fill('200');
    await page.getByRole('button', { name: 'Save draft and preview' }).click();
    await expect(page.getByTestId('price-preview')).toContainText(
      'Compress PDF: credits 100 → 200',
      {
        timeout: 30_000,
      },
    );
    // A minimum charge above a service's price blocks publishing.
    await page.getByLabel('Minimum charge per operation (USD)').fill('2.00');
    await page.getByRole('button', { name: 'Save draft and preview' }).click();
    await expect(page.getByTestId('price-preview')).toContainText(
      'Merge PDF: 100 credits is $1.00, below the $2.00 minimum charge.',
      { timeout: 30_000 },
    );
    await page.getByRole('button', { name: 'Publish pricing' }).click();
    await expect(page.getByText(/below the \$2\.00 minimum charge/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Discard draft' }).click();
    await expect(page.getByRole('button', { name: 'Edit prices (start a draft)' })).toBeVisible({
      timeout: 30_000,
    });

    // Plan credits and signing rewards approved at 1 credit = $1 (founder decision 2026-12-12).
    await page.goto('/admin/pricing-markets?tab=rewards');
    await expect(page.getByText('Approved at this rate').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Approved at this rate')).toHaveCount(2);

    // Tax at checkout stays off until Stripe Tax is active on the account.
    await page.goto('/admin/pricing-markets?tab=markets');
    await expect(page.getByRole('heading', { name: 'Tax at checkout (Stripe Tax)' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('stripe-tax-status')).not.toHaveText('Active');

    await page.goto('/admin/sales-ledger');
    await expect(page.getByRole('heading', { name: 'Sales & Usage Ledger' })).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await sql.end();
  }
});
