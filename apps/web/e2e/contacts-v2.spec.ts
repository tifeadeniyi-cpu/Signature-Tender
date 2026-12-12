import { test, expect } from '@playwright/test';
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

async function pdf() {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.create();
  d.addPage([612, 792]).drawText('Consulting Agreement');
  return Buffer.from(await d.save());
}

test.describe('contacts module (staging flag)', () => {
  test.beforeAll(() => setV2(true));
  test.afterAll(() => setV2(false));

  test('directory, groups, details pop-up, notes and Send Document prefill', async ({ page }) => {
    test.setTimeout(150_000);
    page.on('dialog', (d) => d.accept());
    await signUpWithWorkspace(page, 'Cora Contacts', 'Cora Studio');
    await page.goto('/app/contacts');
    await expect(
      page.getByRole('heading', { name: 'Your Contact Directory Is Empty' }),
    ).toBeVisible();

    // Add a person.
    await page.getByRole('button', { name: 'Add Contact', exact: true }).last().click();
    const form = page.getByRole('dialog', { name: 'Add Contact' });
    await form.getByLabel('First name').fill('Morgan');
    await form.getByLabel('Last name').fill('Reed');
    await form.getByLabel(/Primary email/).fill('morgan@reed.test');
    await form.getByLabel('Job title').fill('Managing Partner');
    await form.getByRole('button', { name: 'Save Contact' }).click();
    await expect(page.getByText('Morgan Reed added.')).toBeVisible();
    await expect(page.getByRole('row', { name: /Morgan Reed/ })).toBeVisible();

    // A second contact, then search narrows the list.
    await page.getByRole('button', { name: /Add Contact/ }).click();
    await page.getByRole('menuitem', { name: 'Add Person' }).click();
    const f2 = page.getByRole('dialog', { name: 'Add Contact' });
    await f2.getByLabel('Display name').fill('Alex Brooks');
    await f2.getByLabel(/Primary email/).fill('alex@brooks.test');
    await f2.getByRole('button', { name: 'Save Contact' }).click();
    await expect(page.getByRole('row', { name: /Alex Brooks/ })).toBeVisible();
    await page.getByPlaceholder('Search contacts...').fill('reed');
    await expect(page.getByRole('row', { name: /Alex Brooks/ })).toHaveCount(0);
    await expect(page.getByRole('row', { name: /Morgan Reed/ })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByRole('row', { name: /Alex Brooks/ })).toBeVisible();

    // Group: create, add a member, filter by it.
    await page.getByRole('button', { name: 'Create contact group' }).click();
    await page
      .getByRole('dialog', { name: 'Create Contact Group' })
      .getByLabel('Group Name')
      .fill('Clients');
    await page.getByRole('button', { name: 'Create Group' }).click();
    await expect(page.getByText('Group created.')).toBeVisible();
    await page.getByLabel('Select Morgan Reed').check();
    await page
      .getByRole('region', { name: 'Bulk actions' })
      .getByLabel('Add selected to group')
      .selectOption({ label: 'Clients' });
    await expect(page.getByText('Added to the group.')).toBeVisible();
    await page
      .getByRole('complementary', { name: 'Contact groups and tags' })
      .getByRole('button', { name: /^Clients/ })
      .click();
    await expect(page.getByRole('row', { name: /Morgan Reed/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Alex Brooks/ })).toHaveCount(0);

    // Details pop-up: clickable record cards, notes.
    await page
      .getByRole('row', { name: /Morgan Reed/ })
      .getByRole('button', { name: /^Morgan Reed/ })
      .click();
    const panel = page.getByRole('complementary', { name: 'Selected contact' });
    await expect(panel.getByRole('heading', { name: 'Morgan Reed' })).toBeVisible();
    await panel.getByRole('button', { name: 'Open full contact details' }).click();
    const modal = page.getByRole('dialog', { name: 'Contact Details' });
    await expect(modal.getByRole('heading', { name: 'Morgan Reed' })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Groups: 1. Open' })).toBeVisible();
    await modal.getByRole('button', { name: 'Documents: 0. Open' }).click();
    await expect(modal.getByText('No documents are linked to this contact yet.')).toBeVisible();
    await modal.getByRole('tab', { name: 'Notes' }).click();
    await modal.getByLabel('Add Note').fill('Prefers morning calls');
    await modal.getByRole('button', { name: 'Add Note' }).click();
    await expect(modal.getByText('Prefers morning calls')).toBeVisible();
    await modal.getByRole('tab', { name: /Activity/ }).click();
    await expect(modal.getByText('Contact created')).toBeVisible();
    await expect(modal.getByText(/Added to group: Clients/)).toBeVisible();

    // Send Document: the upload continues to signers with the contact linked.
    await modal.getByRole('link', { name: 'Send Document' }).click();
    await expect(page).toHaveURL(/\/app\/documents\/new\?contact=/);
    await page
      .getByLabel('PDF file')
      .setInputFiles({
        name: 'Consulting Agreement.pdf',
        mimeType: 'application/pdf',
        buffer: await pdf(),
      });
    await page.getByLabel('Document type').selectOption('agreement');
    await page.getByRole('button', { name: 'Upload and continue' }).click();
    await expect(page).toHaveURL(/prepare\/signers\?contact=/, { timeout: 30_000 });
    await expect(page.getByText('Linked to saved contact Morgan Reed')).toBeVisible();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue('morgan@reed.test');
  });
});
