import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { signUpWithWorkspace } from './auth';
import { latestMail } from './mail';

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

test('pay for the request and add 10 credits in one checkout', async ({ page }) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Uma Upsell', 'Upsell Supplies');
  const signer = `upsell-plus-${Date.now()}@example.test`;
  await sendWithoutCredits(page, signer);

  // Summary of the request, with the plain request as the default and no pack pre-selected.
  const summary = page.getByLabel('Signing request summary');
  await expect(summary.getByText('Signers')).toBeVisible();
  await expect(summary.getByText('$2.99')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Pay for this request/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'No additional credits' })).toBeChecked();
  await expect(page.getByText(/countdown|only \d+ left|expires in/i)).toHaveCount(0);
  await shot(page, '01-ready-to-send-default');

  await page.getByRole('radio', { name: /Add 10 credits/ }).check();
  await expect(page.getByText('Subtotal')).toBeVisible();
  await expect(page.getByText('$25.98').first()).toBeVisible();
  await expect(
    page.getByText(/you'll have 10 purchased credits for future documents/),
  ).toBeVisible();
  await shot(page, '02-request-plus-10');

  await page.getByRole('button', { name: /Continue to secure checkout · \$25\.98/ }).click();
  // Stripe receives two line items whose total matches what the customer saw.
  await expect(
    page.getByText('Signature Tender: signing request: 2.99', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Signature Tender: 10 signing credits: 22.99', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Total: 25.98 USD')).toBeVisible();
  await page.getByRole('button', { name: 'Pay' }).click();

  await expect(page.getByRole('heading', { name: 'Purchase Successful' })).toBeVisible();
  await expect(page.getByText('1 signing request + 10 credits')).toBeVisible();
  await expect(page.getByText('10 credits', { exact: true })).toBeVisible();
  await expect(page.getByText('$25.98')).toBeVisible();
  await shot(page, '03-purchase-successful');
  await latestMail(signer, 'Please sign');

  // One balance everywhere: header, Documents and Billing all say 10.
  await page.goto('/app/documents');
  await expect(page.getByLabel(/Signing credits: 10\./)).toBeVisible();
  await expect(page.getByText(/10 signing credits available/)).toBeVisible();
  await page.goto('/app/billing?tab=credits');
  const balance = page.locator('section', { hasText: 'Purchased credits' });
  await expect(balance.getByText('10', { exact: true })).toBeVisible();
});

test('buy a pack and use one credit now, without paying for the request separately', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Pia Pack', 'Pack Printing');
  const signer = `upsell-pack-${Date.now()}@example.test`;
  await sendWithoutCredits(page, signer);

  await page.getByRole('radio', { name: /Buy credits & use one now/ }).check();
  // The smallest pack is pre-selected, never the largest.
  await expect(page.getByRole('radio', { name: /^5 credits/ })).toBeChecked();
  await page.getByRole('radio', { name: /^10 credits/ }).check();
  await expect(
    page.getByText(
      /Your current request will use 1 of your 10 purchased credits\. You.ll have 9 remaining\./,
    ),
  ).toBeVisible();
  await expect(page.getByText('Best value')).toBeVisible();
  await shot(page, '04-pack-use-one-now');
  await page.getByRole('button', { name: /Continue to secure checkout · \$22\.99/ }).click();
  await expect(page.getByText('Signature Tender: 10 signing credits: 22.99 USD')).toBeVisible();
  await expect(page.getByText(/signing request: 2\.99/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Pay' }).click();

  await expect(page.getByRole('heading', { name: 'Purchase Successful' })).toBeVisible();
  await expect(page.getByText('9 credits')).toBeVisible();
  await latestMail(signer, 'Please sign');
  await page.getByRole('link', { name: 'View credits' }).click();
  await expect(page.getByLabel(/Signing credits: 9\./)).toBeVisible();
});

test('cancelling checkout keeps the document and lets the customer choose again', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Cal Cancel', 'Cancel Co');
  const signer = `upsell-cancel-${Date.now()}@example.test`;
  await sendWithoutCredits(page, signer);
  const docUrl = page.url();
  await page.getByRole('radio', { name: /Add 5 credits/ }).check();
  await page.getByRole('button', { name: /Continue to secure checkout/ }).click();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByText('Checkout was cancelled. You have not been charged.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ready to Send Your Document?' })).toBeVisible();
  // The prepared document is untouched: same document, signer still listed, nothing emailed.
  expect(page.url().split('?')[0]).toBe(docUrl.split('?')[0]);
  await expect(page.getByText('Sam Signer').first()).toBeVisible();
  await expect(latestMail(signer, 'Please sign', 1500)).rejects.toThrow();
  await expect(page.getByLabel(/Signing credits: 0\./)).toBeVisible();
});

test('Buy Signing Credits modal opens from the header, closes without losing work, and buys', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Mo Modal', 'Modal Makers');

  // Low-credit reminder on Documents; "Not now" keeps it away after a reload.
  await page.goto('/app/documents');
  await expect(page.getByRole('region', { name: 'Low credit reminder' })).toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Low credit reminder' })).toHaveCount(0);

  // Opened from a half-filled search box: closing the modal keeps what was typed.
  await page.getByLabel('Search documents, contacts, templates and signatures').fill('lease');
  await page.getByLabel(/Signing credits: 0\. Show details/).click();
  await expect(page.getByText('Purchased credits', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Buy More Credits' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buy Signing Credits' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Purchased credits do not expire.').first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Continue to Secure Checkout/ })).toBeDisabled();
  await shot(page, '05-buy-credits-modal');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Search documents, contacts, templates and signatures')).toHaveValue(
    'lease',
  );

  await page.getByRole('button', { name: 'Buy Credits' }).first().click();
  await dialog.getByText('25 credits', { exact: true }).click();
  await expect(dialog.getByText('$49.99').first()).toBeVisible();
  await dialog.getByRole('button', { name: /Continue to Secure Checkout/ }).click();
  await expect(page.getByText('Signature Tender: 25 prepaid credits: 49.99 USD')).toBeVisible();
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase Successful' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create document' })).toBeVisible();
  await expect(page.getByLabel(/Signing credits: 25\./)).toBeVisible();
});

test('phone layout: choices stack and stay usable', async ({ page }) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Pho Phone', 'Phone Partners');
  await sendWithoutCredits(page, `upsell-phone-${Date.now()}@example.test`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const a = await page.getByRole('radio', { name: /Pay for this request/ }).boundingBox();
  const b = await page.getByRole('radio', { name: /Buy credits & use one now/ }).boundingBox();
  expect(b!.y).toBeGreaterThan(a!.y + 20);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
  await shot(page, '06-mobile-ready-to-send');
  await page.getByRole('radio', { name: /Buy credits & use one now/ }).check();
  await shot(page, '07-mobile-pack');
});
