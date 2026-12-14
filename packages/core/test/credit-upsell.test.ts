import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, schema } from '@st/db';
import {
  createWorkspace,
  createDocumentFromUpload,
  saveRecipients,
  saveFields,
  getDocument,
  sendForSignature,
  sendPaidRequest,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  applyCheckoutClosed,
  applyReversal,
  getBillingOverview,
  getCheckoutStatus,
  getCreditOffers,
  getCreditSummary,
  recordUpsellImpression,
  reconcileCredits,
  requestOptionOf,
  MemoryStorage,
  type CheckoutFacts,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, addMember, makePdf } from './helpers';

/**
 * Credit upsell at checkout: pay for one request, buy a pack that also pays for it, or pay for the
 * request and add a pack. Everything runs against real Postgres with row-level security, through
 * the same functions the Stripe webhook calls.
 */
const { db, close } = createDb(APP_URL, { max: 6 });
const owner_ = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIVE = {
  mode: 'live' as const,
  testSigningEnabled: true,
  liveSendingEnabled: true,
  specializedAck: { source: 'sender' as const },
};
let owner: string, editor: string, outsider: string;
let seq = 0;

async function newWs(name: string) {
  return (await createWorkspace(db, { userId: owner }, { name: `${name} ${Date.now()}` })).id;
}

async function readyDoc(workspaceId: string, title = 'Confidential Merger Agreement') {
  const actor = { userId: owner };
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    { workspaceId, title, documentType: 'agreement', filename: 'm.pdf', bytes: await makePdf(1) },
    { maxBytes: 5 * 1024 * 1024, maxPages: 10 },
  );
  await saveRecipients(
    db,
    actor,
    id,
    {
      signingOrderEnabled: false,
      recipients: [
        {
          name: 'Ann Secret',
          email: 'ann.secret@example.test',
          role: 'signer',
          signingOrder: 1,
          authMethod: 'email_link',
        },
      ],
    },
    { maxSigners: 5 },
  );
  const d = await getDocument(db, actor, id);
  await saveFields(db, actor, id, [
    {
      recipientId: d.recipients[0]!.id,
      type: 'signature',
      page: 1,
      x: 0.1,
      y: 0.7,
      width: 0.3,
      height: 0.06,
    },
  ]);
  return id;
}

/** A document sent live with no credits: it waits for payment. */
async function awaitingRequest(ws: string) {
  const res = await sendForSignature(db, storage, { userId: owner }, await readyDoc(ws), LIVE);
  expect(res.status).toBe('awaiting_payment');
  return res.requestId;
}

function facts(
  sessionId: string,
  amount: number,
  extra: Partial<CheckoutFacts> = {},
): CheckoutFacts {
  return {
    sessionId,
    mode: 'payment',
    paymentStatus: 'paid',
    amountSubtotal: amount,
    currency: 'usd',
    paymentIntentId: `pi_${sessionId.slice(3)}`,
    invoiceId: null,
    customerId: null,
    subscriptionId: null,
    ...extra,
  };
}

/** Pays through the same path the webhook takes, then sends as the webhook would. */
async function pay(
  ws: string,
  requestId: string,
  option: 'single' | 'pack' | 'single_plus_pack',
  packCode?: string,
) {
  const plan = await beginCheckout(db, { userId: owner }, ws, {
    kind: 'request',
    requestId,
    option,
    packCode,
  });
  const sid = `cs_test_up_${++seq}_${Date.now()}`;
  await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
  const total = plan.lineItems.reduce((s, l) => s + l.amountCents, 0);
  const out = await applyCheckoutCompleted(db, facts(sid, total));
  if (out.action === 'dispatch')
    await sendPaidRequest(db, { userId: out.dispatchAs }, out.requestId, {
      liveSendingEnabled: true,
    });
  return { plan, sid, total, out };
}

async function balances(ws: string) {
  return (await getBillingOverview(db, { userId: owner }, ws)).balances;
}

async function requestStatus(id: string) {
  const [r] = await owner_.db
    .select({ s: schema.signingRequests.status })
    .from(schema.signingRequests)
    .where(sql`${schema.signingRequests.id} = ${id}`);
  return r!.s;
}

