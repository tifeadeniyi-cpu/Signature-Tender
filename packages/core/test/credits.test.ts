import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem, schema } from '@st/db';
import {
  createWorkspace,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  applyCheckoutClosed,
  applyReversal,
  getCheckoutStatus,
  reserveDocumentCredits,
  redeemDocumentCredits,
  releaseDocumentCredits,
  setCreditAllocation,
  removeCreditAllocation,
  saveBillingProfile,
  getCreditDashboard,
  listCreditTransactions,
  listMemberUsage,
  grantSubscriptionAllowance,
  docBalances,
  priceForCredits,
  quantityProblem,
  packageOptions,
  planRedemption,
  rateHeadline,
  createCreditRateDraft,
  publishCreditRate,
  getCreditReport,
  CREDIT_SETTINGS_KEY,
  seedBillingDemo,
  type CheckoutFacts,
  type CreditRate,
  resolveCreditSettings,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, addMember } from './helpers';

const { db, close } = createDb(APP_URL, { max: 8 });
const ownerDb = createDb(OWNER_URL, { max: 2 });
let seq = 0;

const USD: CreditRate = {
  id: 'x',
  currency: 'USD',
  per100Minor: 100,
  minCredits: 100,
  maxCredits: 100000,
  packages: [100, 250, 500, 1000, 2500, 5000, 10000],
  allowCustom: true,
};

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

async function buyCredits(ws: string, userId: string, credits: number) {
  const plan = await beginCheckout(db, { userId }, ws, { kind: 'document_credits', credits });
  const sid = `cs_test_dc_${++seq}_${Date.now()}`;
  await attachCheckoutSession(db, { userId }, plan.paymentId, sid);
  const out = await applyCheckoutCompleted(db, facts(sid, plan.lineItem.amountCents));
  return { plan, sid, out };
}

const balance = (ws: string) => withBillingSystem(db, (tx) => docBalances(tx, ws));

let owner: string, manager: string, editor: string, viewer: string, finance: string;
let personal: string, org: string, other: string;

beforeAll(async () => {
  owner = await makeUser('dc_owner');
  manager = await makeUser('dc_manager');
  editor = await makeUser('dc_editor');
  viewer = await makeUser('dc_viewer');
  finance = await makeUser('dc_finance');
  personal = (await createWorkspace(db, { userId: owner }, { name: 'Personal DC' })).id;
  org = (await createWorkspace(db, { userId: owner }, { name: 'Org DC' })).id;
  other = (await createWorkspace(db, { userId: manager }, { name: 'Other DC' })).id;
  await addMember(org, manager, 'manager');
  await addMember(org, editor, 'editor');
  await addMember(org, viewer, 'viewer');
  await addMember(org, finance, 'finance_viewer');
});
afterAll(async () => {
  await close();
  await ownerDb.close();
});

describe('credit pricing', () => {
  it('prices every package at 10 credits = $0.10 with no volume discount', () => {
    expect(priceForCredits(USD, 10)).toBe(10);
    expect(priceForCredits(USD, 100)).toBe(100);
    expect(priceForCredits(USD, 250)).toBe(250);
    expect(priceForCredits(USD, 500)).toBe(500);
    expect(priceForCredits(USD, 1000)).toBe(1000);
    for (const p of packageOptions(USD)) expect(p.amountMinor / p.credits).toBe(1);
    expect(rateHeadline(USD)).toBe('10 Credits = $0.10');
  });
  it('enforces minimum and maximum purchases', () => {
    expect(quantityProblem(USD, 99)).toMatch(/minimum/);
    expect(quantityProblem(USD, 100001)).toMatch(/maximum/);
    expect(quantityProblem({ ...USD, allowCustom: false }, 333)).toMatch(/packages/);
    expect(quantityProblem(USD, 333)).toBeNull();
  });
  it('plans redemptions in priority order', () => {
    expect(
      planRedemption({ subscription: 5, promotional: 3, purchased: 100 }, 20, [
        'subscription',
        'promotional',
        'purchased',
      ]),
    ).toEqual({ subscription: 5, promotional: 3, purchased: 12 });
    expect(planRedemption({ purchased: 5 }, 6, ['purchased'])).toBeNull();
  });
});

