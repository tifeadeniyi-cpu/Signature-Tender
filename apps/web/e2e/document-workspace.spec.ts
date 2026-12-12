import { test, expect, type Page } from '@playwright/test';
import { signUpWithWorkspace } from './auth';
import { grantCredits } from './credits';

async function makePdf(pages: number, label: string) {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++)
    doc.addPage([612, 792]).drawText(`${label} page ${i + 1}`, { x: 50, y: 700 });
  return Buffer.from(await doc.save());
}

const SHOTS = process.env.WORKSPACE_SHOTS_DIR;
const tool = (page: Page, name: RegExp) =>
  page.getByRole('list').getByRole('button', { name }).first();

test('document workspace: upload once, chain tools, run, send for signature', async ({ page }) => {
  test.setTimeout(180_000);
  await signUpWithWorkspace(page, 'Amara Collins', 'Collins Legal');
  await grantCredits('Collins Legal', 100000);

  await page.goto('/app/tools');
  await page.getByRole('link', { name: /Open Document Workspace/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Document Workspace' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/01-empty.png`, fullPage: true });

  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'Service Agreement.pdf',
      mimeType: 'application/pdf',
      buffer: await makePdf(3, 'Service Agreement'),
    });
  await expect(page).toHaveURL(/\?w=/);
  await expect(page.getByText('Upload successful').first()).toBeVisible();

  // Chain three tools; nothing is charged while building.
  await tool(page, /^Compress PDF/).click();
  await tool(page, /^Add Watermark/).click();
  await tool(page, /^Send for Signature/).click();
  await expect(
    page.getByRole('list', { name: 'Workflow steps' }).getByRole('listitem'),
  ).toHaveCount(3);
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/02-workflow.png`, fullPage: true });

  // Reload keeps the workflow.
  await page.reload();
  await expect(
    page.getByRole('list', { name: 'Workflow steps' }).getByRole('listitem'),
  ).toHaveCount(3);

  // Run everything before Send for Signature.
  await page.getByRole('button', { name: 'Run Entire Workflow' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review and authorize' });
  await expect(dialog).toContainText('Compress PDF');
  await expect(dialog).toContainText('Add Watermark');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/03-confirm.png`, fullPage: true });
  await dialog.getByRole('button', { name: /Authorize and run/ }).click();
  await expect(page.getByRole('heading', { name: 'Workflow complete' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText(/2 tools run · 200 credits charged/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-complete.png`, fullPage: true });

  // Hand off to the normal signing wizard with a new unsigned document.
  await page.getByRole('button', { name: /Continue to Send for Signature/ }).click();
  await expect(page).toHaveURL(/\/app\/documents\/[0-9a-f-]+\/prepare\/signers/, {
    timeout: 30_000,
  });
  const documentId = page.url().match(/documents\/([0-9a-f-]{36})/)![1]!;

  // Start again from that document: Split into pages, then download every part as a ZIP.
  await page.goto(`/app/tools/workspace?document=${documentId}`);
  await expect(page).toHaveURL(/\?w=/, { timeout: 15_000 });
  await tool(page, /^Split PDF/).click();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Run Entire Workflow' }).click();
  await page
    .getByRole('dialog', { name: 'Review and authorize' })
    .getByRole('button', { name: /Authorize and run/ })
    .click();
  const zipLink = page.getByRole('link', { name: 'Download all (ZIP)' });
  await expect(zipLink).toBeVisible({ timeout: 60_000 });
  const zip = await page.request.get((await zipLink.getAttribute('href'))!);
  expect(zip.ok()).toBe(true);
  expect((await zip.body()).subarray(0, 2).toString()).toBe('PK');

  // Both workflows are in the history.
  await page.getByRole('link', { name: 'Workflow History' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Workflow History' })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(2);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/05-history.png`, fullPage: true });
});
