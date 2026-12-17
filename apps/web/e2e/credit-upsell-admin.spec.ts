import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { signUpWithWorkspace } from './auth';

// Credit upsell at checkout, against the local Stripe stand-in (signed webhooks, no real money).
// Set UPSELL_SHOTS_DIR to save screenshots.
const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });
const FLAGS = ['payments', 'production_signing'];
const SHOTS = process.env.UPSELL_SHOTS_DIR;

test.beforeAll(async () => {
  await sql`update feature_flags set enabled = true where key in ${sql(FLAGS)}`;
});
test.afterAll(async () => {
  await sql`update feature_flags set enabled = false where key in ${sql(FLAGS)}`;
  await sql.end();
});

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function makePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText('Supplier Agreement', { x: 72, y: 700, size: 20, font });
  return Buffer.from(await doc.save());
}

/** Prepares a one-signer document and presses Send with no credits: it waits for payment. */
async function sendWithoutCredits(page: Page, signerEmail: string) {
  await page.goto('/app/documents/new');
  await page.getByLabel('PDF file').setInputFiles({
    name: 'Supplier.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf(),
  });
  await page.getByLabel('Document type').selectOption('agreement');
  await page.getByRole('button', { name: 'Upload and continue' }).click();
  await expect(page).toHaveURL(/signers$/);
  await page.getByLabel('Full name').first().fill('Sam Signer');
  await page.getByLabel('Email', { exact: true }).first().fill(signerEmail);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/fields$/);
  await page.getByRole('img', { name: 'Page 1 of 1' }).click({ position: { x: 200, y: 500 } });
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/review$/);
  await expect(page.getByText(/or buy credits in the same checkout/)).toBeVisible();
  await page.getByRole('checkbox', { name: /This document is not one of these/ }).check();
  await page.getByRole('button', { name: 'Send for signature' }).click();
  await expect(page.getByRole('heading', { name: 'Ready to Send Your Document?' })).toBeVisible();
}

test('Founder Admin shows credit upsell reporting without private details', async ({ page }) => {
  test.setTimeout(120_000);
  const email = await signUpWithWorkspace(page, 'Fay Founder', 'Founder Desk');
  await sendWithoutCredits(page, `upsell-admin-${Date.now()}@example.test`);
  await page.getByRole('radio', { name: /Add 5 credits/ }).check();
  await page.getByRole('button', { name: /Continue to secure checkout/ }).click();
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase Successful' })).toBeVisible();
  await sql`insert into platform_admins (user_id, note, role)
            select id, 'e2e', 'founder' from "user" where email = ${email}`;
  await sql`update "user" set two_factor_enabled = true where email = ${email}`;
  try {
    await page.goto('/admin/credits');
    await expect(page.getByRole('heading', { name: 'Credits & Upsell' })).toBeVisible();
    await expect(page.getByText('Additional credit purchases')).toBeVisible();
    await expect(page.getByText(/5 credits \(\d+\)/).first()).toBeVisible();
    await expect(page.getByText('Supplier')).toHaveCount(0);
    await expect(page.getByText('Sam Signer')).toHaveCount(0);
    await shot(page, '08-admin-credits');
  } finally {
    await sql`delete from platform_admins where user_id in (select id from "user" where email = ${email})`;
  }
});