describe('purchases', () => {
  it('computes the amount on the server and issues credits once on verified payment', async () => {
    const { plan, sid } = await buyCredits(personal, owner, 1000);
    expect(plan.lineItem).toMatchObject({ amountCents: 1000, currency: 'USD' });
    // Duplicate webhook: no second grant.
    await applyCheckoutCompleted(db, facts(sid, 1000));
    const b = await balance(personal);
    expect(b.ledger.purchased).toBe(1000);
    const status = await getCheckoutStatus(db, { userId: owner }, sid);
    expect(status?.documentCredits).toEqual({ purchased: 1000, before: 0, after: 1000 });
  });

  it('rejects quantities below the minimum and members without billing rights', async () => {
    await expect(
      beginCheckout(db, { userId: owner }, personal, { kind: 'document_credits', credits: 499 }),
    ).rejects.toThrow(/minimum/);
    await expect(
      beginCheckout(db, { userId: editor }, org, { kind: 'document_credits', credits: 500 }),
    ).rejects.toThrow();
    await expect(
      beginCheckout(db, { userId: finance }, org, { kind: 'document_credits', credits: 500 }),
    ).rejects.toThrow();
  });

  it('sells at the published local price with the same 500-credit minimum', async () => {
    const ca = await beginCheckout(db, { userId: owner }, personal, {
      kind: 'document_credits',
      credits: 500,
      countryCode: 'CA',
    });
    // The workspace's saved billing country wins; with none saved, the shopper's country is used.
    if (ca.lineItem.currency === 'CAD') expect(ca.lineItem.amountCents).toBe(700);
    else expect(ca.lineItem).toMatchObject({ currency: 'USD', amountCents: 500 });
    const gb = await beginCheckout(db, { userId: owner }, personal, {
      kind: 'document_credits',
      credits: 1000,
      countryCode: 'GB',
    });
    if (gb.lineItem.currency === 'GBP') expect(gb.lineItem.amountCents).toBe(750);
    await expect(
      beginCheckout(db, { userId: owner }, personal, {
        kind: 'document_credits',
        credits: 499,
        countryCode: 'AU',
      }),
    ).rejects.toThrow(/minimum/);
  });

  it('issues nothing for a failed payment or a mismatched amount', async () => {
    const plan = await beginCheckout(db, { userId: owner }, personal, {
      kind: 'document_credits',
      credits: 500,
    });
    const sid = `cs_test_fail_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    const before = (await balance(personal)).ledger.purchased;
    await applyCheckoutClosed(db, sid, 'failed');
    await expect(applyCheckoutCompleted(db, facts(sid, 1))).rejects.toThrow(/does not match/);
    expect((await balance(personal)).ledger.purchased).toBe(before);
  });

  it('keeps personal and organization credits separate', async () => {
    await buyCredits(org, owner, 5000);
    expect((await balance(org)).ledger.purchased).toBe(5000);
    expect((await balance(personal)).ledger.purchased).toBe(1000);
    // A member of another workspace cannot read or spend it.
    await expect(getCreditDashboard(db, { userId: manager }, personal)).rejects.toThrow();
    await expect(
      reserveDocumentCredits(db, { userId: manager }, personal, {
        service: 'merge',
        credits: 10,
        idempotencyKey: 'cross-ws-1',
      }),
    ).rejects.toThrow();
  });

  it('a refund removes unused purchased credits with a compensating entry', async () => {
    const { sid } = await buyCredits(personal, owner, 500);
    await applyReversal(db, {
      paymentIntentId: `pi_${sid.slice(3)}`,
      kind: 'refund',
      amountRefunded: 250,
    });
    let b = await balance(personal);
    expect(b.ledger.purchased).toBe(1250);
    // Same refund event again: no double reversal.
    await applyReversal(db, {
      paymentIntentId: `pi_${sid.slice(3)}`,
      kind: 'refund',
      amountRefunded: 250,
    });
    b = await balance(personal);
    expect(b.ledger.purchased).toBe(1250);
    const rows = await withBillingSystem(db, (tx) =>
      tx.execute(
        sql`select count(*)::int as n from document_credit_ledger where workspace_id = ${personal}::uuid and entry_type = 'refund_adjustment'`,
      ),
    );
    expect((rows as unknown as { n: number }[])[0]!.n).toBe(1);
  });
});

describe('redemption', () => {
  it('reserves, redeems once, and never double-charges a repeated request', async () => {
    const r1 = await reserveDocumentCredits(db, { userId: owner }, personal, {
      service: 'merge',
      credits: 10,
      idempotencyKey: 'merge-op-1',
    });
    const again = await reserveDocumentCredits(db, { userId: owner }, personal, {
      service: 'merge',
      credits: 10,
      idempotencyKey: 'merge-op-1',
    });
    expect(again.holdId).toBe(r1.holdId);
    expect((await balance(personal)).totalAvailable).toBe(1240);
    await redeemDocumentCredits(db, r1.holdId);
    await redeemDocumentCredits(db, r1.holdId);
    const b = await balance(personal);
    expect(b.ledger.purchased).toBe(1240);
    expect(b.totalReserved).toBe(0);
  });

  it('releases credits when an operation fails', async () => {
    const r = await reserveDocumentCredits(db, { userId: owner }, personal, {
      service: 'compress',
      credits: 20,
      idempotencyKey: 'compress-fail',
    });
    expect((await balance(personal)).totalAvailable).toBe(1220);
    await releaseDocumentCredits(db, r.holdId);
    expect((await balance(personal)).totalAvailable).toBe(1240);
    await expect(redeemDocumentCredits(db, r.holdId)).rejects.toThrow(/released/);
  });

  it('refuses to overspend, including under concurrency', async () => {
    const ws = (await createWorkspace(db, { userId: owner }, { name: 'Race DC' })).id;
    await buyCredits(ws, owner, 500);
    const tries = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        reserveDocumentCredits(db, { userId: owner }, ws, {
          service: 'merge',
          credits: 150,
          idempotencyKey: `race-op-${i}`,
        }),
      ),
    );
    const bad = tries.find(
      (t) =>
        t.status === 'rejected' && !/Not enough/.test(String((t as PromiseRejectedResult).reason)),
    );
    if (bad) throw (bad as PromiseRejectedResult).reason;
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(3);
    expect((await balance(ws)).totalAvailable).toBe(50);
  });
});

describe('organization allocations', () => {
  it('allocation limits spending without issuing credits', async () => {
    const before = await balance(org);
    await setCreditAllocation(db, { userId: owner }, org, {
      userId: manager,
      type: 'fixed',
      limit: 1000,
    });
    await setCreditAllocation(db, { userId: owner }, org, {
      userId: editor,
      type: 'monthly',
      limit: 1500,
    });
    await setCreditAllocation(db, { userId: owner }, org, { userId: viewer, type: 'none' });
    expect((await balance(org)).totalAvailable).toBe(before.totalAvailable);

    const r = await reserveDocumentCredits(db, { userId: manager }, org, {
      service: 'send-for-signature',
      credits: 20,
      idempotencyKey: 'mgr-send-1',
    });
    await redeemDocumentCredits(db, r.holdId);
    expect((await balance(org)).totalAvailable).toBe(before.totalAvailable - 20);
    const members = await listMemberUsage(db, { userId: owner }, org);
    const m = members.find((x) => x.userId === manager)!;
    expect(m).toMatchObject({ limit: 1000, used: 20, remaining: 980 });

    await expect(
      reserveDocumentCredits(db, { userId: manager }, org, {
        service: 'ocr',
        credits: 981,
        idempotencyKey: 'mgr-too-much',
      }),
    ).rejects.toThrow(/allocation/);
  });

  it('blocks impossible reductions and members without spending access', async () => {
    await expect(
      setCreditAllocation(db, { userId: owner }, org, {
        userId: manager,
        type: 'fixed',
        limit: 10,
      }),
    ).rejects.toThrow(/already used/);
    await expect(
      reserveDocumentCredits(db, { userId: viewer }, org, {
        service: 'merge',
        credits: 10,
        idempotencyKey: 'viewer-1',
      }),
    ).rejects.toThrow();
    await expect(
      setCreditAllocation(db, { userId: manager }, org, {
        userId: editor,
        type: 'fixed',
        limit: 5,
      }),
    ).rejects.toThrow(/billing administrators/);
  });

  it('reserved mode cannot assign more than the organization holds', async () => {
    await saveBillingProfile(db, { userId: owner }, org, { allocationMode: 'reserved' });
    await expect(
      setCreditAllocation(db, { userId: owner }, org, {
        userId: editor,
        type: 'fixed',
        limit: 999_999,
      }),
    ).rejects.toThrow(/Reserved allocations/);
    await saveBillingProfile(db, { userId: owner }, org, { allocationMode: 'caps' });
  });

  it('removing an allocation keeps history and returns capacity', async () => {
    await removeCreditAllocation(db, { userId: owner }, org, manager);
    const tx = await listCreditTransactions(db, { userId: owner }, org, { type: 'credit_usage' });
    expect(tx.rows.some((t) => t.userId === manager && t.credits === -20)).toBe(true);
    const all = await listCreditTransactions(db, { userId: owner }, org, {
      type: 'allocation_adjustment',
    });
    expect(all.rows.length).toBeGreaterThanOrEqual(4);
    expect(all.rows.every((t) => t.credits === null && t.amountMinor === null)).toBe(true);
  });

  it('members see only their own usage; finance viewers read but cannot change', async () => {
    const mine = await listCreditTransactions(db, { userId: manager }, org);
    expect(mine.rows.every((t) => t.userId === manager)).toBe(true);
    expect(mine.rows.some((t) => t.type === 'credit_purchase')).toBe(false);
    const fin = await getCreditDashboard(db, { userId: finance }, org);
    expect(fin.access).toMatchObject({ finance: true, manage: false });
    expect(fin.kind).toBe('organization');
    expect(fin.allocation?.members.length).toBeGreaterThanOrEqual(4);
    await expect(
      saveBillingProfile(db, { userId: finance }, org, { billingName: 'X' }),
    ).rejects.toThrow();
  });
});

describe('dashboard and subscriptions', () => {
  it('reports real balances, usage and recent transactions; purchases appear once', async () => {
    const d = await getCreditDashboard(db, { userId: owner }, personal);
    expect(d.kind).toBe('individual');
    expect(d.rate.headline).toBe('10 Credits = $0.10');
    expect(d.balance.available).toBe(1240);
    expect(d.plan.name).toBe('Pay Per Use');
    expect(d.usage.used).toBe(10);
    expect(d.usage.byCategory).toEqual([
      { key: 'tools', label: 'Document Tools', credits: 10, pct: 100 },
    ]);
    const purchases = d.recent.filter((t) => t.type === 'credit_purchase');
    expect(new Set(purchases.map((p) => p.id)).size).toBe(purchases.length);
    const usage = d.recent.find((t) => t.type === 'credit_usage')!;
    expect(usage).toMatchObject({ credits: -10, amountMinor: null, description: 'Merge PDF' });
  });

  it('plans include monthly Document Credits by default', () => {
    expect(resolveCreditSettings(null).planAllowances).toEqual({
      starter: 1000,
      business: 2500,
      team: 5000,
    });
    // An explicit admin choice (even none) wins over the default.
    expect(resolveCreditSettings({ planAllowances: {} }).planAllowances).toEqual({});
  });

  it('grants a configured plan allowance once, expires it next period, keeps purchases', async () => {
    const ws = (await createWorkspace(db, { userId: owner }, { name: 'Sub DC' })).id;
    await buyCredits(ws, owner, 500);
    await ownerDb.db.execute(sql`
      insert into app_config (key, value, description) values (${CREDIT_SETTINGS_KEY},
        ${JSON.stringify({ planAllowances: { dc_test_plan: 999 } })}::jsonb, 'test')
      on conflict (key) do update set value = excluded.value`);
    const end = new Date(Date.now() + 30 * 86_400_000);
    const grant = (invoiceId: string, reason: string) =>
      withBillingSystem(db, (tx) =>
        grantSubscriptionAllowance(tx, {
          workspaceId: ws,
          invoiceId,
          planCode: 'dc_test_plan',
          planName: 'Test',
          billingReason: reason,
          periodEnd: end,
        }),
      );
    try {
      await grant(`in_dc_1_${Date.now()}`, 'subscription_create');
      const k = `in_dc_dupe_${Date.now()}`;
      await grant(k, 'subscription_cycle');
      await grant(k, 'subscription_cycle');
      const b = await balance(ws);
      expect(b.ledger.subscription).toBe(999);
      expect(b.ledger.purchased).toBe(500);
      // Spending uses the allowance first.
      const r = await reserveDocumentCredits(db, { userId: owner }, ws, {
        service: 'merge',
        credits: 10,
        idempotencyKey: 'sub-first',
      });
      expect(r.plan).toEqual({ subscription: 10 });
      // An annual invoice grants twelve months of the monthly allowance at once.
      const start = new Date();
      const yearEnd = new Date(start.getTime() + 365 * 86_400_000);
      const annual = await withBillingSystem(db, (tx) =>
        grantSubscriptionAllowance(tx, {
          workspaceId: ws,
          invoiceId: `in_dc_year_${Date.now()}`,
          planCode: 'dc_test_plan',
          planName: 'Test',
          billingReason: 'subscription_cycle',
          periodStart: start,
          periodEnd: yearEnd,
        }),
      );
      expect(annual).toBe(999 * 12);
    } finally {
      await ownerDb.db.execute(sql`delete from app_config where key = ${CREDIT_SETTINGS_KEY}`);
    }
  });
});

describe('founder admin', () => {
  it('only platform admins create and publish rate versions', async () => {
    await expect(
      createCreditRateDraft(
        db,
        { userId: owner },
        {
          currency: 'CAD',
          per100Minor: 140,
          minCredits: 100,
          maxCredits: 100000,
          packages: [100, 500],
          allowCustom: false,
          note: 'test',
        },
      ),
    ).rejects.toThrow(/Founder Admin/);
    await expect(getCreditReport(db, { userId: owner })).rejects.toThrow(/Founder Admin/);
    await expect(publishCreditRate(db, { userId: owner }, crypto.randomUUID())).rejects.toThrow();
  });

  it('an unpublished draft never changes the sale rate', async () => {
    await ownerDb.db.insert(schema.creditRateVersions).values({
      currency: 'USD',
      per100Minor: 500,
      packages: [100],
      status: 'draft',
      note: 'not approved',
    });
    const plan = await beginCheckout(db, { userId: owner }, personal, {
      kind: 'document_credits',
      credits: 500,
    });
    expect(plan.lineItem.amountCents).toBe(500);
    await ownerDb.db.execute(sql`delete from credit_rate_versions where note = 'not approved'`);
  });
});

describe('demo seed', () => {
  it('refuses production and is idempotent', async () => {
    await expect(seedBillingDemo(ownerDb.db, { APP_ENV: 'production' })).rejects.toThrow();
    const a = await seedBillingDemo(ownerDb.db, { APP_ENV: 'test' });
    const b = await seedBillingDemo(ownerDb.db, { APP_ENV: 'test' });
    expect(b).toEqual(a);
    const morgan = 'demo-morgan-reed';
    const d = await getCreditDashboard(db, { userId: morgan }, a.organization);
    expect(d.kind).toBe('organization');
    // 5,000 + 1,000 purchased − 60 last month; 5,000 allowance − 125 this month.
    expect(d.balance.pools.purchased).toBe(5940);
    expect(d.balance.pools.subscription).toBe(4875);
    expect(d.allowance).toMatchObject({ granted: 5000, used: 125, remaining: 4875 });
    expect(d.allocation?.members).toHaveLength(4);
  });
});
