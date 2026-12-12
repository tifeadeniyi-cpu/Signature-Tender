import { test, expect } from '@playwright/test';
import { signUpWithWorkspace } from './auth';
import { grantCredits } from './credits';

async function textPdf(lines: string[]) {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([612, 792]);
  lines.forEach((t, i) => p.drawText(t, { x: 72, y: 700 - i * 24, size: 14, font }));
  return Buffer.from(await doc.save());
}

// 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const SHOTS = process.env.TOOLS_SHOTS_DIR;

test('document tools expansion: tabs, favorites, credits, continue, redact and AI', async ({
  page,
}) => {
  test.setTimeout(180_000);
  page.on('dialog', (d) => d.accept());
  await signUpWithWorkspace(page, 'Ada Expand', 'Expand Studio');
  await page.goto('/app/tools');
  await page.waitForLoadState('networkidle');

  // Category tabs and AI section; no burgundy, navy active tab.
  await expect(page.getByRole('tab', { name: 'All Tools' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'AI Tools' })).toBeVisible();
  await page.getByRole('tab', { name: 'Secure & Optimize' }).click();
  await expect(page.getByRole('heading', { name: 'Redact PDF' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Merge PDF' })).toHaveCount(0);
  await expect(page).toHaveURL(/tab=secure/);

  // Favorites are per person and survive a reload.
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/tools/favorites') && r.ok());
  await page.getByRole('button', { name: 'Add Redact PDF to favorites' }).click();
  await saved;
  await expect(
    page.getByRole('button', { name: 'Remove Redact PDF from favorites' }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Favorites' }).click();
  await expect(page).toHaveURL(/tab=favorites/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Redact PDF' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Compress PDF' })).toHaveCount(0);
  await expect(page.getByText('100 Credits = $1.00')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/10-landing.png`, fullPage: true });

  // No credits: the run is refused and "Need More Credits?" keeps the session.
  await page.goto('/app/tools/watermark');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('tool-file-input').setInputFiles({
    name: 'plan.pdf',
    mimeType: 'application/pdf',
    buffer: await textPdf(['Business plan']),
  });
  await expect(page.getByText('plan.pdf')).toBeVisible();
  await expect(page.getByTestId('tool-cost')).toContainText('Use 100 Document Credits');
  await page.getByRole('button', { name: /Add Watermark/ }).click();
  await expect(page.getByRole('heading', { name: 'Need More Credits?' })).toBeVisible();
  await page.keyboard.press('Escape');

  // With credits: charged once, only on success.
  await grantCredits('Expand Studio', 30000);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('tool-cost')).toContainText('Balance 30,000');
  await page.getByRole('button', { name: /Add Watermark/ }).click();
  await expect(page.getByRole('heading', { name: 'Your result is ready' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/11-watermark.png`, fullPage: true });

  // Continue with another tool without uploading again.
  await page.getByRole('button', { name: /Page Numbers/ }).click();
  await expect(page).toHaveURL(/\/app\/tools\/page-numbers\?session=/, { timeout: 30_000 });
  await expect(page.getByText(/plan \(watermarked\)\.pdf/)).toBeVisible();
  await expect(page.getByTestId('tool-cost')).toContainText('Balance 29,900');
  await page.getByRole('button', { name: /Add Page Numbers/ }).click();
  await expect(page.getByRole('heading', { name: 'Your result is ready' })).toBeVisible();

  // Redact: search marks the area; confirmation is required.
  await page.goto('/app/tools/redact');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('tool-file-input').setInputFiles({
    name: 'id.pdf',
    mimeType: 'application/pdf',
    buffer: await textPdf(['Name: Jane', 'SSN 123-45-6789']),
  });
  await page.getByLabel('Words to find').fill('123-45-6789');
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByTestId('redact-area')).toHaveCount(1);
  const apply = page.getByRole('button', { name: /Apply redaction/ });
  await expect(apply).toBeDisabled();
  await page.getByText('I understand redaction is permanent').click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/12-redact.png`, fullPage: true });
  await apply.click();
  await expect(page.getByRole('heading', { name: 'Your result is ready' })).toBeVisible();

  // AI: explicit consent; with no key a labelled mock answers and nothing is charged.
  await page.goto('/app/tools/ai-summarize');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('tool-file-input').setInputFiles({
    name: 'lease.pdf',
    mimeType: 'application/pdf',
    buffer: await textPdf(['The tenant shall pay $1,500.00 monthly.', 'Term starts 2026-02-01.']),
  });
  await expect(page.getByTestId('tool-cost')).toContainText('Free sample');
  const run = page.getByRole('button', { name: /^Run/ });
  await expect(run).toBeDisabled();
  await page.getByTestId('ai-consent').check();
  await run.click();
  await expect(page.getByTestId('ai-result')).toContainText('$1,500.00');
  await expect(page.getByText(/Sample output from a development stand-in/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/13-ai.png`, fullPage: true });

  // Create PDF from an image.
  await page.goto('/app/tools/create-pdf');
  await page.waitForLoadState('networkidle');
  await page
    .getByTestId('tool-file-input')
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('photo.png')).toBeVisible();
  await page.getByRole('button', { name: /^Create PDF/ }).click();
  await expect(page.getByRole('heading', { name: 'Your result is ready' })).toBeVisible();

  // Activity lists the charged runs.
  await page.goto('/app/tools/activity');
  await expect(page.getByText('Watermarked')).toBeVisible();
  await expect(page.getByText('Redacted')).toBeVisible();
});