beforeAll(async () => {
  owner = await makeUser('upsell_owner');
  editor = await makeUser('upsell_editor');
  outsider = await makeUser('upsell_outsider');
});
afterAll(async () => {
  await owner_.close();
  await close();
});

describe('credit offers', () => {
  it('reads packs and the request price from the database, with honest savings', async () => {
    const ws = await newWs('Offers');
    const o = await getCreditOffers(db, { userId: owner }, ws);
    expect(o.request).toMatchObject({ amountCents: 299, currency: 'USD', source: 'single' });
    expect(o.packs.map((p) => p.code)).toEqual([
      'bundle_5',
      'bundle_10',
      'bundle_25',
      'bundle_100',
    ]);
    for (const p of o.packs) {
      expect(p.perRequestCents).toBe(Math.round(p.amountCents / p.credits));
      const real = Math.floor((1 - p.amountCents / p.credits / 299) * 100);
      expect(p.savingsPercent).toBe(Math.max(0, real));
    }
    // "Best value" is only the one pack with the lowest price per request.
    expect(o.packs.filter((p) => p.bestValue).map((p) => p.code)).toEqual(['bundle_100']);
  });

  it('follows a price change in the database without any code change', async () => {
    const ws = await newWs('Reprice');
    await owner_.db.execute(sql`update prices set amount_cents = 1599 where code = 'bundle_10'`);
    try {
      const o = await getCreditOffers(db, { userId: owner }, ws);
      expect(o.packs.find((p) => p.code === 'bundle_10')!.amountCents).toBe(1599);
      const req = await awaitingRequest(ws);
      const plan = await beginCheckout(db, { userId: owner }, ws, {
        kind: 'request',
        requestId: req,
        option: 'pack',
        packCode: 'bundle_10',
      });
      expect(plan.lineItem.amountCents).toBe(1599);
    } finally {
      await owner_.db.execute(sql`update prices set amount_cents = 2299 where code = 'bundle_10'`);
    }
  });
});

