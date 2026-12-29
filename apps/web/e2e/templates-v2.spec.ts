import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';
const sql = postgres(OWNER, { max: 1, onnotice: () => {} });

test.beforeAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'test', 'staging']} where key = 'app_v2_enabled'`;
});
test.afterAll(async () => {
  await sql`update feature_flags set environments = ${['development', 'staging']} where key = 'app_v2_enabled'`;
  await sql.end();
});

test('Templates: browse, filter, favourite, preview, use, customize and publish', async ({
  page,
}) => {
  test.setTimeout(420_000);
  page.on('dialog', (d) => void d.accept());
  await signUpWithWorkspace(page, 'Jordan Ellis', 'Ellis Studio');
  await page.goto('/app/templates');
  await expect(page.getByRole('heading', { name: 'Templates', level: 1 })).toBeVisible({
    timeout: 60_000,
  });
  const ui = page.getByTestId('templates-v2');
  await page.waitForLoadState('networkidle');
  for (const c of [
    'Browse Templates',
    'My Templates',
    'Team Templates',
    'Create Template',
    'Template Library',
  ])
    await expect(
      ui.getByRole('navigation', { name: 'Template views' }).getByText(c, { exact: true }),
    ).toBeVisible();

  // Categories with real counts.
  const cats = ui.getByRole('complementary', { name: 'Categories' });
  await expect(cats.getByRole('button', { name: /^All Templates 30$/ })).toBeVisible();
  await cats.getByRole('button', { name: /^Contracts 5$/ }).click();
  await expect(ui.getByTestId('template-grid').getByRole('article')).toHaveCount(5, {
    timeout: 30_000,
  });
  await cats.getByRole('button', { name: /^Sales Agreements 2$/ }).click();
  await expect(ui.getByTestId('template-grid').getByRole('article')).toHaveCount(2, {
    timeout: 30_000,
  });
  await cats.getByRole('button', { name: /^All Templates/ }).click();
  await expect(ui.getByTestId('template-grid').getByRole('article')).toHaveCount(24, {
    timeout: 30_000,
  });

  // Search (debounced, server-side).
  await ui.getByLabel('Search templates').fill('tenancy');
  await expect(ui.getByTestId('template-grid').getByRole('article')).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(ui.getByRole('article', { name: 'Basic Lease Template' })).toBeVisible();
  await ui.getByRole('button', { name: 'Clear search' }).click();
  await expect(ui.getByTestId('template-grid').getByRole('article')).toHaveCount(24, {
    timeout: 30_000,
  });

  // Filters: sequential signing.
  await ui.getByRole('button', { name: /^Filter/ }).click();
  const fd = page.getByRole('dialog', { name: 'Filter templates' });
  await fd.getByLabel('Sequential Signing').check();
  await fd.getByRole('button', { name: 'Apply' }).click();
  await expect(ui.getByRole('article', { name: 'Employment Offer Letter' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(ui.getByRole('button', { name: 'Filter, 1 active' })).toBeVisible();
  await ui.getByRole('button', { name: /^Filter/ }).click();
  await page
    .getByRole('dialog', { name: 'Filter templates' })
    .getByRole('button', { name: 'Reset' })
    .click();
  await expect(ui.getByRole('button', { name: 'Filter', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page).not.toHaveURL(/signers=/);

  // List view, remembered.
  await ui.getByRole('button', { name: 'List view' }).click();
  await expect(ui.getByTestId('template-list')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('template-list')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Grid view' }).click();

  // Favourite, then the Favorites tab.
  await page.getByLabel('Search templates').fill('Sales Agreement');
  await expect(page.getByRole('article', { name: 'Sales Agreement' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Add Sales Agreement to favorites' }).first().click();
  await expect(
    page.getByRole('button', { name: 'Remove Sales Agreement from favorites' }).first(),
  ).toBeVisible();
  await page.getByRole('tab', { name: /Favorites/ }).click();
  await expect(page.getByTestId('template-grid').getByRole('article')).toHaveCount(1, {
    timeout: 30_000,
  });
  await page.getByRole('tab', { name: /^All/ }).click();

  // Preview a real template.
  await page.getByRole('button', { name: 'Preview Sales Agreement' }).click();
  const preview = page.getByTestId('template-preview');
  await expect(preview.getByRole('heading', { name: 'Sales Agreement' })).toBeVisible();
  await expect(preview.getByText('Seller, Buyer')).toBeVisible();
  await expect(preview.getByText(/not legal advice/)).toBeVisible();
  await preview.getByRole('button', { name: 'Open the full preview of Sales Agreement' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Sales Agreement' }).getByRole('img', { name: /Page 1 of/ }),
  ).toBeVisible({ timeout: 30_000 });
  await page
    .getByRole('dialog', { name: 'Sales Agreement' })
    .getByRole('button', { name: 'Close' })
    .click();

  // Use This Template: fill in, map roles, land in the Send for Signature steps.
  await preview.getByRole('link', { name: 'Use This Template' }).click();
  await expect(page.getByRole('heading', { name: 'Use “Sales Agreement”' })).toBeVisible({
    timeout: 60_000,
  });
  await page.getByLabel('Seller name', { exact: true }).fill('Jordan Ellis');
  await page.getByLabel('Seller email', { exact: true }).fill('jordan.seller@example.test');
  await page.getByLabel('Buyer name', { exact: true }).fill('Morgan Reed');
  await page.getByLabel('Buyer email', { exact: true }).fill('morgan.buyer@example.test');
  await page.getByRole('button', { name: 'Create document' }).click();
  // Required details are checked before anything is created.
  await expect(page).toHaveURL(/library\/sales-agreement\/use/);
  await page.getByLabel(/^Seller Name/).fill('Jordan Ellis');
  await page.getByLabel(/^Buyer Name/).fill('Morgan Reed');
  await page.getByLabel(/^Effective Date/).fill('2027-03-01');
  await page.getByLabel(/^Goods or Services Sold/).fill('Twelve hand-built oak chairs');
  await page.getByLabel(/^Total Price/).fill('2400');
  await page.getByLabel(/^Payment Terms/).selectOption('Net 30');
  await page.getByLabel(/^Governing Law/).fill('Texas');
  await page.getByRole('button', { name: 'Create document' }).click();
  await expect(page).toHaveURL(/prepare\/document/, { timeout: 60_000 });
  await expect(page.getByTestId('send-popup')).toBeVisible();
  await expect(page.getByLabel('Full name').first()).toHaveValue(/Jordan Ellis|Morgan Reed/);
  const used =
    await sql`select count(*)::int as n from template_usage where library_slug = 'sales-agreement' and action = 'use'`;
  expect(used[0]!.n).toBeGreaterThanOrEqual(1);

  // Customize: a private copy in the seven-step editor.
  await page.goto('/app/templates?sel=lib:service-agreement&q=service');
  await expect(
    page.getByTestId('template-preview').getByRole('heading', { name: 'Service Agreement' }),
  ).toBeVisible({ timeout: 60_000 });
  await page
    .getByTestId('template-preview')
    .getByRole('button', { name: 'Customize Template' })
    .click();
  await expect(page).toHaveURL(/\/app\/templates\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const steps = page.getByRole('navigation', { name: 'Template sections' });
  for (const s of [
    '1. Details',
    '2. Source Document',
    '3. Fill-in Details',
    '4. Signer Roles',
    '5. Field Placement',
    '6. Settings',
    '7. Preview & Publish',
  ])
    await expect(steps.getByRole('link', { name: s })).toBeVisible();
  await steps.getByRole('link', { name: '3. Fill-in Details' }).click();
  await expect(
    page.getByTestId('variables-editor').getByRole('button', { name: /Customer Name/ }),
  ).toBeVisible({ timeout: 60_000 });
  await steps.getByRole('link', { name: '7. Preview & Publish' }).click();
  await expect(page.getByTestId('template-preview-pages')).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole('button', { name: /Publish/ })
    .first()
    .click();
  await expect(page.getByText(/published/i).first()).toBeVisible({ timeout: 30_000 });

  // My Templates shows it.
  await page.goto('/app/templates?source=mine');
  await expect(page.getByRole('article', { name: 'Service Agreement' })).toBeVisible({
    timeout: 60_000,
  });

  // Create Template offers the other ways to start.
  await page.goto('/app/templates/new');
  await expect(page.getByTestId('other-starts')).toBeVisible({ timeout: 60_000 });
});
