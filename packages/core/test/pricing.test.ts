import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, schema } from '@st/db';
import {
  toMinorUnits,
  formatMinor,
  minorUnitDigits,
  parsePriceBook,
  PRICE_BOOK_PRODUCTS,
  createPriceDraft,
  submitPriceForApproval,
  approvePrice,
  publishPrice,
  archivePrice,
  discardPriceDraft,
  activateScheduledPrices,
  importPriceBook,
  createWorkspace,
  beginCheckout,
  linkStripeCustomer,
  attachCheckoutSession,
  applyCheckoutCompleted,
  applySubscription,
  applyInvoice,
  getBillingOverview,
  getBalances,
  localizedCatalog,
  resolveCheckoutPrice,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';
import { withActor } from '@st/db';

const { db, close } = createDb(APP_URL, { max: 4 });
const owner_ = createDb(OWNER_URL, { max: 2 });
const RUN = Date.now().toString(36);
const PLAN = `zz${RUN.slice(-6).replace(/[^a-z]/g, 'q')}`;
let staff: string, staff2: string, customer: string;

beforeAll(async () => {
  staff = await makeUser('price_staff');
  staff2 = await makeUser('price_staff2');
  customer = await makeUser('price_customer');
  await owner_.db.insert(schema.platformAdmins).values([
    { userId: staff, role: 'founder' },
    { userId: staff2, role: 'technical' },
  ]);
  // A test-only plan, so publishing prices here never changes the plans other tests rely on.
  await owner_.db.insert(schema.subscriptionPlans).values({
    code: PLAN,
    name: 'Test plan',
    monthlyPriceCents: 500,
    includedRequests: 5,
    overagePriceCents: 100,
    sortOrder: 99,
  });
  await owner_.db.insert(schema.priceVersions).values({
    productCode: `plan:${PLAN}:month`,
    scope: 'global',
    currency: 'USD',
    unitAmount: 500,
    includedRequests: 5,
    overageAmount: 100,
    billingInterval: 'month',
    status: 'active',
    reason: 'test baseline',
  });
});
afterAll(async () => {
  // Hide the test-only plan so later suites (and the website tests) never list it.
  await owner_.db.execute(sql`update subscription_plans set active = false where code = ${PLAN}`);
  await owner_.db.execute(sql`update app_config set value = '{"twoPerson": false}'::jsonb
    where key = 'pricing.approval'`);
  await close();
  await owner_.close();
});

describe('currency rules', () => {
  it('converts major units to Stripe minor units per currency', () => {
    expect(toMinorUnits(29.990000000000002, 'USD')).toBe(2999);
    expect(toMinorUnits(1.54, 'gbp')).toBe(154);
    expect(toMinorUnits(325, 'JPY')).toBe(325);
    expect(toMinorUnits(2390, 'KRW')).toBe(2390);
    expect(toMinorUnits(252, 'ISK')).toBe(25200);
    expect(toMinorUnits(7300, 'UGX')).toBe(730000);
    expect(toMinorUnits(0.63, 'KWD')).toBe(630);
    expect(minorUnitDigits('VND')).toBe(0);
    expect(() => toMinorUnits(325.5, 'JPY')).toThrow(/decimals/);
    expect(() => toMinorUnits(252.5, 'ISK')).toThrow(/whole units/);
    expect(() => toMinorUnits(0.635, 'KWD')).toThrow(/end in 0/);
    expect(() => toMinorUnits(-1, 'USD')).toThrow();
  });

  it('formats amounts with the right decimals and symbol', () => {
    expect(formatMinor(199, 'USD')).toBe('$1.99');
    expect(formatMinor(325, 'JPY')).toBe('¥325');
    expect(formatMinor(25200, 'ISK')).toMatch(/252$/);
    expect(formatMinor(231000, 'NGN')).toBe('₦2,310');
    expect(formatMinor(15700, 'INR')).toBe('₹157');
    expect(formatMinor(154, 'GBP')).toBe('£1.54');
    expect(formatMinor(287, 'CAD')).toBe('CA$2.87');
  });
});

const HEAD = [
  'Country / territory',
  'ISO2',
  'Reference currency',
  'Pricing band',
  'Band multiplier',
  'USD→local FX (Dec 10)',
  'Rounding increment',
  'Checkout readiness',
  'Tax/Legal readiness',
  'Pay-as-you-go / request',
  '5 credits',
  '10 credits',
  '25 credits',
  '100 credits',
  'Starter / month (10)',
  'Business / month (35)',
  'Team / month (90)',
  'Starter overage',
  'Business overage',
  'Team overage',
  'Studio design',
];
const US = [
  'United States',
  'US',
  'USD',
  'Standard',
  1,
  1,
  0.01,
  'VERIFY',
  'Review required',
  1.99,
  8.49,
  14.99,
  29.99,
  99.99,
  8.99,
  22.99,
  49.99,
  0.99,
  0.79,
  0.69,
  0.99,
];
const GB = [
  'United Kingdom',
  'GB',
  'GBP',
  'Standard',
  1,
  0.772,
  0.01,
  'VERIFY',
  'Review required',
  1.54,
  6.56,
  11.58,
  23.16,
  77.2,
  6.95,
  17.75,
  38.6,
  0.77,
  0.61,
  0.54,
  0.77,
];
const JP = [
  'Japan',
  'JP',
  'JPY',
  'Standard',
  1,
  161.45,
  5,
  'VERIFY',
  'Review required',
  325,
  1375,
  2425,
  4845,
  16145,
  1455,
  3715,
  8075,
  160,
  130,
  115,
  160,
];
const BG = [
  'Bulgaria',
  'BG',
  'BGN',
  'Standard',
  1,
  null,
  null,
  'USD FALLBACK — local FX',
  'Review required',
  ...Array(12).fill(null),
];
const RU = [
  'Russian Federation',
  'RU',
  'RUB',
  'Standard',
  1,
  null,
  null,
  'HOLD — legal/payment review',
  'Review required',
  ...Array(12).fill(null),
];

describe('price book parsing', () => {
  it('reads valid rows as drafts and flags rows that need review', () => {
    const r = parsePriceBook([HEAD, US, GB, JP, BG, RU], { fxAsOf: '2026-12-10 17:00 UTC' });
    expect(r.summary).toMatchObject({ markets: 5, pricedMarkets: 3, errors: 0 });
    expect(r.summary.prices).toBe(3 * PRICE_BOOK_PRODUCTS.length);
    const gb = r.markets.find((m) => m.countryCode === 'GB')!;
    expect(gb.prices.find((p) => p.product === 'plan:starter:month')).toMatchObject({
      unitAmount: 695,
      includedRequests: 10,
      overageAmount: 77,
    });
    expect(r.markets.find((m) => m.countryCode === 'JP')!.prices[0]!.unitAmount).toBe(325);
    const bg = r.markets.find((m) => m.countryCode === 'BG')!;
    expect(bg.currency).toBe('EUR');
    expect(bg.needsReview.join(' ')).toMatch(/euro/);
    expect(r.markets.find((m) => m.countryCode === 'RU')!.initialStatus).toBe('disabled');
    expect(gb.initialStatus).toBe('pending_verification');
  });

  it('rounds local prices up to whole units when asked, never the U.S. baseline', () => {
    const r = parsePriceBook([HEAD, US, GB, JP], {}, { roundUpToWhole: true });
    const gb = r.markets.find((m) => m.countryCode === 'GB')!;
    expect(gb.prices.find((p) => p.product === 'single_request')!.unitAmount).toBe(200);
    const starter = gb.prices.find((p) => p.product === 'plan:starter:month')!;
    expect(starter).toMatchObject({ unitAmount: 700, overageAmount: 100 });
    expect(gb.needsReview.join(' ')).toMatch(/rounds up from 0.61 to 1/);
    expect(r.markets.find((m) => m.countryCode === 'JP')!.prices[0]!.unitAmount).toBe(325);
    expect(r.markets.find((m) => m.countryCode === 'US')!.prices[0]!.unitAmount).toBe(199);
    const exempt = parsePriceBook(
      [HEAD, GB],
      {},
      { roundUpToWhole: true, roundingExempt: ['GBP'] },
    );
    expect(exempt.markets[0]!.prices[0]!.unitAmount).toBe(154);
    // Dinar currencies keep the workbook's amounts by default (one dinar is about $3).
    const KW = ['Kuwait', 'KW', 'KWD', ...GB.slice(3)];
    const kw = parsePriceBook([HEAD, KW], {}, { roundUpToWhole: true });
    expect(kw.markets[0]!.currency).toBe('KWD');
    expect(kw.markets[0]!.prices[0]!.unitAmount).toBe(1540);
  });

  it('rejects a workbook with missing columns, duplicates or a changed U.S. row', () => {
    expect(parsePriceBook([HEAD.slice(0, 10), US]).summary.errors).toBe(1);
    expect(parsePriceBook([HEAD, GB, GB]).issues[0]!.message).toMatch(/more than once/);
    const badUs = [...US];
    badUs[9] = 2.49;
    expect(parsePriceBook([HEAD, badUs]).issues.some((i) => /U.S. baseline/.test(i.message))).toBe(
      true,
    );
    const neg = [...GB];
    neg[10] = -5;
    expect(parsePriceBook([HEAD, neg]).summary.errors).toBe(1);
  });
});

describe('price versions', () => {
  it('only lets pricing staff create drafts', async () => {
    await expect(
      createPriceDraft(
        db,
        { userId: customer },
        {
          productCode: 'single_request',
          currency: 'USD',
          amount: 0.01,
          reason: 'sneaky',
        },
      ),
    ).rejects.toThrow(/staff/);
  });

  it('fixes a price once it leaves draft and keeps an append-only history', async () => {
    const d = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: `plan:${PLAN}:month`,
        currency: 'USD',
        amount: 4,
        overage: 0.5,
        includedRequests: 6,
        reason: 'Test draft',
      },
    );
    await submitPriceForApproval(db, { userId: staff }, d.id);
    await expect(
      withActor(db, { userId: staff }, (tx) =>
        tx.execute(sql`update price_versions set unit_amount = 1 where id = ${d.id}::uuid`),
      ),
    ).rejects.toThrow();
    const err = await owner_.db
      .execute(sql`delete from pricing_audit_events where price_version_id = ${d.id}::uuid`)
      .catch((e: { cause?: { message?: string } }) => e);
    expect((err as { cause?: { message?: string } }).cause?.message).toMatch(/append-only/);
    await archivePrice(db, { userId: staff }, d.id, 'test cleanup');
  });

  it('enforces two-person approval when it is switched on', async () => {
    await owner_.db.execute(sql`update app_config set value = '{"twoPerson": true}'::jsonb
      where key = 'pricing.approval'`);
    const d = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: 'bundle_5',
        scope: 'country',
        countryCode: 'US',
        currency: 'USD',
        amount: 8.49,
        reason: 'Two-person test',
      },
    );
    await submitPriceForApproval(db, { userId: staff }, d.id);
    await expect(approvePrice(db, { userId: staff }, d.id)).rejects.toThrow(/Another staff/);
    const ok = await approvePrice(db, { userId: staff2 }, d.id);
    expect(ok.approvedBy).toBe(staff2);
    await archivePrice(db, { userId: staff }, d.id, 'test cleanup');
    await owner_.db.execute(sql`update app_config set value = '{"twoPerson": false}'::jsonb
      where key = 'pricing.approval'`);
  });

  it('refuses to publish an unapproved price and lets drafts be discarded', async () => {
    const d = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: 'studio_design',
        currency: 'USD',
        amount: 0.99,
        reason: 'Discard test',
      },
    );
    await expect(publishPrice(db, { userId: staff }, d.id, { confirm: true })).rejects.toThrow(
      /approved/,
    );
    await discardPriceDraft(db, { userId: staff }, d.id);
  });
});

