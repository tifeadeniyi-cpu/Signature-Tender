import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

// Billing & Credits redesign. Payments go through the local Stripe stand-in, which sends signed
// webhooks; credits are added only when the webhook confirms.
const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });

test.beforeAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'test', 'staging']} where key = 'app_v2_enabled'`;
  await sql`update feature_flags set enabled = true where key = 'payments'`;
});
test.afterAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql`update feature_flags set enabled = false where key = 'payments'`;
  await sql.end();
});

test('individual: rate, purchase confirmed by webhook, history; organization: allocation', async ({
  page,
}) => {
  test.setTimeout(420_000);
  page.on('dialog', (d) => void d.accept());
  await signUpWithWorkspace(page, 'Jordan Ellis', 'Ellis Personal');
  await page.goto('/app/billing');
  await expect(page.getByRole('heading', { name: 'Billing & Credits', level: 1 })).toBeVisible({
    timeout: 90_000,
  });
  await expect(
    page.getByText('Manage your subscription, credits, purchases, and billing history.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your Credit Balance' })).toBeVisible();
  await expect(page.getByTestId('credit-balance')).toContainText('0 Credits');
  await expect(page.getByRole('heading', { name: 'Credit Conversion Rate' })).toBeVisible();
  await expect(page.getByText('100 Credits = $1.00').first()).toBeVisible();
  await expect(page.getByText('Pay Per Use').first()).toBeVisible();
  await expect(page.getByText('No credit usage recorded for this period.')).toBeVisible();
  await expect(page.getByText(/Most Popular|Save \d+%|Best Savings/)).toHaveCount(0);

  // The $10 preset is selected first; a custom amount below $5 is refused; buy $50.
  const panel = page.getByRole('region', { name: 'Purchase Credits' });
  await page.waitForLoadState('networkidle');
  await expect(panel.getByTestId('credits-to-receive')).toContainText('1,000');
  await panel.getByTestId('preset-custom').click();
  await panel.getByLabel('Custom purchase amount').fill('4');
  await expect(panel.getByText('Minimum credit purchase is $5.00 USD.')).toBeVisible();
  await expect(panel.getByRole('button', { name: /Continue to Secure Checkout/ })).toBeDisabled();
  await panel.getByTestId('preset-5000').click();
  await expect(panel.getByTestId('total-due')).toContainText('$50.00');
  await panel.getByRole('button', { name: /Continue to Secure Checkout/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Test checkout (local Stripe stand-in)' }),
  ).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Payment confirmed' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('New balance')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/5,000 Document Credits have been added/)).toBeVisible();

  await page.goto('/app/billing');
  await expect(page.getByTestId('credit-balance')).toContainText('5,000 Credits', {
    timeout: 60_000,
  });
  await page.getByRole('link', { name: 'Credit History' }).click();
  const row = page.getByRole('row', { name: /Credit Purchase/ });
  await expect(row).toContainText('+5,000');
  await expect(row).toContainText('$50.00');
  await expect(page.getByRole('row', { name: /Credit Purchase/ })).toHaveCount(1);

  // Billing settings: switch this account to the organization layout.
  await page.getByRole('link', { name: 'Billing Settings' }).click();
  await page.getByLabel('Billing name').fill('Ellis Studio LLC');
  await page.locator('select[name="accountType"]').selectOption('organization');
  await page.getByRole('button', { name: 'Save billing settings' }).click();
  await expect(page.getByText('Billing settings saved.')).toBeVisible({ timeout: 60_000 });

  await page.goto('/app/billing');
  await expect(page.getByRole('heading', { name: 'Organization Credit Balance' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('heading', { name: 'This Month at a Glance' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Team Credit Allocation' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Purchase Additional Credits' })).toBeVisible();
  for (const t of ['Credits & Allocation', 'Usage & Reports', 'Members', 'Transactions'])
    await expect(
      page.getByRole('navigation', { name: 'Billing sections' }).getByRole('link', { name: t }),
    ).toBeVisible();

  // Allocation: a fixed limit for the owner, without creating credits.
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Manage Allocation' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Manage Credit Allocation' });
  await dlg.getByLabel(/Allocation type for/).selectOption('fixed');
  await dlg.getByLabel(/Credit limit for/).fill('2000');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg.getByText(/Allocation saved: 2,000 credits/)).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press('Escape');
  await page.goto('/app/billing');
  await expect(page.getByTestId('credit-balance')).toContainText('5,000 Credits', {
    timeout: 60_000,
  });
  await page.getByRole('link', { name: 'Transactions' }).click();
  await expect(page.getByRole('row', { name: /Allocation Adjustment/ })).toBeVisible();

  // Mobile: the balance stays first and the billing content does not scroll sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/billing');
  await expect(page.getByTestId('credit-balance')).toBeVisible({ timeout: 60_000 });
  const wide = await page.evaluate(() => {
    const main = document.querySelector('main')!;
    const edge = main.getBoundingClientRect().right + 1;
    return [...main.querySelectorAll('*')]
      .filter(
        (e) => !e.closest('.overflow-x-auto, dialog') && e.getBoundingClientRect().right > edge,
      )
      .map((e) => `${e.tagName}.${(e as HTMLElement).className.toString().slice(0, 60)}`)
      .slice(0, 5);
  });
  expect(wide).toEqual([]);
});
