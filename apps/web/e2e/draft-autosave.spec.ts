import { test, expect, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { signUpWithWorkspace } from './auth';

async function makePdf(pages = 2) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++)
    doc.addPage([612, 792]).drawText(`Agreement page ${i + 1}`, { x: 72, y: 700, size: 18, font });
  return Buffer.from(await doc.save());
}

const saved = (page: Page) =>
  expect(page.getByRole('status').filter({ hasText: 'All changes saved' }).first()).toBeVisible();

/** Uploads a PDF and lands on the Signers step. Returns the document's prepare URL prefix. */
async function newDraft(page: Page, name = 'Service Agreement') {
  await page.goto('/app/documents/new');
  await page.getByLabel('PDF file').setInputFiles({
    name: `${name}.pdf`,
    mimeType: 'application/pdf',
    buffer: await makePdf(2),
  });
  await page.getByLabel('Document type').selectOption('agreement');
  await page.getByRole('button', { name: 'Upload and continue' }).click();
  await expect(page).toHaveURL(/\/prepare\/signers$/);
  return page.url().replace(/\/signers$/, '');
}

/** Fails every server action (autosave) request, like a dropped connection. */
async function goOffline(page: Page) {
  await page.route('**/*', (route) =>
    route.request().method() === 'POST' && route.request().headers()['next-action']
      ? route.abort('internetdisconnected')
      : route.continue(),
  );
}

test('signers save as you type and are still there after a refresh', async ({ page }) => {
  await signUpWithWorkspace(page);
  await newDraft(page);
  await page.getByLabel('Full name').first().fill('Ada Client');
  await page.getByLabel('Email', { exact: true }).first().fill('ada@example.test');
  await saved(page);
  await page.reload();
  await expect(page.getByLabel('Full name').first()).toHaveValue('Ada Client');
  await expect(page.getByLabel('Email', { exact: true }).first()).toHaveValue('ada@example.test');
  await saved(page);
});

test('an incomplete signer is held back, not saved half-done, and says why', async ({ page }) => {
  await signUpWithWorkspace(page);
  await newDraft(page);
  await page.getByLabel('Full name').first().fill('Ada Client');
  await expect(page.getByRole('status').filter({ hasText: 'Not saved yet' })).toBeVisible();
  await expect(page.getByText(/Enter a valid email for Ada Client/)).toBeVisible();
  await page.getByLabel('Email', { exact: true }).first().fill('ada@example.test');
  await saved(page);
});