describe('existing subscribers keep their terms', () => {
  it('a published plan price applies to new subscribers only', async () => {
    const ws = (await createWorkspace(db, { userId: customer }, { name: 'Grandfathered' })).id;
    const plan = await beginCheckout(db, { userId: customer }, ws, {
      kind: 'subscription',
      planCode: PLAN,
    });
    const cus = `cus_gf${RUN}`;
    await linkStripeCustomer(db, { userId: customer }, ws, cus);
    const sid = `cs_test_gf_${RUN}`;
    await attachCheckoutSession(db, { userId: customer }, plan.paymentId, sid);
    await applyCheckoutCompleted(db, {
      sessionId: sid,
      mode: 'subscription',
      paymentStatus: 'paid',
      amountSubtotal: 500,
      currency: 'usd',
      paymentIntentId: null,
      invoiceId: null,
      customerId: cus,
      subscriptionId: `sub_gf_${RUN}`,
    });
    const start = new Date();
    const end = new Date(Date.now() + 30 * 86_400_000);
    const sub = {
      subscriptionId: `sub_gf_${RUN}`,
      customerId: cus,
      status: 'active',
      planCode: PLAN,
      workspaceId: ws,
      currentPeriodStart: start,
      currentPeriodEnd: end,
      cancelAtPeriodEnd: false,
      deleted: false,
    };
    await applySubscription(db, sub);
    const inv = {
      customerId: cus,
      number: null,
      status: 'paid',
      description: null,
      amountDue: 500,
      amountPaid: 500,
      currency: 'usd',
      hostedUrl: null,
      pdfUrl: null,
      createdAt: new Date(),
      subscriptionId: `sub_gf_${RUN}`,
      planCode: PLAN,
      periodStart: start,
      periodEnd: end,
    };
    await applyInvoice(db, {
      ...inv,
      invoiceId: `in_gf1_${RUN}`,
      billingReason: 'subscription_create',
    });
    const [payment] = await owner_.db.execute(
      sql`select price_version_id from payments where id = ${plan.paymentId}::uuid`,
    );
    expect(payment!.price_version_id).toBeTruthy();

    // Staff publish a new price for the plan: $4.00, 6 requests, $0.50 extra.
    const d = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: `plan:${PLAN}:month`,
        currency: 'USD',
        amount: 4,
        overage: 0.5,
        includedRequests: 6,
        reason: 'New plan price',
      },
    );
    await submitPriceForApproval(db, { userId: staff }, d.id);
    await approvePrice(db, { userId: staff }, d.id);
    const live = await publishPrice(db, { userId: staff }, d.id, { confirm: true });
    expect(live.status).toBe('active');
    const [legacy] = await owner_.db
      .select()
      .from(schema.subscriptionPlans)
      .where(sql`code = ${PLAN}`);
    expect(legacy).toMatchObject({
      monthlyPriceCents: 400,
      includedRequests: 6,
      overagePriceCents: 50,
    });

    // The existing subscriber still pays $1.00 per extra request and renews with 5 requests.
    await applySubscription(db, sub);
    const overview = await getBillingOverview(db, { userId: customer }, ws);
    expect(overview.requestPrice).toMatchObject({ amountCents: 100, source: 'overage' });
    const end2 = new Date(end.getTime() + 30 * 86_400_000);
    await applyInvoice(db, {
      ...inv,
      invoiceId: `in_gf2_${RUN}`,
      billingReason: 'subscription_cycle',
      periodStart: end,
      periodEnd: end2,
    });
    const bal = await withActor(db, { userId: customer }, (tx) => getBalances(tx, ws));
    expect(bal.allowance).toBe(5);

    // A new subscriber gets the published terms.
    const ws2 = (await createWorkspace(db, { userId: customer }, { name: 'New subscriber' })).id;
    const plan2 = await beginCheckout(db, { userId: customer }, ws2, {
      kind: 'subscription',
      planCode: PLAN,
    });
    expect(plan2.lineItem.amountCents).toBe(400);
    const [p2] = await owner_.db.execute(
      sql`select price_version_id from payments where id = ${plan2.paymentId}::uuid`,
    );
    expect(p2!.price_version_id).toBe(live.id);
  });

  it('activates a scheduled price when its time comes', async () => {
    const d = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: `plan:${PLAN}:month`,
        currency: 'USD',
        amount: 4.5,
        overage: 0.5,
        includedRequests: 6,
        reason: 'Scheduled change',
      },
    );
    await submitPriceForApproval(db, { userId: staff }, d.id);
    await approvePrice(db, { userId: staff }, d.id);
    const when = new Date(Date.now() + 60_000);
    const s = await publishPrice(db, { userId: staff }, d.id, {
      effectiveStart: when,
      confirm: true,
    });
    expect(s.status).toBe('scheduled');
    expect(await activateScheduledPrices(db, new Date())).toBe(0);
    expect(await activateScheduledPrices(db, new Date(Date.now() + 120_000))).toBe(1);
    const [legacy] = await owner_.db
      .select()
      .from(schema.subscriptionPlans)
      .where(sql`code = ${PLAN}`);
    expect(legacy!.monthlyPriceCents).toBe(450);
  });
});

