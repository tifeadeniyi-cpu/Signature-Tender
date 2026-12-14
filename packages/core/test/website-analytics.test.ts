import { describe, it, expect, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb } from '@st/db';
import {
  clickLabel,
  clickPage,
  countryCode,
  deviceType,
  getWebsiteAnalytics,
  isClickTarget,
  linkTarget,
  productCode,
  productFamily,
  recordClick,
  recordPageView,
  recordVisitDetail,
  resolvePeriod,
  websiteCsv,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 2 });
const owner_ = createDb(OWNER_URL, { max: 1 });
afterAll(async () => {
  await close();
  await owner_.close();
});

describe('website analytics', () => {
  it('reduces pages, links, devices and countries to coarse codes', () => {
    expect(clickPage('/app/billing?tab=plans')).toBe('app_billing');
    expect(clickPage('/app/documents/123')).toBe('app');
    expect(clickPage('/compare/docusign-alternative')).toBe('compare');
    expect(linkTarget('/pricing', 'signaturetender.com')).toBe('link:pricing');
    expect(linkTarget('https://signaturetender.com/sign-up?next=x', 'signaturetender.com')).toBe(
      'link:sign_up',
    );
    expect(linkTarget('https://www.linkedin.com/company/x', 'signaturetender.com')).toBe(
      'outbound',
    );
    expect(linkTarget('mailto:help@example.test', 'signaturetender.com')).toBe('email');
    expect(linkTarget('#studio', 'signaturetender.com')).toBeNull();
    expect(isClickTarget('product:plan_pro')).toBe(true);
    expect(isClickTarget('cta:hero_cta_clicked')).toBe(true);
    expect(isClickTarget('link:https://evil')).toBe(false);
    expect(isClickTarget('product:a@b.c')).toBe(false);
    expect(productCode('price', 'bundle_10')).toBe('product:price_bundle_10');
    expect(productCode('plan', 'Pro-Plus')).toBe('product:plan_pro_plus');
    expect(clickLabel('product:price_single_request')).toBe('Pay per request');
    expect(clickLabel('product:price_bundle_25')).toBe('25-credit pack');
    expect(clickLabel('product:plan_business')).toBe('Business plan');
    expect(clickLabel('link:pricing')).toBe('Link to Pricing');
    expect(productFamily('product:price_bundle_10')).toBe('Credit packs');
    expect(productFamily('product:studio_buy')).toBe('Signature Studio');
    expect(deviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148')).toBe(
      'mobile',
    );
    expect(deviceType('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceType('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130')).toBe('desktop');
    expect(countryCode('ng')).toBe('NG');
    expect(countryCode('not-a-country')).toBe('unknown');
  });

  it('records views, daily visitors, details and clicks, and reports them only to staff', async () => {
    const founder = await makeUser('wa_founder');
    const customer = await makeUser('wa_customer');
    await owner_.db.execute(
      sql`insert into platform_admins (user_id, role) values (${founder}, 'founder')`,
    );
    const p = resolvePeriod({ range: 'this_year' });
    const before = await getWebsiteAnalytics(db, { userId: founder }, p);

    // The app role can't read the raw tables.
    for (const t of [
      'site_pageviews_daily',
      'site_visitors_daily',
      'site_visitor_seen',
      'site_visitor_salt',
      'site_visit_details_daily',
      'site_clicks_daily',
    ])
      await expect(db.execute(sql.raw(`select * from ${t} limit 1`))).rejects.toThrow();

    // Page views: one visitor key twice counts one visitor; a second key counts another.
    const a = `key-a-${crypto.randomUUID()}`;
    const b = `key-b-${crypto.randomUUID()}`;
    await recordPageView(db, 'pricing', a);
    await recordPageView(db, 'home', a);
    await recordPageView(db, 'pricing', b);
    await recordPageView(db, '/app/documents/secret', b);

    // Visits with country and device.
    for (let i = 0; i < 6; i++)
      await recordVisitDetail(db, {
        page: 'home',
        source: 'search',
        country: 'US',
        device: 'mobile',
      });
    await recordVisitDetail(db, { page: 'pricing', source: 'social', country: 'NG', device: 'x' });

    // Clicks: valid codes counted, anything else dropped.
    await recordClick(db, 'pricing', 'product:plan_pro');
    await recordClick(db, 'pricing', 'product:plan_pro');
    await recordClick(db, 'app_billing', 'product:price_bundle_10');
    await recordClick(db, 'home', 'link:pricing');
    await recordClick(db, 'home', 'https://evil.example/?email=a@b.c');
    await expect(
      db.execute(sql`select st_track_click('home', 'free text from a visitor')`),
    ).resolves.toBeDefined();

    const w = await getWebsiteAnalytics(db, { userId: founder }, p);
    expect(w.kpi.views - before.kpi.views).toBe(4);
    expect(w.kpi.visitor_days - before.kpi.visitor_days).toBe(2);
    expect(w.kpi.visits - before.kpi.visits).toBe(7);
    expect(w.kpi.clicks - before.kpi.clicks).toBe(4);
    expect(w.kpi.product_clicks - before.kpi.product_clicks).toBe(3);
    expect(w.pages.find((r) => r.page === 'other')?.views).toBeGreaterThanOrEqual(1);
    expect(w.products.find((r) => r.target === 'product:plan_pro')?.clicks).toBeGreaterThanOrEqual(
      2,
    );
    expect(w.clicks.some((r) => r.target.includes('evil') || r.target.includes(' '))).toBe(false);
    // Countries under 5 visits fold into Other; unknown devices stay unknown.
    const codes = w.countries.map((c) => c.country);
    expect(codes).toContain('US');
    if (!before.countries.some((c) => c.country === 'NG')) expect(codes).not.toContain('NG');
    expect(w.devices.map((d) => d.device)).toContain('unknown');
    expect(w.series.reduce((n, s) => n + s.views, 0)).toBe(w.kpi.views);

    // Salted hashes don't hold the key, and only today's are kept.
    const [seen] = (await owner_.db.execute(
      sql`select count(*)::int as n, count(*) filter (where hash = ${a})::int as raw,
        count(distinct day)::int as days from site_visitor_seen`,
    )) as unknown as { n: number; raw: number; days: number }[];
    expect(seen!.raw).toBe(0);
    expect(seen!.days).toBe(1);

    // Customers get nothing.
    await expect(getWebsiteAnalytics(db, { userId: customer }, p)).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(websiteCsv(w).flat()).toContain('Product clicks');
  });
});
