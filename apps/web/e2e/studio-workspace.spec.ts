import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';
import { fakeStripeJs } from './stripe-js-fake';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });

test.beforeAll(async () => {
  await sql`update feature_flags set enabled = true where key = 'payments'`;
  await sql`update feature_flags set environments = ${['development', 'test', 'staging']} where key = 'app_v2_enabled'`;
  await sql`delete from app_config where key = 'signature_studio.settings'`;
});
test.afterAll(async () => {
  await sql`update feature_flags set enabled = false where key = 'payments'`;
  await sql`update feature_flags set environments = ${['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql.end();
});

test('Signature Studio workspace: design, save, style, pay, download, library and templates', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await fakeStripeJs(page);
  const email = await signUpWithWorkspace(page, 'Jordan Ellis', 'Ellis Studio');

  await page.goto('/app/signature-studio');
  await expect(page.getByRole('heading', { name: 'Signature Studio', level: 1 })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('Create Your Custom Signature')).toBeVisible();
  for (const t of ['Create Signature', 'My Signatures', 'Signature Templates', 'Saved Styles'])
    await expect(
      page.getByRole('navigation', { name: 'Signature Studio' }).getByRole('link', { name: t }),
    ).toBeVisible();
  const ws = page.getByTestId('studio-workspace');
  await expect(ws.getByRole('tab', { name: 'Type Signature' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // Type, pick a style, ink and thickness: the canvas and preview follow.
  await ws.getByLabel('Your name').fill('Jordan Ellis');
  await ws.getByRole('button', { name: 'Allura style' }).click();
  await expect(ws.getByRole('button', { name: 'Allura style' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(ws.getByLabel('Font style')).toHaveValue('allura');
  await ws.getByRole('radio', { name: 'Burgundy' }).click();
  await expect(ws.getByRole('radio', { name: 'Burgundy' })).toHaveAttribute('aria-checked', 'true');
  await ws.getByLabel('Stroke thickness').fill('1.5');
  await expect(ws.getByText('+1.5 px')).toBeVisible();
  const preview = page.getByTestId('live-preview');
  await preview.getByRole('tab', { name: 'dark' }).click();
  await expect(preview.getByRole('tab', { name: 'dark' })).toHaveAttribute('aria-selected', 'true');
  await preview.getByRole('tab', { name: 'email' }).click();
  await expect(preview.getByText('Kind regards,')).toBeVisible();

  // Zoom, clear (with confirmation) and undo.
  await ws.getByRole('button', { name: 'Zoom in' }).click();
  await expect(ws.getByText('125%')).toBeVisible();
  await ws.getByRole('button', { name: 'Clear' }).click();
  await page
    .getByRole('dialog', { name: 'Clear the canvas?' })
    .getByRole('button', { name: 'Clear' })
    .click();
  await expect(ws.getByLabel('Your name')).toHaveValue('');
  await ws.getByRole('button', { name: 'Undo' }).click();
  await expect(ws.getByLabel('Your name')).toHaveValue('Jordan Ellis');

  // Scan mode offers the camera only on request, and an upload alternative.
  await ws.getByRole('tab', { name: 'Scan Signature' }).click();
  await expect(ws.getByText('Take a photo', { exact: true })).toBeVisible();
  await expect(ws.getByText('Or choose a photo')).toBeVisible();
  await ws.getByRole('tab', { name: 'Type Signature' }).click();
  await expect(ws.getByLabel('Your name')).toHaveValue('Jordan Ellis');

  // Save the draft with a name, and save the look as a style.
  await ws.getByLabel('Signature Name').fill('My Signature — Formal');
  await ws.getByRole('button', { name: 'Save to My Signatures' }).click();
  await expect(page.getByText('Saved to My Signatures.')).toBeVisible();
  await ws.getByRole('button', { name: 'Save style' }).click();
  const styleDialog = page.getByRole('dialog', { name: 'Save this style' });
  await styleDialog.getByLabel('Style name').fill('Formal burgundy');
  await styleDialog.getByRole('button', { name: 'Save style' }).click();
  await expect(page.getByText('Saved to Saved Styles.')).toBeVisible();

  // Pay $0.99 (Stripe test stand-in) and the chosen format downloads.
  await ws.getByLabel('Export format').selectOption('pdf');
  await ws.getByRole('button', { name: 'Download Signature — $0.99' }).click();
  const pay = page.getByRole('dialog', { name: 'Pay $0.99 & Unlock' });
  const [pdf] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    pay.getByRole('button', { name: 'Pay with test card' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  const ready = page.getByRole('dialog', { name: 'Your Custom Signature Is Ready' });
  await expect(ready).toBeVisible({ timeout: 20_000 });
  await ready.getByRole('button', { name: 'Close' }).click();

  // My Signatures: the purchase is clearly separate from drafts; archive and restore.
  await page
    .getByRole('navigation', { name: 'Signature Studio' })
    .getByRole('link', { name: 'My Signatures' })
    .click();
  const lib = page.getByTestId('my-signatures');
  await expect(lib).toBeVisible({ timeout: 60_000 });
  await lib.getByRole('button', { name: 'Purchased', exact: true }).click();
  const card = lib.getByRole('listitem').filter({ hasText: 'My Signature — Formal' });
  await expect(card.getByText('Purchased · Available for download')).toBeVisible();
  await expect(card.getByText('PNG, SVG, PDF, JPG')).toBeVisible();
  await card.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByText('Success: Archived.')).toBeVisible();
  await lib.getByRole('button', { name: 'Archived', exact: true }).click();
  await lib
    .getByRole('listitem')
    .filter({ hasText: 'My Signature — Formal' })
    .getByRole('button', { name: 'Restore' })
    .click();
  await expect(page.getByText('Success: Restored.')).toBeVisible();

  // A purchased design downloads again at no charge from its own page.
  await lib.getByRole('button', { name: 'All', exact: true }).click();
  await lib
    .getByRole('listitem')
    .filter({ hasText: 'My Signature — Formal' })
    .getByRole('link', { name: 'Edit My Signature — Formal' })
    .click();
  await expect(page.getByRole('button', { name: 'Download Signature', exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('button', { name: 'Use in Signature Tender' })).toBeVisible();
  const [again] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Signature', exact: true }).click(),
  ]);
  expect(again.suggestedFilename()).toMatch(/\.png$/);
  const purchases =
    await sql`select count(*)::int as n from signature_purchases p join "user" u on u.id = p.owner_user_id where u.email = ${email} and p.payment_status = 'paid'`;
  expect(purchases[0]!.n).toBe(1);
  // Changing it is a new design, disclosed before any payment.
  await page.getByRole('radio', { name: 'Forest green' }).click();
  await expect(page.getByText('You changed a signature you already bought')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download Signature — $0.99' })).toBeVisible();

  // Templates keep the customer's text. Leaving unsaved work asks first.
  page.on('dialog', (d) => {
    expect(d.message()).toContain('Leave the editor?');
    void d.accept();
  });
  await page
    .getByRole('navigation', { name: 'Signature Studio' })
    .getByRole('link', { name: 'Signature Templates' })
    .click();
  await expect(page.getByTestId('template-gallery')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Formal', exact: true }).click();
  await page.getByRole('link', { name: 'Use the Notary template' }).click();
  await expect(page.getByTestId('studio-workspace').getByLabel('Font style')).toHaveValue(
    'pinyon-script',
    { timeout: 60_000 },
  );
  await expect(page.getByTestId('studio-workspace').getByLabel('Your name')).toHaveValue(
    'Jordan Ellis',
  );

  // Saved Styles apply settings, not artwork.
  await page
    .getByRole('navigation', { name: 'Signature Studio' })
    .getByRole('link', { name: 'Saved Styles' })
    .click();
  const styles = page.getByTestId('saved-styles');
  await expect(styles.getByText('Formal burgundy')).toBeVisible({ timeout: 60_000 });
  await styles.getByRole('link', { name: 'Apply' }).click();
  await expect(page.getByTestId('studio-workspace').getByLabel('Font style')).toHaveValue(
    'allura',
    { timeout: 60_000 },
  );
  await expect(page.getByRole('radio', { name: 'Burgundy' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});
