import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, schema } from '@st/db';
import {
  beginCheckout,
  createWorkspace,
  formatMoney,
  getBillingOverview,
  getPricingWorkbook,
  listPricingHistory,
  localizedCatalog,
  releasePrices,
  setMarketStatus,
  setWorkbookPrice,
  withdrawPrices,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const owner_ = createDb(OWNER_URL, { max: 2 });
// A market used only by this file, so other tests never see its prices.
const CC = 'TO';
let staff: string, customer: string;

beforeAll(async () => {
  staff = await makeUser('wb_staff');
  customer = await makeUser('wb_customer');
  await owner_.db.insert(schema.platformAdmins).values({ userId: staff, role: 'founder' });
  await owner_.db.execute(sql`insert into pricing_markets (country_code, name, currency, status)
    values (${CC}, 'Tonga', 'TOP', 'pending_verification')
    on conflict (country_code) do update set status = 'pending_verification', currency = 'TOP'`);
  await owner_.db.execute(sql`update app_config set value = '{"enabled": false}'::jsonb
    where key = 'pricing.local_checkout'`);
});
afterAll(async () => {
  await owner_.db.execute(
    sql`update pricing_markets set status = 'pending_verification' where country_code = ${CC}`,
  );
  await close();
  await owner_.close();
});

describe('Founder Admin price workbook', () => {
  it('edits a cell as one draft, releases it, and keeps it off the site until checkout opens', async () => {
    await expect(
      setWorkbookPrice(
        db,
        { userId: customer },
        {
          countryCode: CC,
          productCode: 'single_request',
          amount: 5,
          reason: 'not staff',
        },
      ),
    ).rejects.toThrow(/staff/);

    const a = await setWorkbookPrice(
      db,
      { userId: staff },
      {
        countryCode: CC,
        productCode: 'single_request',
        amount: 5,
        reason: 'first try',
      },
    );
    const b = await setWorkbookPrice(
      db,
      { userId: staff },
      {
        countryCode: CC,
        productCode: 'single_request',
        amount: 4.5,
        reason: 'second try',
      },
    );
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ status: 'draft', currency: 'TOP', unitAmount: 450, credits: 1 });

    const plan = await setWorkbookPrice(
      db,
      { userId: staff },
      {
        countryCode: CC,
        productCode: 'plan:starter:month',
        amount: 20,
        overage: 2,
        includedRequests: 10,
        reason: 'plan',
      },
    );
    expect(plan).toMatchObject({ unitAmount: 2000, overageAmount: 200, includedRequests: 10 });

    const wb = await getPricingWorkbook(db, { userId: staff });
    const row = wb.rows.find((r) => r.countryCode === CC)!;
    expect(row.cells.single_request!.pending!.id).toBe(a.id);
    expect(wb.rows[0]!.countryCode).toBe('US');

    expect(await withdrawPrices(db, { userId: staff }, [plan.id], 'not needed')).toBe(1);
    const r = await releasePrices(db, { userId: staff }, [a.id], { confirm: true });
    expect(r).toEqual({ released: 1, failed: [] });
    const [live] = await owner_.db.execute(
      sql`select status, approved_by from price_versions where id = ${a.id}`,
    );
    expect(live).toMatchObject({ status: 'active', approved_by: staff });

    // Released, but the market is not open for checkout: customers still see dollars.
    expect((await localizedCatalog(db, CC)).prices.single_request!.currency).toBe('USD');
    // Opening a non-dollar market waits for local-currency checkout.
    const s = await setMarketStatus(db, { userId: staff }, [CC], 'checkout_enabled', 'go live');
    expect(s.changed).toBe(0);
    expect(s.skipped[0]!.message).toMatch(/Local-currency checkout/);
    await expect(setMarketStatus(db, { userId: staff }, [CC], 'restricted', '')).rejects.toThrow(
      /reason/,
    );
    const ok = await setMarketStatus(db, { userId: staff }, [CC, 'US'], 'disabled', 'test');
    expect(ok.changed).toBe(1);
    expect(ok.skipped[0]!.countryCode).toBe('US');

    const history = await listPricingHistory(db, { userId: staff }, 50);
    const actions = history.map((h) => h.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'pricing.draft_created',
        'pricing.draft_updated',
        'pricing.approved',
        'pricing.published',
        'market.status_changed',
      ]),
    );
    await expect(listPricingHistory(db, { userId: customer })).rejects.toThrow(/staff/);
  });

  it('charges the approved local price once local checkout is on and the market is open', async () => {
    // The TOP per-request price released above (4.50) is active.
    await owner_.db.execute(
      sql`update pricing_markets set status = 'pending_verification' where country_code = ${CC}`,
    );
    const ws = (await createWorkspace(db, { userId: customer }, { name: 'Tonga shop' })).id;
    const buy = () =>
      beginCheckout(db, { userId: customer }, ws, {
        kind: 'credits',
        priceCode: 'single_request',
        countryCode: CC,
      });
    // Market not open: dollars.
    expect((await buy()).lineItem.currency.toUpperCase()).toBe('USD');

    // Market open but local checkout switched off: dollars.
    await owner_.db.execute(
      sql`update pricing_markets set status = 'checkout_enabled' where country_code = ${CC}`,
    );
    expect((await buy()).lineItem.currency.toUpperCase()).toBe('USD');

    await owner_.db.execute(sql`insert into app_config (key, value) values
      ('pricing.local_checkout', '{"enabled": true}'::jsonb)
      on conflict (key) do update set value = excluded.value`);
    try {
      const plan = await buy();
      expect(plan.lineItem).toMatchObject({ amountCents: 450, currency: 'TOP' });
      const [pay] = await owner_.db.execute(
        sql`select amount_cents, currency, billing_country, price_version_id from payments where id = ${plan.paymentId}`,
      );
      expect(pay).toMatchObject({ amount_cents: 450, currency: 'TOP', billing_country: CC });
      expect(pay!.price_version_id).toBeTruthy();
      // The billing page shows the same price.
      const o = await getBillingOverview(db, { userId: customer }, ws, CC);
      const single = o.prices.find((p) => p.code === 'single_request')!;
      expect(formatMoney(single.amountCents, single.currency)).toMatch(/4\.50/);
      expect(single.currency).toBe('TOP');

      // A disabled market cannot buy.
      await owner_.db.execute(
        sql`update pricing_markets set status = 'disabled' where country_code = ${CC}`,
      );
      await expect(buy()).rejects.toThrow(/not available/);
    } finally {
      await owner_.db.execute(sql`update app_config set value = '{"enabled": false}'::jsonb
        where key = 'pricing.local_checkout'`);
    }
  });
});
