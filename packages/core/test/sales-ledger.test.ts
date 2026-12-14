import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb } from '@st/db';
import {
  createWorkspace,
  createDocumentFromUpload,
  saveRecipients,
  saveFields,
  markReadyToSend,
  getDocument,
  sendForSignature,
  MemoryStorage,
  listLedger,
  getLedgerEntry,
  getDailyClosing,
  getLedgerProfit,
  getLedgerRecon,
  getLedgerSettings,
  addServiceCost,
  setLedgerThresholds,
  ledgerSavedViews,
  runLedgerChecks,
  recordPayout,
  formatLedgerMoney,
  ledgerCsvCell,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, makePdf } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const owner_ = createDb(OWNER_URL, { max: 1 });
const o = owner_.db;
const storage = new MemoryStorage();
const R = crypto.randomUUID().slice(0, 8);

let founder: string, analyst: string, customer: string, ws: string;
let packId: string, eurId: string, failedId: string, pendingId: string, requestId: string;
const now = new Date();
const period = { from: new Date(now.getTime() - 86_400_000), to: new Date(now.getTime() + 60_000) };

async function sendDoc(actorId: string) {
  const actor = { userId: actorId };
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    { workspaceId: ws, title: 'Secret deal', documentType: 'booking', filename: 'r.pdf', bytes: await makePdf(3) },
    { maxBytes: 5_000_000, maxPages: 10 },
  );
  await saveRecipients(db, actor, id, {
    signingOrderEnabled: false,
    recipients: [{ name: 'Rae', email: 'rae@example.test', role: 'signer', signingOrder: 1, authMethod: 'email_link' }],
  }, { maxSigners: 5 });
  const d = await getDocument(db, actor, id);
  await saveFields(db, actor, id, [
    { recipientId: d.recipients[0]!.id, type: 'signature', page: 1, x: 0.1, y: 0.7, width: 0.3, height: 0.06 },
  ]);
  await markReadyToSend(db, actor, id);
  return sendForSignature(db, storage, actor, id, { mode: 'test', testSigningEnabled: true });
}

beforeAll(async () => {
  founder = await makeUser('led_founder');
  analyst = await makeUser('led_analyst');
  customer = await makeUser('led_customer');
  await o.execute(sql`update "user" set name = 'Jordan Davis' where id = ${customer}`);
  await o.execute(sql`insert into platform_admins (user_id, role) values (${founder}, 'founder'), (${analyst}, 'analyst')`);
  ws = (await createWorkspace(db, { userId: customer }, { name: 'Davis & Partners' })).id;

  // A paid 10-credit pack in USD with its Stripe charge (fee 59c) and its credit grant.
  const [p1] = (await o.execute(sql`insert into payments (workspace_id, kind, status, description, price_code, credits, amount_cents, currency, paid_at, created_by, billing_country, stripe_payment_intent_id)
    values (${ws}, 'credits', 'paid', '10 credits', 'bundle_10', 10, 1990, 'usd', now(), ${customer}, 'US', ${'pi_led_1_' + R}) returning id`)) as unknown as { id: string }[];
  packId = p1!.id;
  await o.execute(sql`insert into payment_charges (id, stripe_payment_intent_id, payment_id, workspace_id, status, amount_cents, currency, card_brand, card_last4, fee_cents, net_cents, settlement_currency, charged_at)
    values (${'ch_led_1_' + R}, ${'pi_led_1_' + R}, ${packId}, ${ws}, 'succeeded', 1990, 'USD', 'visa', '4242', 59, 1931, 'USD', now())`);
  await o.execute(sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, payment_id, idempotency_key)
    values (${ws}, 'purchase', 'purchased', 10, ${packId}, ${'grant:' + packId})`);

  // A EUR pack, settled by Stripe in USD (2,000 EUR cents -> 2,180 US cents).
  const [p2] = (await o.execute(sql`insert into payments (workspace_id, kind, status, description, price_code, credits, amount_cents, currency, paid_at, created_by, billing_country, stripe_payment_intent_id)
    values (${ws}, 'credits', 'paid', '10 credits', 'bundle_10', 10, 2000, 'eur', now(), ${customer}, 'DE', ${'pi_led_2_' + R}) returning id`)) as unknown as { id: string }[];
  eurId = p2!.id;
  await o.execute(sql`insert into payment_charges (id, stripe_payment_intent_id, payment_id, workspace_id, status, amount_cents, currency, fee_cents, net_cents, settlement_currency, settlement_amount_cents, exchange_rate, charged_at)
    values (${'ch_led_2_' + R}, ${'pi_led_2_' + R}, ${eurId}, ${ws}, 'succeeded', 2000, 'EUR', 90, 2090, 'USD', 2180, 1.09, now())`);
  await o.execute(sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, payment_id, idempotency_key)
    values (${ws}, 'purchase', 'purchased', 10, ${eurId}, ${'grant:' + eurId})`);

  // A failed and a pending payment: listed, never counted as sales.
  const [p3] = (await o.execute(sql`insert into payments (workspace_id, kind, status, description, price_code, credits, amount_cents, currency, created_by)
    values (${ws}, 'credits', 'failed', '5 credits', 'bundle_5', 5, 999, 'usd', ${customer}) returning id`)) as unknown as { id: string }[];
  failedId = p3!.id;
  const [p4] = (await o.execute(sql`insert into payments (workspace_id, kind, status, description, price_code, credits, amount_cents, currency, created_by)
    values (${ws}, 'credits', 'pending', '5 credits', 'bundle_5', 5, 999, 'usd', ${customer}) returning id`)) as unknown as { id: string }[];
  pendingId = p4!.id;

  // A promotional grant (credits, not cash) and a USD refund of $5 on the first pack.
  await o.execute(sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, idempotency_key, note)
    values (${ws}, 'promotional', 'referral', 3, ${'promo:' + ws}, 'Launch promo')`);
  await o.execute(sql`insert into payment_refunds (stripe_refund_id, charge_id, payment_id, amount_cents, currency, status, origin, requested_at, processed_at)
    values (${'re_led_1_' + R}, ${'ch_led_1_' + R}, ${packId}, 500, 'USD', 'succeeded', 'stripe', now(), now())`);
  await o.execute(sql`update payments set amount_refunded_cents = 500, status = 'partially_refunded' where id = ${packId}`);

  // One real send paid with a credit: a test send turned into a live one with its hold.
  const sent = await sendDoc(customer);
  requestId = sent.requestId;
  await o.execute(sql`update signing_requests set is_test = false where id = ${requestId}`);
  await o.execute(sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, request_id, idempotency_key)
    values (${ws}, 'reserve', 'purchased', -1, ${requestId}, ${'reserve:' + requestId + ':1'})`);
  await o.execute(sql`insert into credit_holds (workspace_id, request_id, bucket, status) values (${ws}, ${requestId}, 'purchased', 'consumed')`);
});
afterAll(async () => {
  await close();
  await owner_.close();
});