test('a failed save says so, never shows Saved, keeps the edits and recovers', async ({ page }) => {
  test.setTimeout(60_000);
  await signUpWithWorkspace(page);
  const base = await newDraft(page);
  await page.goto(`${base}/settings`);
  await goOffline(page);
  await page.getByLabel('Message to recipients (optional)').fill('Please sign by Friday.');
  // Retries take about 7 seconds before giving up.
  await expect(page.getByRole('status').filter({ hasText: 'Save failed' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('All changes saved')).toHaveCount(0);
  await expect(page.getByLabel('Message to recipients (optional)')).toHaveValue(
    'Please sign by Friday.',
  );
  await page.unrouteAll();
  await page.getByRole('button', { name: 'Try again' }).click();
  await saved(page);
  await page.reload();
  await expect(page.getByLabel('Message to recipients (optional)')).toHaveValue(
    'Please sign by Friday.',
  );
});

test('edits that never reached the server are offered back after a refresh', async ({ page }) => {
  test.setTimeout(60_000);
  await signUpWithWorkspace(page);
  const base = await newDraft(page);
  await page.goto(`${base}/document`);
  await goOffline(page);
  await page.getByLabel('Document name').fill('Service Agreement v2');
  await expect(page.getByRole('status').filter({ hasText: /Saving|Unsaved/ })).toBeVisible();
  await page.unrouteAll();
  page.on('dialog', (d) => d.accept()); // the "leave site?" prompt
  await page.reload();
  await expect(page.getByLabel('Document name')).toHaveValue('Service Agreement');
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Document name')).toHaveValue('Service Agreement v2');
  await saved(page);
  await page.reload();
  await expect(page.getByLabel('Document name')).toHaveValue('Service Agreement v2');
  await expect(page.getByRole('button', { name: 'Restore my changes' })).toHaveCount(0);
});

test('two tabs: the older copy cannot overwrite newer signers', async ({ page, context }) => {
  await signUpWithWorkspace(page);
  const base = await newDraft(page);
  await page.getByLabel('Full name').first().fill('Ada Client');
  await page.getByLabel('Email', { exact: true }).first().fill('ada@example.test');
  await saved(page);

  const other = await context.newPage();
  await other.goto(`${base}/signers`);
  await expect(other.getByLabel('Full name').first()).toHaveValue('Ada Client');

  // Tab 1 changes the name; tab 2, still on the older copy, changes the email.
  await page.getByLabel('Full name').first().fill('Ada Client-Okafor');
  await saved(page);
  await other.getByLabel('Email', { exact: true }).first().fill('ada.new@example.test');
  await expect(other.getByText(/updated in another session/)).toBeVisible();
  await expect(other.getByRole('status').filter({ hasText: 'Changed in another session' })).toBeVisible();

  // Nothing was overwritten.
  await page.reload();
  await expect(page.getByLabel('Full name').first()).toHaveValue('Ada Client-Okafor');
  await expect(page.getByLabel('Email', { exact: true }).first()).toHaveValue('ada@example.test');

  // Tab 2 loads the latest and can restore its own edit on top.
  other.on('dialog', (d) => d.accept());
  await other.getByRole('button', { name: 'Load the latest version' }).click();
  await expect(other.getByLabel('Full name').first()).toHaveValue('Ada Client-Okafor');
  await expect(other.getByRole('button', { name: 'Restore my changes' })).toBeVisible();
});

test('correcting a signer’s email after placing fields keeps the fields and settings', async ({
  page,
}) => {
  await signUpWithWorkspace(page);
  const base = await newDraft(page);
  await page.getByLabel('Full name').first().fill('Ada Client');
  await page.getByLabel('Email', { exact: true }).first().fill('ada@example.test');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/fields$/);
  await page.getByRole('img', { name: 'Page 1 of 2' }).click({ position: { x: 200, y: 500 } });
  await saved(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/settings$/);
  await page.getByLabel('Message to recipients (optional)').fill('Thanks!');
  await saved(page);

  // Back to Signers through the stepper to fix the email.
  await page.getByRole('link', { name: /Signers/ }).click();
  await page.getByLabel('Email', { exact: true }).first().fill('ada.client@example.test');
  await saved(page);
  await page.goto(`${base}/review`);
  await expect(page.getByText('ada.client@example.test')).toBeVisible();
  await expect(page.getByText('Sign · 1 field')).toBeVisible();
  await expect(page.getByText('Thanks!')).toBeVisible();
  await expect(page.getByText('Everything needed is in place.')).toBeVisible();
});

test('removing a signer who has fields asks first, and can be undone', async ({ page }) => {
  await signUpWithWorkspace(page);
  const base = await newDraft(page);
  await page.getByLabel('Full name').nth(0).fill('Ada Client');
  await page.getByLabel('Email', { exact: true }).nth(0).fill('ada@example.test');
  await page.getByRole('button', { name: 'Add recipient' }).click();
  await page.getByLabel('Full name').nth(1).fill('Ben Partner');
  await page.getByLabel('Email', { exact: true }).nth(1).fill('ben@example.test');
  await saved(page);
  await page.goto(`${base}/fields`);
  await page.getByLabel('Placing fields for').selectOption({ label: 'Ben Partner' });
  await page.getByRole('img', { name: 'Page 1 of 2' }).click({ position: { x: 200, y: 400 } });
  await saved(page);

  await page.goto(`${base}/signers`);
  await page.getByRole('button', { name: 'Remove Ben Partner' }).click();
  await expect(page.getByText(/also removes 1 field/)).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Not saved yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByLabel('Full name').nth(1)).toHaveValue('Ben Partner');
  await saved(page);
  await page.goto(`${base}/review`);
  await expect(page.getByText('Ben Partner')).toBeVisible();
});
