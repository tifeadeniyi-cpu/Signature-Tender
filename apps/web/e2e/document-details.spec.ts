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

async function upload(page: Page, title: string, pages = 3) {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([612, 792]).drawText(`${title} page ${i + 1}`);
  await page.goto('/app/documents/new');
  await page
    .getByLabel('PDF file')
    .setInputFiles({
      name: `${title}.pdf`,
      mimeType: 'application/pdf',
      buffer: Buffer.from(await d.save()),
    });
  await page.getByLabel('Document type').selectOption('agreement');
  await page.getByRole('button', { name: 'Upload and continue' }).click();
  await expect(page).toHaveURL(/prepare\/(signers|document)/);
}

test.describe('document details pop-up (staging flag)', () => {
  test.beforeAll(() => setV2(true));
  test.afterAll(() => setV2(false));

  test('opens from Documents; details, notes, related documents and copy', async ({ page }) => {
    test.setTimeout(150_000);
    page.on('dialog', (d) => d.accept());
    await signUpWithWorkspace(page, 'Dana Details', 'Dana Studio');
    await upload(page, 'Statement of Work');
    await upload(page, 'Consulting Agreement', 5);

    await page.goto('/app/documents');
    await page
      .getByRole('row', { name: /Consulting Agreement/ })
      .getByRole('button', { name: /Consulting Agreement/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Document Details' });
    await expect(modal.getByRole('heading', { name: 'Consulting Agreement' })).toBeVisible();
    await expect(page).toHaveURL(/doc=/);
    await expect(modal.getByText('This document has not been sent for signature.')).toBeVisible();
    await expect(modal.getByRole('button', { name: /^Pages: 5 Pages/ })).toBeVisible();
    await expect(modal.getByText('Original upload')).toBeVisible();
    await expect(modal.getByText('1 of 5')).toBeVisible();
    await modal.getByRole('button', { name: 'Next page' }).click();
    await expect(modal.getByText('2 of 5')).toBeVisible();

    // Edit details (library details only).
    await modal.getByRole('button', { name: 'Edit Details' }).first().click();
    await modal.getByLabel('Description').fill('Consulting scope and fees');
    await modal.getByRole('button', { name: 'Save Details' }).click();
    await expect(modal.getByText('Details saved. The PDF itself was not changed.')).toBeVisible();
    await expect(modal.getByText('Consulting scope and fees')).toBeVisible();

    // Notes.
    await modal.getByRole('tab', { name: /Notes/ }).click();
    await modal.getByLabel('Add Note').fill('Client prefers PDF copies');
    await modal.getByRole('button', { name: 'Add Note' }).click();
    await expect(modal.getByText('Client prefers PDF copies')).toBeVisible();
    await expect(modal.getByRole('tab', { name: 'Notes (1)' })).toBeVisible();

    // Related documents: link, then both sides show it.
    await modal.getByRole('tab', { name: /Related Records/ }).click();
    await modal.getByLabel('Link Existing Document').fill('statement');
    await modal.getByRole('button', { name: /Statement of Work/ }).click();
    await expect(modal.getByText('Documents linked.')).toBeVisible();
    await expect(modal.getByRole('tab', { name: 'Related Records (1)' })).toBeVisible();
    await modal.getByRole('button', { name: 'Statement of Work', exact: true }).click();
    await expect(modal.getByRole('heading', { name: 'Statement of Work' })).toBeVisible();
    await modal.getByRole('tab', { name: /Related Records/ }).click();
    await expect(
      modal.getByRole('button', { name: 'Consulting Agreement', exact: true }),
    ).toBeVisible();

    // Duplicate: a new draft opens in the same view.
    await modal.getByRole('tab', { name: 'Overview' }).click();
    await modal.getByRole('button', { name: 'Duplicate' }).click();
    await expect(modal.getByRole('heading', { name: 'Copy of Statement of Work' })).toBeVisible();
    await modal.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(modal).toBeHidden();
    await expect(page).not.toHaveURL(/doc=/);
  });
});
