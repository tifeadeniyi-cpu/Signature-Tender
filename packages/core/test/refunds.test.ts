import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem } from '@st/db';
import {
  applyCheckoutCompleted,
  applyDisputeClosed,
  applyReversal,
  attachCheckoutSession,
  beginCheckout,
  beginCreditRefund,
  cancelCreditRefund,
  checkoutTaxParams,
  createWorkspace,
  docBalances,
  listRefundableCreditPurchases,
  redeemDocumentCredits,
  reserveDocumentCredits,
  taxSettingsSchema,
  type CheckoutFacts,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const own = createDb(OWNER_URL, { max: 1 });
let owner: string;
let ws: string;
let seq = 0;

const facts = (sessionId: string, amount: number): CheckoutFacts => ({
  sessionId,
  mode: 'payment',
  paymentStatus: 'paid',
  amountSubtotal: amount,
  currency: 'usd',
  paymentIntentId: `pi_${sessionId.slice(3)}`,
  invoiceId: null,
  customerId: null,
  subscriptionId: null,
});

async function buy(credits: number) {
  const plan = await beginCheckout(db, { userId: owner }, ws, {
    kind: 'document_credits',
    credits,
  });
  const sid = `cs_test_rf_${++seq}_${Date.now()}`;
  await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
  await applyCheckoutCompleted(db, facts(sid, plan.lineItem.amountCents));
  return { paymentId: plan.paymentId, pi: `pi_${sid.slice(3)}` };
}
const bal = () => withBillingSystem(db, (tx) => docBalances(tx, ws));
async function spend(credits: number, key: string) {
  const r = await reserveDocumentCredits(db, { userId: owner }, ws, {
    service: 'merge',
    credits,
    idempotencyKey: key,
  });
  await redeemDocumentCredits(db, r.holdId);
}

beforeAll(async () => {
  owner = await makeUser('rf_owner');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Refund Co' })).id;
});
afterAll(async () => {
  await close();
  await own.close();
});

describe('refund policy', () => {
  it('refunds only unused purchased credits, at the price paid, within 14 days', async () => {
    const a = await buy(2000);
    await spend(500, 'rf-spend-1');
    const list = await listRefundableCreditPurchases(db, { userId: owner }, ws);
    const row = list.find((x) => x.paymentId === a.paymentId)!;
    expect(row).toMatchObject({ refundableCredits: 1500, refundableMinor: 1500 });
    const r = await beginCreditRefund(db, { userId: owner }, ws, a.paymentId);
    expect(r).toMatchObject({ credits: 1500, amountMinor: 1500, currency: 'USD' });
    // The credits leave at once, so they cannot be spent while Stripe refunds.
    expect((await bal()).available.purchased).toBe(0);
    // Stripe's charge.refunded webhook for that amount takes nothing more.
    await applyReversal(db, { paymentIntentId: a.pi, kind: 'refund', amountRefunded: 1500 });
    expect((await bal()).ledger.purchased).toBe(0);
    await expect(beginCreditRefund(db, { userId: owner }, ws, a.paymentId)).rejects.toThrow(
      /nothing to refund/,
    );
  });

  it('gives the credits back when Stripe refuses the refund', async () => {
    const b = await buy(1000);
    const r = await beginCreditRefund(db, { userId: owner }, ws, b.paymentId);
    expect((await bal()).available.purchased).toBe(0);
    await cancelCreditRefund(db, { ...r, workspaceId: ws });
    await cancelCreditRefund(db, { ...r, workspaceId: ws });
    expect((await bal()).available.purchased).toBe(1000);
  });

  it('a purchase older than 14 days is not refundable', async () => {
    const c = await buy(500);
    await own.db.execute(
      sql`update payments set paid_at = now() - interval '15 days' where id = ${c.paymentId}::uuid`,
    );
    await expect(beginCreditRefund(db, { userId: owner }, ws, c.paymentId)).rejects.toThrow(
      /14 days/,
    );
  });

  it('a chargeback takes back used credits as a balance owed, pauses spending, and a won dispute restores it', async () => {
    const before = (await bal()).ledger.purchased;
    const d = await buy(1000);
    await spend(before + 800, 'rf-spend-2'); // all but 200 of everything purchased
    await applyReversal(db, { paymentIntentId: d.pi, kind: 'dispute', disputeId: 'dp_test_1' });
    let b = await bal();
    expect(b.owed).toBe(800);
    expect(b.totalAvailable).toBe(0);
    await expect(spend(100, 'rf-paused')).rejects.toThrow(/paused/);
    // A dispute won returns everything it took.
    await applyDisputeClosed(db, { paymentIntentId: d.pi, disputeId: 'dp_test_1', status: 'won' });
    await applyDisputeClosed(db, { paymentIntentId: d.pi, disputeId: 'dp_test_1', status: 'won' });
    b = await bal();
    expect(b.owed).toBe(0);
    expect(b.available.purchased).toBe(200);
  });

  it('a lost dispute stays owed until a purchase pays it back', async () => {
    const e = await buy(500);
    await spend(700, 'rf-spend-3'); // 200 left + 500 new
    await applyReversal(db, { paymentIntentId: e.pi, kind: 'dispute', disputeId: 'dp_test_2' });
    expect((await bal()).owed).toBe(500);
    await applyDisputeClosed(db, { paymentIntentId: e.pi, disputeId: 'dp_test_2', status: 'lost' });
    expect((await bal()).owed).toBe(500);
    await buy(1000);
    const b = await bal();
    expect(b.owed).toBe(0);
    expect(b.available.purchased).toBe(500);
  });
});

describe('Stripe Tax at checkout', () => {
  it('adds nothing while off; exclusive USD/CAD, inclusive GBP/AUD when on', () => {
    const off = taxSettingsSchema.parse({});
    expect(checkoutTaxParams(off, { currency: 'USD', hasCustomer: true })).toEqual({
      session: {},
      price: {},
      product: {},
    });
    const on = taxSettingsSchema.parse({ enabled: true });
    const usd = checkoutTaxParams(on, { currency: 'USD', hasCustomer: true });
    expect(usd.session).toMatchObject({
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      customer_update: { address: 'auto', name: 'auto' },
      tax_id_collection: { enabled: true },
    });
    expect(usd.price).toEqual({ tax_behavior: 'exclusive' });
    expect(usd.product).toEqual({ tax_code: 'txcd_10000000' });
    expect(checkoutTaxParams(on, { currency: 'gbp', hasCustomer: false }).price).toEqual({
      tax_behavior: 'inclusive',
    });
    expect(
      checkoutTaxParams(on, { currency: 'AUD', hasCustomer: false }).session,
    ).not.toHaveProperty('customer_update');
    expect(() => taxSettingsSchema.parse({ productTaxCode: 'bad' })).toThrow();
  });
});