describe('Sales & Usage Ledger', () => {
  it('refuses anyone without revenue.view, in the database too', async () => {
    await expect(listLedger(db, { userId: analyst }, 'all', period, {})).rejects.toMatchObject({ code: 'forbidden' });
    await expect(listLedger(db, { userId: customer }, 'all', period, {})).rejects.toMatchObject({ code: 'forbidden' });
    await expect(db.execute(sql`select * from st_ledger_events()`)).rejects.toThrow();
  });

  it('counts each completed payment once, per currency, and never failed or pending ones', async () => {
    const l = await listLedger(db, { userId: founder }, 'all', period, { org: ws });
    const usd = l.kpi.by_currency.find((c) => c.currency === 'USD')!;
    const eur = l.kpi.by_currency.find((c) => c.currency === 'EUR')!;
    expect(usd).toMatchObject({ gross: 1990, refunds: 500, count: 1 });
    expect(eur).toMatchObject({ gross: 2000, count: 1 });
    // Both fees were charged in USD (the EUR sale settled in USD): never labelled as euros.
    expect(l.kpi.fees).toEqual([{ currency: 'USD', fees: 149 }]);
    expect(l.kpi.successful).toBe(2);
    expect(l.kpi.failed).toBe(1);
    expect(l.kpi.pending).toBe(1);
    // Consolidated USD uses Stripe's settlement for EUR, never 1990 + 2000.
    expect(l.kpi.usd.gross).toBe(1990 + 2180);
    expect(l.kpi.usd.refunds).toBe(500);
    // Credits: 20 sold, 3 promotional (not cash), 1 redeemed.
    expect(l.kpi.credits_sold).toBe(20);
    expect(l.kpi.credits_promotional).toBe(3);
    expect(l.kpi.credits_redeemed).toBe(1);
    expect(l.kpi.services_executed).toBe(1);
    // Shared references: the pack sale, its grant and its refund trace to one reference.
    const sale = l.rows.find((r) => r.id === `sale:${packId}`)!;
    const linked = l.rows.filter((r) => r.reference === sale.reference).map((r) => r.kind).sort();
    expect(linked).toEqual(['credit', 'refund', 'sale']);
    expect(sale).toMatchObject({ customer: 'Jordan Davis', org: 'Davis & Partners', method: 'Visa •••• 4242', event: 'credit_package_purchase' });
    expect(l.rows.find((r) => r.id === `sale:${failedId}`)).toMatchObject({ event: 'payment_failure', gross: 0 });
    expect(l.rows.find((r) => r.id === `sale:${pendingId}`)).toMatchObject({ event: 'payment_pending' });
  });

  it('keeps credit balances before and after each entry, and links usage to its operation', async () => {
    const c = await listLedger(db, { userId: founder }, 'credits', period, { org: ws, sort: 'oldest' });
    expect(c.rows.map((r) => [r.event, r.credits, r.before, r.after])).toEqual([
      ['credit_purchase', 10, 0, 10],
      ['credit_purchase', 10, 10, 20],
      ['promotional_credit_grant', 3, 20, 23],
      ['credit_redemption', -1, 23, 22],
    ]);
    const u = await listLedger(db, { userId: founder }, 'usage', period, { org: ws });
    expect(u.rows).toHaveLength(1);
    expect(u.rows[0]).toMatchObject({ kind: 'usage', credits: -1, funding: 'credit', service: 'signature_request' });
    const redemption = c.rows.find((r) => r.event === 'credit_redemption')!;
    expect(redemption.reference).toBe(u.rows[0]!.reference);
    const e = (await getLedgerEntry(db, { userId: founder }, u.rows[0]!.id))!;
    expect(e.usage).toMatchObject({ pages: 3, credits_reserved: 1, credits_refunded: 0, funding: 'credit' });
    expect(e.related.map((r) => r.kind)).toContain('credit');
    // No document content: never the title, only an opaque reference.
    expect(JSON.stringify(e)).not.toContain('Secret deal');
    expect(e.usage!.document).toMatch(/^DOC-[0-9A-F]{8}$/);
  });

  it('shows payment, USD basis and linked records in the details pop-up, and logs the view', async () => {
    const e = (await getLedgerEntry(db, { userId: founder }, `sale:${eurId}`))!;
    expect(e.payment).toMatchObject({ currency: 'EUR', gross: 2000, fee: 90, settle_currency: 'USD' });
    expect(e.payment!.usd).toMatchObject({ usd_cents: 2180, basis: 'stripe_settlement' });
    expect(e.related.map((r) => r.kind)).toEqual(['credit']);
    const logged = (await o.execute(
      sql`select count(*)::int as n from audit_events where actor_user_id = ${founder} and action = 'admin.ledger_entry_viewed'`,
    )) as unknown as { n: number }[];
    expect(logged[0]!.n).toBeGreaterThan(0);
    expect(await getLedgerEntry(db, { userId: founder }, "sale:'; drop table x")).toBeNull();
  });

  it('filters, searches and exports what the filters show', async () => {
    const eurOnly = await listLedger(db, { userId: founder }, 'sales', period, { org: ws, currency: 'eur' });
    expect(eurOnly.rows.every((r) => r.currency === 'EUR')).toBe(true);
    const byEmail = await listLedger(db, { userId: founder }, 'all', period, { q: 'led_customer' });
    expect(byEmail.total).toBeGreaterThan(0);
    const promos = await listLedger(db, { userId: founder }, 'credits', period, { org: ws, credit: 'referral' });
    expect(promos.rows.map((r) => r.event)).toEqual(['promotional_credit_grant']);
  });

  it('closes the day with money in, credits sold and used, and open exceptions', async () => {
    const d = await getDailyClosing(db, { userId: founder }, now.toISOString().slice(0, 10));
    expect(d.payments).toBeGreaterThanOrEqual(2);
    expect(d.received.find((r) => r.currency === 'EUR')?.gross).toBeGreaterThanOrEqual(2000);
    expect(d.credits_sold).toBeGreaterThanOrEqual(20);
    expect(d.credits_used).toBeGreaterThanOrEqual(1);
    expect(d.services).toBeGreaterThanOrEqual(1);
  });

  it('reports profitability with estimated costs kept apart from verified ones', async () => {
    await expect(
      addServiceCost(db, { userId: analyst }, { service: 'signature_request', unit: 'operation', usd: '0.02', basis: 'estimate', note: 'Email + storage' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await addServiceCost(db, { userId: founder }, {
      service: 'signature_request', unit: 'operation', usd: '0.02', basis: 'estimate', note: 'Email + storage estimate',
      from: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    });
    const p = await getLedgerProfit(db, { userId: founder }, period);
    const send = p.by_service.find((s) => s.service === 'signature_request')!;
    expect(send.operations).toBeGreaterThanOrEqual(1);
    expect(send.cost_basis).toBe('estimate');
    expect(send.cost_micros).toBeGreaterThanOrEqual(20_000);
    const eur = p.by_currency.find((c) => c.currency === 'EUR')!;
    expect(eur.gross).toBeGreaterThanOrEqual(2000);
    expect(eur.net_sales).toBe(eur.gross - eur.refunds);
    const usdSettled = p.settlement.find((c) => c.currency === 'USD')!;
    expect(usdSettled.net_cash).toBe(usdSettled.settled - usdSettled.fees - usdSettled.refunds);
    expect(p.settlement.find((c) => c.currency === 'EUR')).toBeUndefined();
    // Estimates are append-only history.
    await expect(o.execute(sql`update service_cost_estimates set cost_micros = 1`)).rejects.toThrow();
    const actions = (await o.execute(
      sql`select count(*)::int as n from revenue_admin_actions where action = 'cost_estimate' and actor_user_id = ${founder}`,
    )) as unknown as { n: number }[];
    expect(actions[0]!.n).toBe(1);
  });

  it('reconciles purchases and raises exceptions for duplicates and unmatched refunds', async () => {
    const r1 = await getLedgerRecon(db, { userId: founder }, period, {});
    expect(r1.rows.find((r) => r.id === `sale:${packId}`)?.recon).toBe('matched');
    // A duplicate grant and an unmatched refund.
    await o.execute(sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, payment_id, idempotency_key)
      values (${ws}, 'purchase', 'purchased', 10, ${packId}, ${'grant-dup:' + packId})`);
    await o.execute(sql`insert into payment_refunds (stripe_refund_id, charge_id, amount_cents, currency, status, origin, requested_at)
      values (${'re_led_orphan_' + R}, 'ch_nowhere', 100, 'USD', 'succeeded', 'stripe', now())`);
    const n = await runLedgerChecks(db, founder);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(await runLedgerChecks(db, null)).toBeGreaterThanOrEqual(2);
    const r2 = await getLedgerRecon(db, { userId: founder }, period, {});
    expect(r2.queue.map((q) => q.title).join('|')).toMatch(/credits granted more than once/);
    expect(r2.queue.map((q) => q.title).join('|')).toMatch(new RegExp(`re_led_orphan_${R} matches no purchase`));
    expect(r2.rows.find((r) => r.id === `sale:${packId}`)?.recon).toBe('exception');
    // The same check twice raises one alert, not two.
    const dup = (await o.execute(
      sql`select count(*)::int as n from revenue_alerts where dedupe_key = ${'dup_grant:' + packId}`,
    )) as unknown as { n: number }[];
    expect(dup[0]!.n).toBe(1);
  });

  it('records payouts idempotently, and keeps saved views and thresholds per permission', async () => {
    const f = { id: 'po_led_1_' + R, amount: 3000, currency: 'usd', status: 'in_transit', method: 'standard', automatic: true, arrivalDate: now, failureCode: null, balanceTransaction: 'txn_1', livemode: false, created: now };
    await recordPayout(db, f);
    await recordPayout(db, { ...f, status: 'paid' });
    const rows = (await o.execute(sql`select status from stripe_payouts where id = ${'po_led_1_' + R}`)) as unknown as { status: string }[];
    expect(rows).toEqual([{ status: 'paid' }]);
    await expect(db.execute(sql`select st_record_payout('{}'::jsonb)`)).rejects.toThrow();

    const views = await ledgerSavedViews(db, { userId: founder }, 'save', { name: 'EUR sales', params: { tab: 'sales', currency: 'EUR', evil: 'x' } });
    expect(views).toEqual([{ id: expect.any(String), name: 'EUR sales', params: { tab: 'sales', currency: 'EUR' } }]);
    await ledgerSavedViews(db, { userId: founder }, 'delete', { id: views[0]!.id });
    expect(await ledgerSavedViews(db, { userId: founder })).toEqual([]);

    await expect(setLedgerThresholds(db, { userId: founder }, { large_purchase_usd: '250' }, 'x')).rejects.toMatchObject({ code: 'invalid' });
    await setLedgerThresholds(db, { userId: founder }, { large_purchase_usd: '250', negative_margin: false }, 'Lower for launch');
    const s = await getLedgerSettings(db, { userId: founder });
    expect(s.thresholds).toMatchObject({ large_purchase_usd: 250, negative_margin: false, refund_rate_pct: 10 });
    expect(s.can_manage).toBe(true);
  });

  it('formats money in each currency with its own decimals and defuses CSV formulas', () => {
    expect(formatLedgerMoney(1990, 'USD')).toBe('$19.90');
    expect(formatLedgerMoney(-500, 'USD')).toBe('−$5.00');
    expect(formatLedgerMoney(1500, 'JPY')).toMatch(/1,500/);
    expect(formatLedgerMoney(1234, 'KWD')).toMatch(/1\.234/);
    expect(ledgerCsvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });
});
