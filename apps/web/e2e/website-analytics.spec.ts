import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { signUpWithWorkspace } from './auth';

const OWNER =
  process.env.TEST_DATABASE_URL_OWNER ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';

test('page views, clicks and product clicks are counted and shown in Website Analytics', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const sql = postgres(OWNER, { max: 1, onnotice: () => {} });
  const sum = async (q: ReturnType<typeof sql>) => ((await q) as unknown as { n: number }[])[0]!.n;
  const views = () =>
    sum(
      sql`select coalesce(sum(views), 0)::int as n from site_pageviews_daily where page = 'pricing'`,
    );
  const clicks = (target: string) =>
    sum(
      sql`select coalesce(sum(clicks), 0)::int as n from site_clicks_daily where target = ${target}`,
    );

  try {
    // An anonymous visitor: a page view for every page, a click on a product card and a link.
    const visitor = await browser.newPage();
    const v0 = await views();
    const c0 = await clicks('link:pricing');
    const pp = await clicks('product:price_single_request');
    await visitor.goto('/');
    const view = visitor.waitForResponse((r) => r.url().endsWith('/api/t/view'));
    await visitor
      .getByRole('navigation')
      .getByRole('link', { name: 'Pricing', exact: true })
      .first()
      .click();
    await expect(visitor).toHaveURL(/\/pricing/);
    await view;
    await expect.poll(views).toBeGreaterThan(v0);
    await expect.poll(() => clicks('link:pricing')).toBe(c0 + 1);
    const card = visitor.locator('[data-track="product:price_single_request"]');
    if (await card.count()) {
      await card.first().click();
      await expect.poll(() => clicks('product:price_single_request')).toBe(pp + 1);
    }
    // Counters are plain posts to fixed addresses: nothing about the visitor in the URL.
    const urls: string[] = [];
    visitor.on('request', (r) => {
      if (r.url().includes('/api/t/'))
        urls.push(new URL(r.url()).pathname + new URL(r.url()).search);
    });
    await visitor.goto('/compare');
    await expect.poll(() => urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toMatch(/^\/api\/t\/(visit|view|click)$/);
    await visitor.close();

    // The founder sees the numbers; customers can't open the page.
    const email = await signUpWithWorkspace(page, 'Web Founder', 'Web Founder Studio');
    const [u] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`;
    expect((await page.goto('/admin/website'))?.status()).toBe(404);
    await sql`insert into platform_admins (user_id, note, role) values (${u!.id}, 'e2e', 'founder')`;
    await sql`update "user" set two_factor_enabled = true where id = ${u!.id}`;
    await page.goto('/admin');
    await page
      .getByRole('navigation', { name: 'Admin' })
      .getByRole('link', { name: 'Website Analytics' })
      .click();
    await expect(page.getByRole('heading', { name: 'Website Analytics', level: 1 })).toBeVisible();
    await page.getByLabel('Date range').selectOption('this_year');
    await expect(page).toHaveURL(/range=this_year/);
    for (const h of [
      'Traffic Over Time',
      'Top Pages',
      'Product Clicks',
      'Traffic Sources',
      'Devices',
      'Countries',
      'Clicks by Page',
    ])
      await expect(page.getByRole('heading', { name: h })).toBeVisible();
    await expect(page.getByText('Page Views').first()).toBeVisible();
    if (process.env.SHOT_DIR) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `${process.env.SHOT_DIR}/website-analytics.png`,
        fullPage: true,
      });
    }
    const csv = await (await page.request.get('/admin/website/export?range=this_year')).text();
    expect(csv).toContain('Product clicks');
    expect(csv).not.toContain('@');
    await page.getByRole('link', { name: 'Clicks', exact: true }).click();
    await expect(page).toHaveURL(/trend=clicks/);
  } finally {
    await sql.end();
  }
});