describe('paying for a request with the upsell', () => {
  it('1. pays for one request only: sent, no credits left over', async () => {
    const ws = await newWs('Single');
    const req = await awaitingRequest(ws);
    const { plan, sid } = await pay(ws, req, 'single');
    expect(plan.lineItems).toHaveLength(1);
    expect(plan.lineItem.amountCents).toBe(299);
    expect(await requestStatus(req)).toBe('sent');
    expect((await balances(ws)).purchased).toBe(0);
    const st = await getCheckoutStatus(db, { userId: owner }, sid);
    expect(st).toMatchObject({ option: 'single', usedNow: 1, purchasedBalance: 0 });
  });

  it('2. adds 10 credits to the request: one checkout, two receipt lines, 10 left after sending', async () => {
    const ws = await newWs('Plus');
    const req = await awaitingRequest(ws);
    const { plan, total, sid } = await pay(ws, req, 'single_plus_pack', 'bundle_10');
    expect(plan.lineItems.map((l) => l.amountCents)).toEqual([299, 2299]);
    expect(total).toBe(2598);
    expect(await requestStatus(req)).toBe('sent');
    expect((await balances(ws)).purchased).toBe(10);
    expect(await getCheckoutStatus(db, { userId: owner }, sid)).toMatchObject({
      option: 'single_plus_pack',
      credits: 11,
      usedNow: 1,
      purchasedBalance: 10,
      amountCents: 2598,
    });
    expect(await reconcileCredits(db, { userId: owner }, ws)).toEqual([]);
  });

  it('3. buys a pack and uses one credit now: never charges the request price as well', async () => {
    const ws = await newWs('Pack');
    const req = await awaitingRequest(ws);
    const { plan, total, sid } = await pay(ws, req, 'pack', 'bundle_10');
    expect(plan.lineItems).toHaveLength(1);
    expect(total).toBe(2299);
    expect(await requestStatus(req)).toBe('sent');
    expect((await balances(ws)).purchased).toBe(9);
    expect(await getCheckoutStatus(db, { userId: owner }, sid)).toMatchObject({
      option: 'pack',
      credits: 10,
      usedNow: 1,
      purchasedBalance: 9,
    });
  });

  it('4. buys credits with no document', async () => {
    const ws = await newWs('NoDoc');
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'credits',
      priceCode: 'bundle_25',
    });
    const sid = `cs_test_nodoc_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    expect(await applyCheckoutCompleted(db, facts(sid, 4999))).toMatchObject({
      action: 'granted',
      credits: 25,
    });
    expect(await getCheckoutStatus(db, { userId: owner }, sid)).toMatchObject({
      documentId: null,
      usedNow: 0,
      purchasedBalance: 25,
    });
  });

  it('5 and 13. sends with existing credits without any payment, and keeps the rest', async () => {
    const ws = await newWs('Existing');
    const req = await awaitingRequest(ws);
    await pay(ws, req, 'pack', 'bundle_5');
    expect((await balances(ws)).purchased).toBe(4);
    const res = await sendForSignature(db, storage, { userId: owner }, await readyDoc(ws), LIVE);
    expect(res.status).toBe('sent');
    expect((await balances(ws)).purchased).toBe(3);
  });

  it('refuses packs for "sign it yourself" and unknown or inactive packs', async () => {
    const ws = await newWs('Refuse');
    const req = await awaitingRequest(ws);
    await expect(
      beginCheckout(db, { userId: owner }, ws, {
        kind: 'request',
        requestId: req,
        option: 'pack',
        packCode: 'bundle_999',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      beginCheckout(db, { userId: owner }, ws, { kind: 'request', requestId: req, option: 'pack' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    // A pack is not a single request: the single-request price row cannot be "added" as a pack.
    await expect(
      beginCheckout(db, { userId: owner }, ws, {
        kind: 'request',
        requestId: req,
        option: 'single_plus_pack',
        packCode: 'single_request',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('payment safety', () => {
  it('10, 11 and 12. grants credits exactly once across repeated webhooks and callbacks', async () => {
    const ws = await newWs('Once');
    const req = await awaitingRequest(ws);
    const { sid, total } = await pay(ws, req, 'single_plus_pack', 'bundle_5');
    for (let i = 0; i < 3; i++) await applyCheckoutCompleted(db, facts(sid, total));
    expect((await balances(ws)).purchased).toBe(5);
    await expect(
      sendPaidRequest(db, { userId: owner }, req, { liveSendingEnabled: true }),
    ).rejects.toMatchObject({ code: 'conflict' });
    // A second checkout for an already-sent request is refused, so it cannot be charged twice.
    await expect(
      beginCheckout(db, { userId: owner }, ws, { kind: 'request', requestId: req }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('16. grants nothing and sends nothing when Stripe’s amount differs from ours', async () => {
    const ws = await newWs('Mismatch');
    const req = await awaitingRequest(ws);
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'request',
      requestId: req,
      option: 'single_plus_pack',
      packCode: 'bundle_10',
    });
    const sid = `cs_test_mm_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    // Only the request's price was paid, not the pack.
    await expect(applyCheckoutCompleted(db, facts(sid, 299))).rejects.toThrow(/does not match/);
    expect((await balances(ws)).purchased).toBe(0);
    expect(await requestStatus(req)).toBe('payment_processing');
  });

  it('9. a failed or expired checkout grants nothing and keeps the request ready to pay', async () => {
    const ws = await newWs('Failed');
    const req = await awaitingRequest(ws);
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'request',
      requestId: req,
      option: 'pack',
      packCode: 'bundle_25',
    });
    const sid = `cs_test_fail_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    await applyCheckoutClosed(db, sid, 'failed');
    expect(await requestStatus(req)).toBe('awaiting_payment');
    expect((await balances(ws)).purchased).toBe(0);
    // Retry works and is priced the same.
    const { total } = await pay(ws, req, 'pack', 'bundle_25');
    expect(total).toBe(4999);
    expect(await requestStatus(req)).toBe('sent');
    expect((await balances(ws)).purchased).toBe(24);
  });

  it('18. two sends racing for the last purchased credit never both spend it', async () => {
    const ws = await newWs('Race');
    const req = await awaitingRequest(ws);
    await pay(ws, req, 'pack', 'bundle_5'); // 4 left
    const docs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => readyDoc(ws)));
    const results = await Promise.all(
      docs.map((d) => sendForSignature(db, storage, { userId: owner }, d, LIVE)),
    );
    expect(results.filter((r) => r.status === 'sent')).toHaveLength(4);
    expect(results.filter((r) => r.status === 'awaiting_payment')).toHaveLength(2);
    expect((await balances(ws)).purchased).toBe(0);
  });

  it('19. a refund reverses only unused credits and never touches the sent request', async () => {
    const ws = await newWs('Refund');
    const req = await awaitingRequest(ws);
    const { sid } = await pay(ws, req, 'single_plus_pack', 'bundle_10');
    const pi = `pi_${sid.slice(3)}`;
    // Refund the pack part: rounded down, so it never removes more than was refunded.
    await applyReversal(db, { paymentIntentId: pi, kind: 'refund', amountRefunded: 2299 });
    const after = (await balances(ws)).purchased;
    expect(after).toBeGreaterThanOrEqual(0);
    expect(10 - after).toBeLessThanOrEqual(Math.floor((11 * 2299) / 2598));
    await applyReversal(db, { paymentIntentId: pi, kind: 'refund', amountRefunded: 2299 });
    expect((await balances(ws)).purchased).toBe(after);
    // Full refund: the rest of the unused credits go; the request stays sent.
    await applyReversal(db, { paymentIntentId: pi, kind: 'refund', amountRefunded: 2598 });
    expect((await balances(ws)).purchased).toBe(0);
    expect(await requestStatus(req)).toBe('sent');
  });

  it('20. nobody can buy for, or read, another workspace', async () => {
    const ws = await newWs('Mine');
    const req = await awaitingRequest(ws);
    await expect(
      beginCheckout(db, { userId: outsider }, ws, {
        kind: 'request',
        requestId: req,
        option: 'pack',
        packCode: 'bundle_10',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    // A request from one workspace cannot be paid through another workspace.
    const other = (await createWorkspace(db, { userId: outsider }, { name: 'Other' })).id;
    await expect(
      beginCheckout(db, { userId: outsider }, other, { kind: 'request', requestId: req }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await getCreditSummary(db, { userId: outsider }, ws)).toBeNull();
    // Editors can see the balance but not buy.
    await addMember(ws, editor, 'editor');
    await expect(
      beginCheckout(db, { userId: editor }, ws, { kind: 'credits', priceCode: 'bundle_5' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('ignores any price or credit count sent by the browser', async () => {
    const ws = await newWs('Tamper');
    const req = await awaitingRequest(ws);
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'request',
      requestId: req,
      option: 'pack',
      packCode: 'bundle_100',
      amountCents: 1,
      credits: 100000,
    } as never);
    expect(plan.lineItem.amountCents).toBe(14999);
    const [p] = await owner_.db
      .select()
      .from(schema.payments)
      .where(sql`${schema.payments.id} = ${plan.paymentId}`);
    expect(p).toMatchObject({ credits: 100, amountCents: 14999 });
  });
});

describe('privacy', () => {
  it('21. keeps document titles and signer details out of Stripe and of upsell analytics', async () => {
    const ws = await newWs('Privacy');
    const req = await awaitingRequest(ws);
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'request',
      requestId: req,
      option: 'single_plus_pack',
      packCode: 'bundle_5',
    });
    const toStripe = JSON.stringify({
      items: plan.lineItems,
      option: plan.option,
      pack: plan.packCode,
    });
    expect(toStripe).not.toMatch(/Merger|Ann|secret/i);
    const audit = await owner_.db.execute(
      sql`select metadata from audit_events where workspace_id = ${ws}::uuid
          and action = 'billing.credit_upsell_selected'`,
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/Merger|Ann|secret/i);
    expect((audit[0] as { metadata: object }).metadata).toMatchObject({
      option: 'single_plus_pack',
      packCode: 'bundle_5',
      packCredits: 5,
    });
  });
});

describe('one balance everywhere', () => {
  it('17. getCreditSummary matches the Billing page and separates purchased from promotional', async () => {
    const ws = await newWs('Summary');
    const req = await awaitingRequest(ws);
    await pay(ws, req, 'single_plus_pack', 'bundle_5');
    const s = await getCreditSummary(db, { userId: owner }, ws);
    const b = await balances(ws);
    expect(s).toMatchObject({
      available: b.available,
      purchased: 5,
      allowance: 0,
      promotional: 0,
      subscribed: false,
      canBuy: true,
    });
  });

  it('reads the upsell option back from a payment row', () => {
    expect(requestOptionOf({ kind: 'request', priceCode: 'single_request', credits: 1 })).toBe(
      'single',
    );
    expect(requestOptionOf({ kind: 'request', priceCode: 'single_request', credits: 11 })).toBe(
      'single_plus_pack',
    );
    expect(requestOptionOf({ kind: 'request', priceCode: 'overage:starter', credits: 6 })).toBe(
      'single_plus_pack',
    );
    expect(requestOptionOf({ kind: 'request', priceCode: 'bundle_10', credits: 10 })).toBe('pack');
    expect(requestOptionOf({ kind: 'request', priceCode: 'self_sign', credits: 0 })).toBeNull();
    expect(requestOptionOf({ kind: 'credits', priceCode: 'bundle_10', credits: 10 })).toBeNull();
  });
});

describe('local-currency checkout', () => {
  it('prices the pack in the same local currency as the request, from approved prices', async () => {
    const CC = 'NR';
    await owner_.db.execute(sql`insert into pricing_markets (country_code, name, currency, status)
      values (${CC}, 'Nauru', 'AUD', 'checkout_enabled')
      on conflict (country_code) do update set currency = 'AUD', status = 'checkout_enabled'`);
    await owner_.db.execute(sql`update price_versions set status = 'archived'
      where country_code = ${CC} and status = 'active'`);
    const ids: string[] = [];
    for (const [code, amount, credits] of [
      ['single_request', 300, 1],
      ['bundle_10', 2000, 10],
    ] as const) {
      const [r] = await owner_.db.execute(sql`insert into price_versions
        (product_code, scope, country_code, currency, unit_amount, credits, status, effective_start, reason)
        values (${code}, 'country', ${CC}, 'AUD', ${amount}, ${credits}, 'active', now(), 'upsell test')
        returning id`);
      ids.push(r!.id as string);
    }
    await owner_.db.execute(sql`insert into app_config (key, value) values
      ('pricing.local_checkout', '{"enabled": true}'::jsonb)
      on conflict (key) do update set value = excluded.value`);
    try {
      const ws = await newWs('Nauru');
      const offers = await getCreditOffers(db, { userId: owner }, ws, CC);
      expect(offers.request).toMatchObject({ amountCents: 300, currency: 'AUD' });
      // Only packs with a local price share the checkout; the rest are left out, never mixed.
      expect(offers.packs.map((p) => [p.code, p.amountCents, p.currency])).toEqual([
        ['bundle_10', 2000, 'AUD'],
      ]);

      const req = await awaitingRequest(ws);
      const plan = await beginCheckout(db, { userId: owner }, ws, {
        kind: 'request',
        requestId: req,
        option: 'single_plus_pack',
        packCode: 'bundle_10',
        countryCode: CC,
      });
      expect(plan.lineItems.map((l) => [l.amountCents, l.currency.toUpperCase()])).toEqual([
        [300, 'AUD'],
        [2000, 'AUD'],
      ]);
      const [pay] = await owner_.db.execute(
        sql`select amount_cents, currency, credits from payments where id = ${plan.paymentId}`,
      );
      expect(pay).toMatchObject({ amount_cents: 2300, credits: 11 });
      expect(String(pay!.currency).toUpperCase()).toBe('AUD');

      // A pack with no local price is refused rather than charged in another currency.
      const req2 = await awaitingRequest(ws);
      await expect(
        beginCheckout(db, { userId: owner }, ws, {
          kind: 'request',
          requestId: req2,
          option: 'pack',
          packCode: 'bundle_5',
          countryCode: CC,
        }),
      ).rejects.toThrow(/not available/);
    } finally {
      await owner_.db.execute(sql`update app_config set value = '{"enabled": false}'::jsonb
        where key = 'pricing.local_checkout'`);
      await owner_.db.execute(
        sql`update price_versions set status = 'archived' where id in (${ids[0]!}, ${ids[1]!})`,
      );
      await owner_.db.execute(
        sql`update pricing_markets set status = 'disabled' where country_code = ${CC}`,
      );
    }
  });
});
