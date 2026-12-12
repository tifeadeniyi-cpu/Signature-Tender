import { test, expect } from '@playwright/test';
import { signUpWithWorkspace } from './auth';
import { grantCredits } from './credits';

async function makePdf(pages: number, label: string) {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++)
    doc.addPage([612, 792]).drawText(`${label} page ${i + 1}`, { x: 50, y: 700 });
  return Buffer.from(await doc.save());
}

const SHOTS = process.env.TOOLS_SHOTS_DIR;

test('document tools: catalog, merge, organize and send for signature', async ({ page }) => {
  test.setTimeout(120_000);
  await signUpWithWorkspace(page, 'Tola Tools', 'Tools Studio');
  await grantCredits('Tools Studio', 50000);
  await page.getByRole('link', { name: 'Document Tools' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Document Tools' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/01-landing.png`, fullPage: true });

  // Search filters; unbuilt tools cannot be opened.
  const search = page.getByRole('searchbox', { name: 'Search document tools' });
  await search.fill('shrink');
  await expect(page.getByRole('heading', { name: 'Compress PDF' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Merge PDF' })).toHaveCount(0);
  await search.fill('word');
  await expect(page.getByRole('link', { name: /Word to PDF/ })).toHaveCount(0);
  await search.fill('');

  // Merge two files in reverse order.
  await page.getByRole('link', { name: /Merge PDF/ }).click();
  await page.locator('input[type=file]').setInputFiles([
    { name: 'alpha.pdf', mimeType: 'application/pdf', buffer: await makePdf(2, 'Alpha') },
    { name: 'beta.pdf', mimeType: 'application/pdf', buffer: await makePdf(1, 'Beta') },
  ]);
  await expect(page.getByText('beta.pdf')).toBeVisible();
  await expect(page).toHaveURL(/session=/);
  await page.getByRole('button', { name: 'Move beta.pdf up' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'beta.pdf' })).toContainText('1');
  await page.getByRole('button', { name: 'Merge PDFs' }).click();
  await expect(page.getByRole('heading', { name: 'Your PDF is ready' })).toBeVisible();
  await expect(page.getByText(/3 pages/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/02-merged.png`, fullPage: true });

  // Reload keeps the result.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your PDF is ready' })).toBeVisible();

  // Send for Signature lands in the normal wizard with a new document.
  await page.getByRole('button', { name: 'Send for Signature' }).click();
  await expect(page).toHaveURL(/\/app\/documents\/[0-9a-f-]+\/prepare\/signers/, {
    timeout: 30_000,
  });

  // Organize: delete a page and rotate one.
  await page.goto('/app/tools/organize');
  await page.locator('input[type=file]').setInputFiles({
    name: 'three.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf(3, 'Org'),
  });
  await expect(page.getByRole('button', { name: /Page 2, position 2/ })).toBeVisible();
  await page.getByRole('button', { name: 'Delete page 2' }).click();
  await expect(page.getByText('2 of 3 pages will be kept')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('3 of 3 pages will be kept')).toBeVisible();
  await page.getByRole('button', { name: 'Delete page 2' }).click();
  await page.getByRole('button', { name: 'Rotate page 1 right' }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/03-organize.png`, fullPage: true });
  await page.getByRole('button', { name: 'Apply changes' }).click();
  await expect(page.getByText(/2 pages/)).toBeVisible();

  // Activity shows both runs.
  await page.goto('/app/tools/activity');
  await expect(page.getByText('Merged', { exact: true })).toBeVisible();
  await expect(page.getByText('Pages organized')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-activity.png`, fullPage: true });
});

test('document tools: split by ranges and compress', async ({ page }) => {
  await signUpWithWorkspace(page, 'Sade Split', 'Split Studio');
  await grantCredits('Split Studio', 50000);
  await page.goto('/app/tools/split');
  await page.locator('input[type=file]').setInputFiles({
    name: 'four.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf(4, 'S'),
  });
  await page.getByPlaceholder(/e\.g\./).fill('1-2, 3-4');
  await page.getByRole('button', { name: 'Split PDF' }).click();
  await expect(page.getByText('2 files created.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download all (.zip)' })).toBeVisible();

  await page.goto('/app/tools/compress');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'c.pdf', mimeType: 'application/pdf', buffer: await makePdf(2, 'C') });
  await page.getByRole('button', { name: 'Compress PDF' }).click();
  await expect(page.getByText('Reduction')).toBeVisible();
});

test('document tools: rejects non-PDF files', async ({ page }) => {
  await signUpWithWorkspace(page, 'Nia NoPdf', 'NoPdf Studio');
  await grantCredits('NoPdf Studio', 50000);
  await page.goto('/app/tools/merge');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.getByText('Only PDF files can be added.')).toBeVisible();
});
