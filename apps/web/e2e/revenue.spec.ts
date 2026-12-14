import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';
import { seedRevenueFixtures } from './revenue-fixtures';

/**
 * Founder Admin, Transactions & Revenue. Fictional data only (revenue-fixtures.ts); Stripe is the
 * local stand-in (stripe-stub.mjs), which answers refunds and sends the signed webhook back.
 * The shared test database also holds other tests' payments, so checks are scoped to the
 * fixture organizations by their references.
 */

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ?? 'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });
const ref = (id: string) => `TRX-${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
const orgRef = (id: string) => sql<{ r: string }[]>`select 'ORG-' || upper(left(md5(${id}), 8)) as r`.then((r) => r[0]!.r);

let fx: Awaited<ReturnType<typeof seedRevenueFixtures>>;
test.beforeAll(async () => {
  fx = await seedRevenueFixtures(sql);
});
test.afterAll(async () => {
  await sql.end();
});

async function staff(page: import('@playwright/test').Page, role: string | null) {
  const email = await signUpWithWorkspace(page, 'Fin Staff', 'Finance Desk');
  await sql`insert into platform_admins (user_id, note, role) select id, 'e2e revenue', ${role} from "user" where email = ${email}`;
  await sql`update "user" set two_factor_enabled = true where email = ${email}`;
  return email;
}

test('founder: tabs, scoped transactions, no personal data, export', async ({ page }) => {
  await staff(page, 'founder');
  await page.goto('/admin/revenue');
  await expect(page.getByRole('heading', { name: 'Transactions & Revenue' })).toBeVisible();
  for (const t of ['Overview', 'Transactions', 'Subscriptions', 'Credits', 'Refunds & Disputes', 'Revenue Analytics'])
    await expect(page.getByRole('navigation', { name: 'Transactions & Revenue sections' }).getByRole('link', { name: t })).toBeVisible();

  const b = await orgRef(fx.workspaces[1]!);
  await page.goto(`/admin/revenue?tab=transactions&range=90d&q=${b}`);
  await expect(page.getByText(ref(fx.payments.p2)).first()).toBeVisible();
  await expect(page.getByText(ref(fx.payments.p4)).first()).toBeVisible();
  await expect(page.getByText(ref(fx.payments.p1))).toHaveCount(0);
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/@fixture\.test|Fixture Buyer|4242 4242/);

  // Drawer with the five tabs.
  await page.getByRole('link', { name: ref(fx.payments.p2) }).first().click();
  const drawer = page.getByRole('dialog');
  for (const t of ['Overview', 'Payment Details', 'Related Items', 'Refunds & Disputes', 'Activity / Audit'])
    await expect(drawer.getByRole('link', { name: t, exact: true })).toBeVisible();

  const res = await page.request.get(`/admin/revenue/export?tab=transactions&range=90d&q=${b}`);
  expect(res.status()).toBe(200);
  const csv = await res.text();
  expect(csv).toContain(ref(fx.payments.p2));
  expect(csv).not.toContain('@');
  const audit = await sql`select 1 from audit_events where action = 'admin.report_exported' and target_id = 'revenue_transactions'`;
  expect(audit.length).toBeGreaterThan(0);
});

test('founder: refund through Stripe, credits reversed, sealed log entry', async ({ page }) => {
  await staff(page, 'founder');
  const p1 = fx.payments.p1;
  const [{ bal } = { bal: 0 }] = await sql<{ bal: number }[]>`
    select coalesce(sum(delta), 0)::int as bal from credit_ledger where workspace_id = ${fx.workspaces[0]!} and bucket = 'purchased'`;
  const expected = Math.min(5, Math.max(0, bal));
  await page.goto(`/admin/revenue/refund?txn=${p1}`);
  await expect(page.getByText('Recent sign-in confirmed')).toBeVisible();
  await page.getByLabel(/Refund amount/).fill('12.99');
  await page.getByLabel('Reason').selectOption('customer_request');
  await page.getByLabel('Note for the audit record').fill('Wrong pack bought; approved in e2e.');
  await expect(page.getByText(new RegExp(`Removes ${expected} unused credit`))).toBeVisible();
  await page.getByLabel(/I confirm a refund/).check();
  await page.getByRole('button', { name: 'Refund through Stripe' }).click();
  await expect(page.getByText(/Completed \(confirmed by Stripe/)).toBeVisible({ timeout: 15_000 });

  await expect
    .poll(async () => (await sql<{ status: string }[]>`select status from payments where id = ${p1}`)[0]?.status, { timeout: 15_000 })
    .toBe('refunded');
  const [r] = await sql`select status, origin, amount_cents from payment_refunds where payment_id = ${p1}`;
  expect(r).toMatchObject({ status: 'succeeded', origin: 'admin', amount_cents: 1299 });
  const [rev] = await sql<{ n: number }[]>`select coalesce(-sum(delta), 0)::int as n from credit_ledger where payment_id = ${p1} and entry_type = 'reversal'`;
  expect(rev!.n).toBe(expected);
  const [a] = await sql<{ ok: boolean; reason: string }[]>`
    select hash = st_revenue_action_hash(a) and length(prev_hash) > 0 as ok, reason
    from revenue_admin_actions a where sale_id = ${p1} and action = 'refund_requested'`;
  expect(a).toMatchObject({ ok: true });
  expect(a!.reason).toContain('Wrong pack bought');
  // The log cannot be edited, even by the database owner.
  await expect(sql`update revenue_admin_actions set reason = 'changed' where sale_id = ${p1}`).rejects.toThrow(/append-only/);

  // A disputed payment cannot be refunded from here.
  await page.goto(`/admin/revenue/refund?txn=${fx.payments.p5}`);
  await expect(page.getByText('This transaction cannot be refunded here.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refund through Stripe' })).toHaveCount(0);
});

test('money actions need a recent sign-in; credit deductions never go below zero', async ({ page }) => {
  const email = await staff(page, 'founder');
  const a = await orgRef(fx.workspaces[0]!);
  await page.goto(`/admin/revenue/credit-adjustment?org=${a}`);
  await page.getByLabel('Type').selectOption('admin_grant');
  await page.getByLabel('Credits').fill('2');
  await page.getByLabel('Reason for the audit record').fill('Goodwill credits for e2e.');
  await page.getByRole('button', { name: 'Add credits' }).click();
  await expect(page.getByText(/Added 2 credits for ORG-/)).toBeVisible();

  await page.reload();
  await page.getByLabel('Type').selectOption('admin_deduction');
  await page.getByLabel('Credits').fill('999');
  await expect(page.getByText(/not allowed: a balance cannot go below zero/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove credits' })).toBeDisabled();

  await sql`update session set created_at = now() - interval '1 hour'
            where user_id = (select id from "user" where email = ${email})`;
  await page.goto(`/admin/revenue/refund?txn=${fx.payments.p3}`);
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refund through Stripe' })).toBeDisabled();
});

test('analysts see totals only; finance details stay on the server', async ({ page }) => {
  await staff(page, 'analyst');
  await page.goto('/admin/revenue');
  await expect(page.getByRole('heading', { name: 'Transactions & Revenue' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Transactions & Revenue sections' }).getByRole('link', { name: 'Transactions' })).toHaveCount(0);
  expect((await page.goto('/admin/revenue?tab=transactions'))?.status()).toBe(404);
  expect((await page.goto(`/admin/revenue/refund?txn=${fx.payments.p1}`))?.status()).toBe(404);
  expect((await page.request.get('/admin/revenue/export?tab=transactions')).status()).toBe(404);
  expect((await page.goto('/admin/revenue/credit-adjustment'))?.status()).toBe(404);
});

test('reconciliation raises de-duplicated alerts that staff can resolve', async ({ page }) => {
  await staff(page, 'founder');
  await page.goto('/admin/revenue/alerts');
  await page.getByRole('button', { name: 'Run reconciliation now' }).click();
  await expect(page.getByText(/Reconciliation finished/)).toBeVisible({ timeout: 30_000 });
  const count = async () =>
    (await sql<{ n: number }[]>`select count(*)::int as n from revenue_alerts where status in ('open','acknowledged')`)[0]!.n;
  const before = await count();
  await page.getByRole('button', { name: 'Run reconciliation now' }).click();
  await expect(page.getByText(/Reconciliation finished/)).toBeVisible({ timeout: 30_000 });
  expect(await count()).toBe(before);
  await expect(page.getByText('Intact at last check')).toBeVisible();
});
