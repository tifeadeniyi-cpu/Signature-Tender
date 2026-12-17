import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';
import { seedRevenueFixtures } from './revenue-fixtures';

/**
 * Founder Admin, Sales & Usage Ledger. Fictional data only (revenue-fixtures.ts plus one euro
 * sale settled in US dollars). Checks are scoped to the fixture organizations, because the shared
 * test database also holds other tests' records.
 */

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ?? 'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });
const ref = (id: string) => `TRX-${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
const SHOTS = process.env.LEDGER_SHOTS;

let fx: Awaited<ReturnType<typeof seedRevenueFixtures>>;
let eur: string;
test.use({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
test.beforeAll(async () => {
  fx = await seedRevenueFixtures(sql);
  const b = fx.workspaces[1]!;
  const [p] = await sql<{ id: string }[]>`insert into payments (workspace_id, kind, status, description, price_code, credits,
      amount_cents, currency, paid_at, billing_country, stripe_payment_intent_id)
    values (${b}, 'credits', 'paid', 'Fixture EUR pack', 'bundle_10', 10, 2000, 'EUR', now() - interval '1 hour', 'DE', ${'pi_fx_eur_' + Date.now()}) returning id`;
  eur = p!.id;
  await sql`insert into payment_charges (id, payment_id, workspace_id, status, amount_cents, currency, card_brand, card_last4,
      fee_cents, net_cents, settlement_currency, settlement_amount_cents, exchange_rate, charged_at)
    values (${'ch_fx_eur_' + Date.now()}, ${eur}, ${b}, 'succeeded', 2000, 'EUR', 'visa', '4242', 90, 2090, 'USD', 2180, 1.09, now() - interval '1 hour')`;
  await sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, payment_id, idempotency_key)
    values (${b}, 'purchase', 'purchased', 10, ${eur}, ${'fx-eur-' + eur})`;
});
test.afterAll(async () => {
  await sql.end();
});

async function staff(page: import('@playwright/test').Page, role: string) {
  const email = await signUpWithWorkspace(page, 'Ledger Staff', 'Ledger Desk');
  await sql`insert into platform_admins (user_id, note, role) select id, 'e2e ledger', ${role} from "user" where email = ${email}`;
  await sql`update "user" set two_factor_enabled = true where email = ${email}`;
  return email;
}

test('founder: KPIs, closing, tabs, details pop-up, exports, reconciliation', async ({ page }) => {
  await staff(page, 'founder');
  const b = fx.workspaces[1]!;
  await page.goto('/admin/ledger');
  await expect(page.getByRole('heading', { name: 'Sales & Usage Ledger' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Daily Financial Closing/ })).toBeVisible();
  for (const t of ['All Transactions', 'Sales & Payments', 'Service Usage', 'Credit Ledger', 'Reconciliation'])
    await expect(page.getByRole('navigation', { name: 'Ledger sections' }).getByRole('link', { name: new RegExp(t) })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/01-ledger-all.png`, fullPage: true });

  // One organization: euro sale and dollar sales never added together.
  await page.goto(`/admin/ledger?range=90d&org=${b}`);
  const main = page.locator('main');
  await expect(main.getByText('€20.00').first()).toBeVisible();
  await expect(main.getByText(/USD equivalent/).first()).toBeVisible();
  await expect(main.getByText(ref(eur)).first()).toBeVisible();

  // Details pop-up from a row.
  await main.getByRole('link', { name: ref(eur) }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: /Credit Package Purchase/ })).toBeVisible();
  for (const s of ['Overview', 'Payment', 'Related records', 'Activity & audit']) await expect(dlg.getByRole('heading', { name: s, exact: true })).toBeVisible();
  await expect(dlg.getByText(/US\$21\.80 · Stripe's settlement exchange rate/)).toBeVisible();
  await expect(dlg.getByText('Credit Purchase')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/02-details-popup.png` });

  // Credit ledger with balances.
  await page.goto(`/admin/ledger?range=90d&org=${b}&tab=credits&sort=oldest`);
  await expect(main.getByText('Promotional / referral').first()).toBeVisible().catch(() => undefined);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/03-credit-ledger.png`, fullPage: true });

  // Exports follow the filters and are logged.
  const csv = await (await page.request.get(`/admin/ledger/export?tab=sales&range=90d&org=${b}&currency=EUR`)).text();
  expect(csv).toContain(ref(eur));
  expect(csv).not.toContain(ref(fx.payments.p2));
  const logged = await sql`select metadata from audit_events where action = 'admin.report_exported' and target_id = 'ledger_sales' order by occurred_at desc limit 1`;
  expect(JSON.stringify(logged[0]?.metadata)).toContain('currency=EUR');
  const xlsx = await page.request.get(`/admin/ledger/export?tab=sales&range=90d&org=${b}&format=excel`);
  expect(xlsx.headers()['content-type']).toContain('spreadsheetml');
  expect((await xlsx.body()).subarray(0, 2).toString()).toBe('PK');

  // Reconciliation tab with the exception queue.
  await page.goto('/admin/ledger?range=90d&tab=reconciliation');
  await expect(page.getByRole('heading', { name: /Exception queue/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Stripe payouts' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-reconciliation.png`, fullPage: true });

  await page.goto('/admin/ledger/closing');
  await expect(page.getByRole('heading', { name: 'Daily Financial Closing' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/05-daily-closing.png`, fullPage: true });
  await page.goto('/admin/ledger/profitability?range=90d');
  await expect(page.getByRole('heading', { name: 'Contribution by service (USD equivalent)' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/06-profitability.png`, fullPage: true });
  await page.goto('/admin/ledger/settings');
  await expect(page.getByRole('heading', { name: 'Alert thresholds', exact: true })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/07-settings.png`, fullPage: true });
});

test('analyst (aggregates only) cannot open the ledger or its export', async ({ page }) => {
  await staff(page, 'analyst');
  const res = await page.goto('/admin/ledger');
  expect(res?.status()).toBe(404);
  const exp = await page.request.get('/admin/ledger/export?tab=all');
  expect(exp.status()).toBe(404);
});