describe('price book import', () => {
  it('imports drafts once, never touches live prices, and repeats safely', async () => {
    const book = parsePriceBook([HEAD, US, GB, JP, RU], {
      fxAsOf: '2026-12-10 17:00 UTC',
      fxSource: 'test',
    });
    const activeBefore = await owner_.db.execute(
      sql`select id, unit_amount from price_versions where status = 'active' order by id`,
    );
    const first = await importPriceBook(
      db,
      { userId: staff },
      { filename: 'book.xlsx', sha256: 'a' },
      book,
    );
    // Every price is accounted for exactly once (the test database may hold an earlier run).
    expect(first.draftsCreated + first.draftsUpdated + first.unchanged + first.skippedPending).toBe(
      3 * PRICE_BOOK_PRODUCTS.length,
    );
    const second = await importPriceBook(
      db,
      { userId: staff },
      { filename: 'book.xlsx', sha256: 'a' },
      book,
    );
    expect(second).toMatchObject({ draftsCreated: 0, draftsUpdated: 0, fxRatesRecorded: 0 });
    expect(second.unchanged + second.skippedPending).toBe(3 * PRICE_BOOK_PRODUCTS.length);
    // The U.S. row lands on the global USD prices, never as a duplicate U.S. country price.
    const usCountry = await owner_.db.execute(
      sql`select 1 from price_versions where country_code = 'US' and reason like 'Price book%'`,
    );
    expect(usCountry).toHaveLength(0);
    const activeAfter = await owner_.db.execute(
      sql`select id, unit_amount from price_versions where status = 'active' order by id`,
    );
    expect(activeAfter).toEqual(activeBefore);
    const markets = await owner_.db.execute(
      sql`select country_code, status from pricing_markets where country_code in ('GB','RU','US')
          order by country_code`,
    );
    expect(markets).toEqual([
      { country_code: 'GB', status: 'pending_verification' },
      { country_code: 'RU', status: 'disabled' },
      { country_code: 'US', status: 'checkout_enabled' },
    ]);
    await expect(
      importPriceBook(db, { userId: customer }, { filename: 'x', sha256: 'b' }, book),
    ).rejects.toThrow(/staff/);
  });

  it('will not publish a country price before its market is verified', async () => {
    const [gbDraft] = await owner_.db.execute(sql`select id from price_versions
      where country_code = 'GB' and product_code = 'single_request' and status = 'draft'`);
    await submitPriceForApproval(db, { userId: staff }, gbDraft!.id as string);
    await approvePrice(db, { userId: staff }, gbDraft!.id as string);
    await owner_.db.execute(
      sql`update pricing_markets set status = 'draft' where country_code = 'GB'`,
    );
    await expect(
      publishPrice(db, { userId: staff }, gbDraft!.id as string, { confirm: true }),
    ).rejects.toThrow(/Verify this market/);
    await archivePrice(db, { userId: staff }, gbDraft!.id as string, 'test cleanup');
    await owner_.db.execute(
      sql`update pricing_markets set status = 'pending_verification' where country_code = 'GB'`,
    );
  });

  it('shows an approved country price only once its market sells, priced on the server', async () => {
    await owner_.db.execute(sql`insert into pricing_markets (country_code, name, currency, status)
      values ('TV', 'Tuvalu', 'AUD', 'pending_verification')
      on conflict (country_code) do update set currency = 'AUD', status = 'pending_verification'`);
    const draft = await createPriceDraft(
      db,
      { userId: staff },
      {
        productCode: 'single_request',
        scope: 'country',
        countryCode: 'TV',
        currency: 'AUD',
        amount: 4,
        credits: 1,
        reason: 'test country price',
      },
    );
    await submitPriceForApproval(db, { userId: staff }, draft.id);
    await approvePrice(db, { userId: staff }, draft.id);
    await publishPrice(db, { userId: staff }, draft.id, { confirm: true });

    // Verified prices exist but the market is not open for checkout yet: still U.S. dollars.
    let tv = await localizedCatalog(db, 'TV');
    expect(tv.prices.single_request!.currency).toBe('USD');
    expect(tv.prices.single_request!.disclosure).toBe('Prices are in US dollars (USD).');

    await owner_.db.execute(
      sql`update pricing_markets set status = 'checkout_enabled' where country_code = 'TV'`,
    );
    tv = await localizedCatalog(db, 'TV');
    expect(tv.prices.single_request).toMatchObject({
      mode: 'country',
      currency: 'AUD',
      unitAmount: 400,
      display: 'A$4.00',
      priceVersionId: draft.id,
    });
    const checkout = await resolveCheckoutPrice(db, {
      productCode: 'single_request',
      countryCode: 'TV',
    });
    expect(checkout.unitAmount).toBe(400);
    // A made-up country code falls back to the U.S. price.
    const junk = await resolveCheckoutPrice(db, {
      productCode: 'single_request',
      countryCode: 'tv;',
    });
    expect(junk.countryCode).toBe('US');

    await owner_.db.execute(
      sql`update pricing_markets set status = 'pending_verification' where country_code = 'TV'`,
    );
  });
});
