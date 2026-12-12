import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';

async function setV2(on: boolean) {
  const sql = postgres(OWNER, { max: 1 });
  await sql`update feature_flags set environments = ${on ? ['development', 'test', 'staging'] : ['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql.end();
}

async function pdf(title: string, pages: number) {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([612, 792]).drawText(`${title} page ${i + 1}`);
  return Buffer.from(await d.save());
}

async function placeSignature(page: Page, name: string, pageNo = 1, of = 3) {
  await page.getByLabel('Placing fields for').selectOption({ label: name });
  const canvas = page.getByRole('img', { name: `Page ${pageNo} of ${of}` });
  await canvas.scrollIntoViewIfNeeded();
  await canvas.click({ position: { x: 200, y: 300 } });
}

test.describe('Send for Signature pop-up (staging flag)', () => {
  test.beforeAll(() => setV2(true));
  test.afterAll(() => setV2(false));

  test('four steps, sign-in reward, removing a recipient and replacing the document', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signUpWithWorkspace(page, 'Sam Sender', 'Sender Studio');
    await page.goto('/app/documents/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('PDF file').setInputFiles({
      name: 'Lease.pdf',
      mimeType: 'application/pdf',
      buffer: await pdf('Lease', 3),
    });
    await page.getByLabel('Document type').selectOption('agreement');
    await page.getByRole('button', { name: 'Upload and continue' }).click();

    // Step 1: one screen for details, recipients and options.
    await expect(page).toHaveURL(/prepare\/document/, { timeout: 60_000 });
    const popup = page.getByTestId('send-popup');
    await expect(popup.getByRole('heading', { name: 'Send for Signature' })).toBeVisible();
    await expect(popup.getByRole('link', { name: /Prepare Document/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    await page.getByLabel('Full name').nth(0).fill('Ada Client');
    await page.getByLabel('Email', { exact: true }).nth(0).fill('ada@example.test');
    await page.getByRole('button', { name: 'Add recipient' }).click();
    await page.getByLabel('Full name').nth(1).fill('Ben Partner');
    await page.getByLabel('Email', { exact: true }).nth(1).fill('ben@example.test');
    // Signing rewards at 100 credits = $1: 100 credits per signer for the requester, at most 2 signers.
    await expect(page.getByTestId('sign-in-reward')).toContainText('200 Document Credits');
    await page.getByRole('switch', { name: 'Require recipients to sign in' }).check();
    await expect(page.getByTestId('sign-in-reward')).toContainText('You could earn');
    await page.getByLabel('Email subject').fill('Lease for your signature');
    await page.getByRole('button', { name: 'Save message' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Continue to Add Signing Fields' }).click();

    // Step 2: a field for each signer.
    await expect(page).toHaveURL(/prepare\/fields/, { timeout: 60_000 });
    await placeSignature(page, 'Ada Client', 1);
    await placeSignature(page, 'Ben Partner', 3);
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // Step 3 shows the same stored sign-in setting.
    await expect(page).toHaveURL(/prepare\/settings/, { timeout: 60_000 });
    await expect(page.getByRole('switch', { name: 'Require recipients to sign in' })).toBeChecked();
    await expect(page.getByLabel('Email subject')).toHaveValue('Lease for your signature');
    await page.getByLabel('Email the signed copy to me only').check();
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // Step 4: summary and reward.
    await expect(page).toHaveURL(/prepare\/review/, { timeout: 60_000 });
    await expect(page.getByText('Signed copy emailed to you only')).toBeVisible();
    await expect(page.getByTestId('review-reward')).toContainText('200 Document Credits');

    // Back to Step 1: removing Ben asks what happens to his field.
    await popup.getByRole('link', { name: /Prepare Document/ }).click();
    await page.getByRole('button', { name: /Remove Ben Partner/ }).click();
    await page.getByRole('button', { name: 'Continue to Add Signing Fields' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fields for removed recipients' });
    await expect(dialog.getByLabel(/Ben Partner \(1 field\)/)).toHaveValue(/.+/);
    await dialog.getByRole('button', { name: 'Save recipients' }).click();
    await expect(page).toHaveURL(/prepare\/fields/, { timeout: 60_000 });
    await expect(page.getByText('2 fields placed')).toBeVisible();

    // Replace the document with a 2-page version: impact first, then review is required.
    await popup.getByRole('link', { name: /Prepare Document/ }).click();
    await page.getByLabel('Choose a replacement PDF').setInputFiles({
      name: 'Lease v2.pdf',
      mimeType: 'application/pdf',
      buffer: await pdf('Lease v2', 2),
    });
    const impact = page.getByRole('dialog', { name: 'Replace this document?' });
    await expect(impact.getByText(/Lease v2\.pdf · 2 pages/)).toBeVisible();
    await expect(
      impact.getByText(/1 field is on pages the new document does not have/),
    ).toBeVisible();
    await impact.getByRole('button', { name: 'Replace document' }).click();
    await expect(page.getByTestId('review-banner')).toContainText('2 fields need');
    await page.getByRole('link', { name: 'View impacted items' }).click();
    await expect(page.getByTestId('fields-review')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await expect(page).toHaveURL(/prepare\/settings/, { timeout: 60_000 });
    await page.goto(page.url().replace(/settings$/, 'review'));
    await expect(page.getByText('Everything needed is in place.')).toBeVisible();

    // Close returns to the library.
    await popup.getByRole('link', { name: 'Close' }).click();
    await expect(page).toHaveURL(/\/app\/documents\?doc=/);
  });
});
