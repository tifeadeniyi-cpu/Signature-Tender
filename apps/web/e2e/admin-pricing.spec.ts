import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

test('founder edits a price in the workbook, releases it, and sees it in the history', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const email = await signUpWithWorkspace(page, 'Price Founder', 'Price Studio');
  const sql = postgres(
    process.env.TEST_DATABASE_URL_OWNER ??
      'postgres://st_owner:st_owner@localhost:5432/signature_tender_test',
    { max: 1, onnotice: () => {} },
  );
  try {
    await sql`insert into platform_admins (user_id, note, role) select id, 'e2e', 'founder' from "user" where email = ${email}`;
    await sql`update "user" set two_factor_enabled = true where email = ${email}`;
    // A market used only here, so the public pages other tests check never change.
    await sql`insert into pricing_markets (country_code, name, currency, status)
      values ('WS', 'Samoa', 'WST', 'pending_verification')
      on conflict (country_code) do update set status = 'pending_verification'`;

    await page.goto('/admin/pricing');
    await expect(page.getByRole('heading', { name: 'Global Pricing' })).toBeVisible();
    await page.getByLabel('Search').fill('Samoa');
    await page.getByRole('button', { name: 'Change Per request for Samoa' }).click();
    await page.getByLabel('Price (WST)').fill('5.5');
    await page.getByLabel('Reason for the change').fill('e2e local price');
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await expect(page.getByText('Saved as a draft')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change Per request for Samoa' })).toContainText(
      '5.50',
    );

    await page.getByRole('checkbox', { name: 'Select Samoa' }).check();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Release their changes' }).click();
    await expect(page.getByText(/1 price released/)).toBeVisible();

    // Opening a non-dollar market for checkout waits for local-currency checkout.
    await page.getByLabel('Set market status').selectOption('checkout_enabled');
    await page.getByLabel('Reason', { exact: true }).fill('try to open');
    await page.getByRole('button', { name: 'Apply status' }).click();
    await expect(page.getByText(/Local-currency checkout is not switched on yet/)).toBeVisible();

    // One step: change a price and release it from the pop-up.
    await page.getByRole('button', { name: 'Change Per request for Samoa' }).click();
    await page.getByLabel('Price (WST)').fill('6');
    await page.getByLabel('Reason for the change').fill('e2e release now');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Save and release now' }).click();
    await expect(page.getByText('Price changed. New purchases use it now.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change Per request for Samoa' })).toContainText(
      '6.00',
    );

    await page.goto('/admin/pricing?tab=history');
    await expect(page.getByRole('cell', { name: 'e2e local price' }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Released' }).first()).toBeVisible();
  } finally {
    await sql`delete from platform_admins where user_id in (select id from "user" where email = ${email})`;
    await sql.end();
  }
});
