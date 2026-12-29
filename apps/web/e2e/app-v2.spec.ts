import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';

/** The redesigned app shell is staging-only; these tests switch it on for the test environment. */
async function setV2(on: boolean) {
  const sql = postgres(OWNER, { max: 1 });
  await sql`update feature_flags set environments = ${on ? ['development', 'test', 'staging'] : ['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql.end();
}

async function pdf(pages: number) {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([612, 792]).drawText(`Page ${i + 1}`);
  return Buffer.from(await d.save());
}

test.describe('redesigned dashboard (staging flag)', () => {
  test.beforeAll(() => setV2(true));
  test.afterAll(() => setV2(false));

  test('new user: empty state, real upload, next step, checklist and All Products', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signUpWithWorkspace(page, 'Nadia New', 'Nadia Studio');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Welcome to Signature Tender, Nadia!' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: "You Don't Have Any Documents Yet" }),
    ).toBeVisible();
    await expect(page.getByText('0% Complete')).toBeVisible();

    // All Products: built tools open, unbuilt ones are labelled.
    await page.getByRole('button', { name: 'All Products' }).click();
    await expect(
      page.locator('#all-products').getByRole('link', { name: /Merge PDF/ }),
    ).toBeVisible();
    await expect(page.locator('#all-products').getByText('Fill PDF Forms')).toBeVisible();
    await expect(
      page.locator('#all-products').getByRole('link', { name: /Fill PDF Forms/ }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Rejects non-PDFs, then uploads a PDF once and offers next steps.
    const input = page.locator('input[aria-label="Choose a PDF to upload"]');
    await input.setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hi'),
    });
    await expect(page.getByText(/Only PDF files can be uploaded/)).toBeVisible();
    await input.setInputFiles({
      name: 'Proposal.pdf',
      mimeType: 'application/pdf',
      buffer: await pdf(2),
    });
    await expect(page.getByText('What would you like to do with this document?')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('button', { name: /Fill Forms/ }).last()).toBeDisabled();

    // Choosing a tool opens it with the uploaded document already attached.
    await page.getByRole('button', { name: 'Split PDF' }).last().click();
    await expect(page).toHaveURL(/\/app\/tools\/split\?/);
    await expect(page.getByText(/Proposal\.pdf · 2 pages/)).toBeVisible({ timeout: 20_000 });

    // Back home: returning view with the document and progress.
    await page.goto('/app');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Welcome back, Nadia!' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent Documents' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Proposal/ }).first()).toBeVisible();
    await expect(page.getByText('25% Complete')).toBeVisible();
    // The upload box is still there.
    await expect(page.getByText('Get Started With Your Next Document').first()).toBeVisible();
  });

  test('preselected eSignature continues to the signing wizard after upload', async ({ page }) => {
    test.setTimeout(120_000);
    await signUpWithWorkspace(page, 'Sam Sign', 'Sam Studio');
    const chooser = page.waitForEvent('filechooser');
    await page
      .getByRole('button', { name: /Request eSignature/ })
      .first()
      .click();
    await (
      await chooser
    ).setFiles({ name: 'Deal.pdf', mimeType: 'application/pdf', buffer: await pdf(1) });
    await expect(page).toHaveURL(/\/app\/documents\/[0-9a-f-]+\/prepare\/signers/, {
      timeout: 30_000,
    });
  });

  test('documents library: upload, folders, star, search, grid, preview and trash', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signUpWithWorkspace(page, 'Lena Library', 'Lena Studio');
    await page.goto('/app/documents');
    await expect(
      page.getByRole('heading', { name: 'Your Document Library Is Empty' }),
    ).toBeVisible();
    for (const name of ['Sales Agreement', 'Vendor Contract']) {
      await page
        .locator('#library-upload')
        .setInputFiles({ name: `${name}.pdf`, mimeType: 'application/pdf', buffer: await pdf(2) });
      await expect(
        page.getByRole('status').filter({ hasText: `Uploaded ${name}.pdf` }),
      ).toBeVisible({ timeout: 20_000 });
    }
    await expect(page.getByRole('row', { name: /Vendor Contract/ })).toBeVisible();
    // Preview shows the selected document.
    await page.getByRole('row', { name: /Sales Agreement/ }).click();
    const preview = page.getByRole('complementary', { name: 'Document preview' });
    await expect(preview.getByRole('heading', { name: 'Sales Agreement' })).toBeVisible();
    await expect(preview.getByRole('link', { name: /Send for eSignature/ })).toBeVisible();

    // Folder: create, move, filter.
    await page.getByRole('button', { name: 'Create folder' }).click();
    await page.getByLabel('Folder name').fill('Contracts');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Contracts/ })).toBeVisible();
    await page.getByLabel('Select Vendor Contract').check();
    await page
      .getByRole('region', { name: 'Bulk actions' })
      .getByRole('combobox')
      .selectOption({ label: 'Contracts' });
    await expect(page.getByText('Moved 1 to the folder.')).toBeVisible();
    await page.getByRole('button', { name: /^Contracts/ }).click();
    await expect(page.getByRole('row', { name: /Vendor Contract/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Sales Agreement/ })).toHaveCount(0);

    // Star and Starred view.
    await page.getByRole('button', { name: /All Documents/ }).click();
    await page.getByLabel('Select Sales Agreement').check();
    await page
      .getByRole('region', { name: 'Bulk actions' })
      .getByRole('button', { name: 'Star', exact: true })
      .click();
    await expect(page.getByText('Starred 1.')).toBeVisible();
    await page.getByRole('button', { name: /^Starred/ }).click();
    await expect(page.getByRole('row', { name: /Sales Agreement/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Vendor Contract/ })).toHaveCount(0);

    // Search and grid view.
    await page.getByRole('button', { name: /All Documents/ }).click();
    await page.getByPlaceholder('Search documents...').fill('vendor');
    await expect(page.getByRole('row', { name: /Sales Agreement/ })).toHaveCount(0);
    await expect(page.getByRole('row', { name: /Vendor Contract/ })).toBeVisible();
    await page.getByRole('button', { name: 'Grid view' }).click();
    await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'List view' }).click();

    // Trash a draft and restore it.
    page.on('dialog', (d) => d.accept());
    await page.getByLabel('Select Vendor Contract').check();
    await page.getByRole('button', { name: 'Move to Trash' }).click();
    await expect(page.getByText(/Moved 1 draft to Trash/)).toBeVisible();
    await page.getByPlaceholder('Search documents...').fill('');
    await page.getByRole('button', { name: /^Trash/ }).click();
    await expect(page).toHaveURL(/nav=trash/);
    await page.getByLabel('Select Vendor Contract').check();
    await page
      .getByRole('region', { name: 'Bulk actions' })
      .getByRole('button', { name: 'Restore' })
      .click();
    await expect(page.getByText('Restored 1.')).toBeVisible();
  });
});
