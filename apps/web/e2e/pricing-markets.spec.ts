import { expect, test } from '@playwright/test';
import postgres from 'postgres';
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

test('multi-tool workflow: Edit 2 + Watermark 1 + Compress 1 = 4, charged once per step', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signUpWithWorkspace(page, 'Flow Maker', 'Flow Studio');
  await grantCredits('Flow Studio', 10);
  await page.goto('/app/tools/workflow');
  await expect(page.getByRole('heading', { name: 'Multi-tool workflow' })).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForLoadState('networkidle');
  await page.getByTestId('workflow-file').setInputFiles({
    name: 'memo.pdf',
    mimeType: 'application/pdf',
    buffer: await textPdf(['Memo']),
  });
  await expect(page.getByRole('heading', { name: 'Tools, in order' })).toBeVisible({
    timeout: 30_000,
  });
  // Choosing tools never charges.
  for (const t of ['Edit PDF', 'Add Watermark', 'Compress PDF'])
    await page.getByRole('button', { name: t, exact: true }).click();
  await expect(page.getByTestId('workflow-total')).toHaveText('4 credits', { timeout: 30_000 });
  await expect(page.getByTestId('step-cost-edit')).toContainText('2');
  await page.getByRole('button', { name: /^Run 3 tools/ }).click();
  await expect(page.getByRole('heading', { name: 'Your document is ready' })).toBeVisible({
    timeout: 90_000,
  });
  const sql = postgres(
    process.env.TEST_DATABASE_URL_OWNER ??
      'postgres://st_owner:st_owner@localhost:5432/signature_tender_test',
    { max: 1, onnotice: () => {} },
  );
  try {
    const [row] = await sql<{ bal: string }[]>`
      select coalesce(sum(l.delta), 0)::text as bal from document_credit_ledger l
      join workspaces w on w.id = l.workspace_id where w.name = 'Flow Studio'`;
    expect(Number(row!.bal)).toBe(6);
  } finally {
    await sql.end();
  }
});

test('founder: Global Pricing & Markets drafts, previews and the Sales & Usage Ledger', async ({
  page,
}) => {
  test.setTimeout(180_000);
  page.on('dialog', (d) => void d.accept());
  const email = await signUpWithWorkspace(page, 'Market Founder', 'Market Studio');
  const sql = postgres(
    process.env.TEST_DATABASE_URL_OWNER ??
      'postgres://st_owner:st_owner@localhost:5432/signature_tender_test',
    { max: 1, onnotice: () => {} },
  );
  try {
    await sql`insert into platform_admins (user_id, note, role) select id, 'e2e', 'founder' from "user" where email = ${email}`;
    await sql`update "user" set two_factor_enabled = true where email = ${email}`;

    await page.goto('/admin/pricing-markets');
    await expect(page.getByRole('heading', { name: 'Global Pricing & Markets' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('cell', { name: '1 Credit = $1.00' })).toBeVisible();
    for (const t of [
      'Credit Conversion',
      'Credit Packages',
      'Service Pricing',
      'Usage-Based Pricing',
      'Market & Currency Pricing',
      'Promotional Rewards',
      'Pricing History',
    ])
      await expect(
        page.getByRole('navigation', { name: 'Pricing sections' }).getByRole('link', { name: t }),
      ).toBeVisible();

    // A service price draft changes nothing until published; preview shows the change.
    await page.goto('/admin/pricing-markets?tab=services');
    await page.getByRole('button', { name: 'Edit prices (start a draft)' }).click();
    await expect(page.getByText('Draft open')).toBeVisible({ timeout: 30_000 });
    await page.getByLabel('Compress PDF credits', { exact: true }).fill('2');
    await page.getByRole('button', { name: 'Save draft and preview' }).click();
    await expect(page.getByTestId('price-preview')).toContainText('Compress PDF: credits 1 → 2', {
      timeout: 30_000,
    });
    // A minimum charge above a service's price blocks publishing.
    await page.getByLabel('Minimum charge per operation (USD)').fill('2.00');
    await page.getByRole('button', { name: 'Save draft and preview' }).click();
    await expect(page.getByTestId('price-preview')).toContainText(
      'Merge PDF: 1 credit is $1.00, below the $2.00 minimum charge.',
      { timeout: 30_000 },
    );
    await page.getByRole('button', { name: 'Publish pricing' }).click();
    await expect(page.getByText(/below the \$2\.00 minimum charge/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Discard draft' }).click();
    await expect(page.getByRole('button', { name: 'Edit prices (start a draft)' })).toBeVisible({
      timeout: 30_000,
    });

    // Rewards and plan credits wait for approval at the new rate.
    await page.goto('/admin/pricing-markets?tab=rewards');
    await expect(page.getByText('Issuance paused')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Paused until approved')).toBeVisible();

    await page.goto('/admin/sales-ledger');
    await expect(page.getByRole('heading', { name: 'Sales & Usage Ledger' })).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await sql.end();
  }
});
