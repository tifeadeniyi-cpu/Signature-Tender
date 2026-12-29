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
  getCreditUpsellReport,
  resolvePeriod,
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

describe('Founder Admin upsell reporting', () => {
  it('14 and 21. counts impressions, choices, revenue by package; staff only; no private data', async () => {
    const founder = await makeUser('upsell_founder');
    const analyst = await makeUser('upsell_analyst');
    await owner_.db.execute(
      sql`insert into platform_admins (user_id, role) values (${founder}, 'founder')`,
    );
    await owner_.db.execute(sql`insert into platform_admins (user_id) values (${analyst})`);
    const p = resolvePeriod({ range: 'today' });
    const before = await getCreditUpsellReport(db, { userId: founder }, p);

    const ws = await newWs('Report');
    const a = await awaitingRequest(ws);
    await recordUpsellImpression(db, { userId: owner }, ws, a);
    await recordUpsellImpression(db, { userId: owner }, ws, a); // counted once
    await pay(ws, a, 'single_plus_pack', 'bundle_10');
    const ws2 = await newWs('Report 2');
    const b = await awaitingRequest(ws2);
    await recordUpsellImpression(db, { userId: owner }, ws2, b);
    await pay(ws2, b, 'pack', 'bundle_5');

    const r = await getCreditUpsellReport(db, { userId: founder }, p);
    expect(r.impressions - before.impressions).toBe(2);
    expect(r.ppr_checkouts_paid - before.ppr_checkouts_paid).toBe(2);
    expect(r.additional_credit_purchases - before.additional_credit_purchases).toBe(1);
    expect(r.package_request_purchases - before.package_request_purchases).toBe(1);
    const pkg = (code: string, rep: typeof r) =>
      rep.revenue_by_package.find((x) => x.code === code && x.currency === 'USD')?.cents ?? 0;
    expect(pkg('bundle_10', r) - pkg('bundle_10', before)).toBe(2299);
    expect(pkg('bundle_5', r) - pkg('bundle_5', before)).toBe(1299);
    expect(r.credits_redeemed - before.credits_redeemed).toBeGreaterThanOrEqual(2);
    // Aggregates only: nothing about the document or its signers.
    expect(JSON.stringify(r)).not.toMatch(/Merger|Ann|secret|@/i);
    // Analysts (no revenue access) and customers are refused by the database itself.
    await expect(getCreditUpsellReport(db, { userId: analyst }, p)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(getCreditUpsellReport(db, { userId: owner }, p)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});
