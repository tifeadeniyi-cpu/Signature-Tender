import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { signUpWithWorkspace } from './auth';

// Sign for Yourself wizard (staging flag). Real sending is off in tests, so it signs in test mode.
const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });

test.beforeAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'test', 'staging']} where key = 'app_v2_enabled'`;
});
test.afterAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql.end();
});

async function makePdf(pages = 2) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++)
    doc
      .addPage([612, 792])
      .drawText(`Service Agreement page ${i}`, { x: 72, y: 700, size: 18, font });
  return Buffer.from(await doc.save());
}

test('upload, place and sign, survive a refresh, review with consent, complete', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await signUpWithWorkspace(page, 'Jordan Ellis', 'Ellis Studio');

  // Step 1: the sidebar leads to the wizard; the old self=1 address redirects too.
  await page.goto('/app/documents/new?self=1');
  await expect(page).toHaveURL(/\/app\/sign\/self$/, { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Sign Documents', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Upload a Document to Sign' })).toBeVisible();
  await expect(page.getByText(/Maximum file size: \d+ MB/)).toBeVisible();
  await page.waitForLoadState('networkidle');
  // A file that is not a document is refused.
  await page.getByLabel('Document file').setInputFiles({
    name: 'notes.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('this is not a pdf'),
  });
  await expect(page.getByText(/not supported/)).toBeVisible();
  await page.getByLabel('Document file').setInputFiles({
    name: 'Service Agreement.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf(2),
  });
  await expect(page.getByText(/PDF · 2 pages/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue to Add Signature' }).click();
  await expect(page).toHaveURL(/\/app\/sign\/self\/[0-9a-f-]+\/upload$/, { timeout: 60_000 });
  const docId = page.url().split('/').slice(-2)[0]!;
  await expect(page.getByText('Service Agreement.pdf')).toBeVisible();
  await page.getByRole('link', { name: 'Continue to Add Signature' }).click();

  // Step 2: place a signature, a text field and a checkmark; create a typed signature.
  await expect(page).toHaveURL(/\/signature$/, { timeout: 60_000 });
  const ws = page.getByTestId('self-sign-workspace');
  await expect(ws.getByTestId('page-surface')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await ws.getByRole('button', { name: 'Place on page 1' }).click();
  await expect(ws.getByRole('button', { name: /Signature field on page 1/ })).toBeVisible();
  await ws.getByRole('toolbar').getByRole('button', { name: 'Text' }).click();
  await ws.getByRole('button', { name: 'Place on page 1' }).click();
  await ws.getByLabel('Value').fill('Director');
  // Undo and redo the text value change is covered by placement undo:
  await ws.getByRole('toolbar').getByRole('button', { name: 'Checkmark' }).click();
  await ws.getByRole('button', { name: 'Place on page 1' }).click();
  await ws.getByRole('button', { name: 'Undo' }).click();
  await expect(ws.getByRole('button', { name: /Checkmark field/ })).toHaveCount(0);
  await ws.getByRole('button', { name: 'Redo' }).click();
  await expect(ws.getByRole('button', { name: /Checkmark field/ })).toHaveCount(1);
  // Zoom controls.
  await ws.getByRole('button', { name: 'Zoom in' }).click();
  await ws.getByRole('button', { name: 'Fit to width' }).click();
  // Continue is blocked until a signature exists.
  await ws.getByRole('button', { name: 'Continue' }).click();
  await expect(ws.getByText('Create your signature in the panel, then continue.')).toBeVisible();
  await ws.getByRole('button', { name: /Apply Signature/ }).click();
  await expect(ws.getByText('Applied to your signature fields.')).toBeVisible();
  await expect(ws.getByText('All changes saved')).toBeVisible({ timeout: 30_000 });

  // Refresh: everything is restored from the draft.
  await page.reload();
  await expect(ws.getByRole('button', { name: /Signature field on page 1/ })).toBeVisible({
    timeout: 60_000,
  });
  await expect(ws.getByRole('button', { name: /Text field on page 1/ })).toBeVisible();
  await expect(ws.getByText('Applied to your signature fields.')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await ws.getByRole('button', { name: 'Continue' }).click();

  // Step 3: review, consent and sign.
  await expect(page).toHaveURL(/\/review$/, { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Ready to Sign' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Fields Completed 3 of 3/ })).toBeVisible();
  await expect(page.getByText('Test signature (free)')).toBeVisible();
  const sign = page.getByRole('button', { name: 'Sign Document' });
  await expect(sign).toBeDisabled();
  // Back to Add Signature and return: nothing is lost.
  await page.getByRole('link', { name: 'Back to Add Signature' }).click();
  await expect(ws.getByRole('button', { name: /Signature field on page 1/ })).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForLoadState('networkidle');
  await ws.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/review$/, { timeout: 60_000 });
  await page.getByLabel(/I have reviewed this document/).check();
  await page.getByLabel(/I agree to use electronic records and signatures/).check();
  await page.getByLabel(/This document is not one of these/).check();
  await expect(sign).toBeEnabled();
  await sign.dblclick();

  // Step 4: completion only after the signed PDF exists.
  await expect(page).toHaveURL(/\/complete$/, { timeout: 120_000 });
  await expect(page.getByRole('heading', { name: 'Document Signed Successfully' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('Test signature: this copy is marked as a test.')).toBeVisible();
  const download = page.getByRole('link', { name: 'Download Signed Document' });
  const res = await page.request.get((await download.getAttribute('href'))!);
  expect(res.status()).toBe(200);
  expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF');
  await expect(page.getByRole('link', { name: 'View Certificate' })).toBeVisible();
  const [row] = await sql<
    { n: number }[]
  >`select count(*)::int as n from signing_requests where document_id = ${docId}`;
  expect(row?.n).toBe(1);

  // The signed draft cannot be reopened for editing.
  await page.goto(`/app/sign/self/${docId}/signature`);
  await expect(page).toHaveURL(/\/complete$/, { timeout: 60_000 });
});
