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
  creditsForAmount,
  amountProblem,
  PRICING_APPROVALS_KEY,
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
  minCredits: 500,
  maxCredits: 100000,
  packages: [1000, 2000, 5000, 10000, 50000],
  allowCustom: true,
  reviewAboveCredits: 50000,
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
  it('prices presets at 100 credits = $1.00 with no volume discount', () => {
    expect(packageOptions(USD).map((p) => [p.credits, p.amountMinor])).toEqual([
      [1000, 1000],
      [2000, 2000],
      [5000, 5000],
      [10000, 10000],
      [50000, 50000],
    ]);
    for (const p of packageOptions(USD)) expect(p.amountMinor / p.credits).toBe(1);
    expect(rateHeadline(USD)).toBe('100 Credits = $1.00');
  });
  it('turns custom amounts into whole credits and enforces the limits', () => {
    expect([500, 1500, 3500, 7500, 25000, 125000].map((a) => creditsForAmount(USD, a))).toEqual([
      500, 1500, 3500, 7500, 25000, 125000,
    ]);
    // Rounding rule: whole credits, rounded down; the charge is exactly their price.
    expect(creditsForAmount(USD, 1599)).toBe(1599);
    expect(quantityProblem(USD, 499)).toBe('Minimum credit purchase is $5.00 USD.');
    expect(quantityProblem(USD, 100001)).toMatch(/maximum/);
    expect(quantityProblem(USD, 50001)).toMatch(/need approval/);
    expect(quantityProblem({ ...USD, allowCustom: false }, 3300)).toMatch(/listed amounts/);
    expect(quantityProblem(USD, 3300)).toBeNull();
    expect(amountProblem(USD, '4.99')).toBe('Minimum credit purchase is $5.00 USD.');
    expect(amountProblem(USD, 'abc')).toMatch(/valid amount/);
    expect(amountProblem(USD, '-5')).toMatch(/valid amount/);
    expect(amountProblem(USD, '0')).toMatch(/greater than zero/);
    expect(amountProblem(USD, '$250')).toBeNull();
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
    const { plan, sid } = await buyCredits(personal, owner, 10000);
    expect(plan.lineItem).toMatchObject({ amountCents: 10000, currency: 'USD' });
    // Duplicate webhook: no second grant.
    await applyCheckoutCompleted(db, facts(sid, 10000));
    const b = await balance(personal);
    expect(b.ledger.purchased).toBe(10000);
    const status = await getCheckoutStatus(db, { userId: owner }, sid);
    expect(status?.documentCredits).toEqual({ purchased: 10000, before: 0, after: 10000 });
  });

  it('rejects quantities below the minimum and members without billing rights', async () => {
    await expect(
      beginCheckout(db, { userId: owner }, personal, { kind: 'document_credits', credits: 400 }),
    ).rejects.toThrow(/Minimum/);
    await expect(
      beginCheckout(db, { userId: editor }, org, { kind: 'document_credits', credits: 500 }),
    ).rejects.toThrow();
    await expect(
      beginCheckout(db, { userId: finance }, org, { kind: 'document_credits', credits: 500 }),
    ).rejects.toThrow();
  });

  it('sells at the published local price with the same 500-credit minimum', async () => {
    // A workspace with no saved billing country buys in the shopper's currency.
    const ca = await beginCheckout(db, { userId: owner }, org, {
      kind: 'document_credits',
      credits: 1000,
      countryCode: 'CA',
    });
    expect(ca.lineItem).toMatchObject({ currency: 'CAD', amountCents: 1400 });
    const gb = await beginCheckout(db, { userId: owner }, org, {
      kind: 'document_credits',
      amountMinor: 3750,
      countryCode: 'GB',
    });
    expect(gb.lineItem).toMatchObject({ currency: 'GBP', amountCents: 3750 });
    await expect(
      beginCheckout(db, { userId: owner }, org, {
        kind: 'document_credits',
        amountMinor: 700,
        countryCode: 'AU',
      }),
    ).rejects.toThrow('Minimum credit purchase is A$7.75 AUD.');
  });

  it('custom amounts: the server sets credits and price; nothing else is trusted', async () => {
    for (const [amount, credits] of [
      [500, 500],
      [1500, 1500],
      [3500, 3500],
      [100000, 100000],
    ] as const) {
      const p = await beginCheckout(db, { userId: owner }, personal, {
        kind: 'document_credits',
        amountMinor: amount,
      });
      expect(p.lineItem).toMatchObject({ amountCents: amount, currency: 'USD' });
      expect(p.lineItem.name).toContain(`${credits.toLocaleString('en-US')} Document Credits`);
    }
    await expect(
      beginCheckout(db, { userId: owner }, personal, {
        kind: 'document_credits',
        amountMinor: 499,
      }),
    ).rejects.toThrow('Minimum credit purchase is $5.00 USD.');
    await expect(
      beginCheckout(db, { userId: owner }, personal, {
        kind: 'document_credits',
        amountMinor: 100100,
      }),
    ).rejects.toThrow('The maximum credit purchase is $1,000.00 USD.');
    await expect(
      beginCheckout(db, { userId: owner }, personal, {
        kind: 'document_credits',
        amountMinor: 1000,
        credits: 50000,
      } as never),
    ).rejects.toThrow();
  });

  it('issues nothing for a failed payment or a mismatched amount', async () => {
    const plan = await beginCheckout(db, { userId: owner }, personal, {
      kind: 'document_credits',
      credits: 5000,
    });
    const sid = `cs_test_fail_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    const before = (await balance(personal)).ledger.purchased;
    await applyCheckoutClosed(db, sid, 'failed');
    await expect(applyCheckoutCompleted(db, facts(sid, 1))).rejects.toThrow(/does not match/);
    expect((await balance(personal)).ledger.purchased).toBe(before);
  });

  it('keeps personal and organization credits separate', async () => {
    await buyCredits(org, owner, 100000);
    expect((await balance(org)).ledger.purchased).toBe(100000);
    expect((await balance(personal)).ledger.purchased).toBe(10000);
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
    const { sid } = await buyCredits(personal, owner, 5000);
    await applyReversal(db, {
      paymentIntentId: `pi_${sid.slice(3)}`,
      kind: 'refund',
      amountRefunded: 2500,
    });
    let b = await balance(personal);
    expect(b.ledger.purchased).toBe(12500);
    // Same refund event again: no double reversal.
    await applyReversal(db, {
      paymentIntentId: `pi_${sid.slice(3)}`,
      kind: 'refund',
      amountRefunded: 2500,
    });
    b = await balance(personal);
    expect(b.ledger.purchased).toBe(12500);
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
      credits: 1000,
      idempotencyKey: 'merge-op-1',
    });
    const again = await reserveDocumentCredits(db, { userId: owner }, personal, {
      service: 'merge',
      credits: 1000,
      idempotencyKey: 'merge-op-1',
    });
    expect(again.holdId).toBe(r1.holdId);
    expect((await balance(personal)).totalAvailable).toBe(11500);
    await redeemDocumentCredits(db, r1.holdId);
    await redeemDocumentCredits(db, r1.holdId);
    const b = await balance(personal);
    expect(b.ledger.purchased).toBe(11500);
    expect(b.totalReserved).toBe(0);
  });

  it('releases credits when an operation fails', async () => {
    const r = await reserveDocumentCredits(db, { userId: owner }, personal, {
      service: 'compress',
      credits: 2000,
      idempotencyKey: 'compress-fail',
    });
    expect((await balance(personal)).totalAvailable).toBe(9500);
    await releaseDocumentCredits(db, r.holdId);
    expect((await balance(personal)).totalAvailable).toBe(11500);
    await expect(redeemDocumentCredits(db, r.holdId)).rejects.toThrow(/released/);
  });

  it('refuses to overspend, including under concurrency', async () => {
    const ws = (await createWorkspace(db, { userId: owner }, { name: 'Race DC' })).id;
    await buyCredits(ws, owner, 50000);
    const tries = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        reserveDocumentCredits(db, { userId: owner }, ws, {
          service: 'merge',
          credits: 15000,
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
    expect((await balance(ws)).totalAvailable).toBe(5000);
  });
});

describe('organization allocations', () => {
  it('allocation limits spending without issuing credits', async () => {
    const before = await balance(org);
    await setCreditAllocation(db, { userId: owner }, org, {
      userId: manager,
      type: 'fixed',
      limit: 100000,
    });
    await setCreditAllocation(db, { userId: owner }, org, {
      userId: editor,
      type: 'monthly',
      limit: 150000,
    });
    await setCreditAllocation(db, { userId: owner }, org, { userId: viewer, type: 'none' });
    expect((await balance(org)).totalAvailable).toBe(before.totalAvailable);

    const r = await reserveDocumentCredits(db, { userId: manager }, org, {
      service: 'send-for-signature',
      credits: 2000,
      idempotencyKey: 'mgr-send-1',
    });
    await redeemDocumentCredits(db, r.holdId);
    expect((await balance(org)).totalAvailable).toBe(before.totalAvailable - 2000);
    const members = await listMemberUsage(db, { userId: owner }, org);
    const m = members.find((x) => x.userId === manager)!;
    expect(m).toMatchObject({ limit: 100000, used: 2000, remaining: 98000 });

    await expect(
      reserveDocumentCredits(db, { userId: manager }, org, {
        service: 'ocr',
        credits: 98100,
        idempotencyKey: 'mgr-too-much',
      }),
    ).rejects.toThrow(/allocation/);
  });

  it('blocks impossible reductions and members without spending access', async () => {
    await expect(
      setCreditAllocation(db, { userId: owner }, org, {
        userId: manager,
        type: 'fixed',
        limit: 1000,
      }),
    ).rejects.toThrow(/already used/);
    await expect(
      reserveDocumentCredits(db, { userId: viewer }, org, {
        service: 'merge',
        credits: 1000,
        idempotencyKey: 'viewer-1',
      }),
    ).rejects.toThrow();
    await expect(
      setCreditAllocation(db, { userId: manager }, org, {
        userId: editor,
        type: 'fixed',
        limit: 500,
      }),
    ).rejects.toThrow(/billing administrators/);
  });

  it('reserved mode cannot assign more than the organization holds', async () => {
    await saveBillingProfile(db, { userId: owner }, org, { allocationMode: 'reserved' });
    await expect(
      setCreditAllocation(db, { userId: owner }, org, {
        userId: editor,
        type: 'fixed',
        limit: 9_999_999,
      }),
    ).rejects.toThrow(/Reserved allocations/);
    await saveBillingProfile(db, { userId: owner }, org, { allocationMode: 'caps' });
  });

  it('removing an allocation keeps history and returns capacity', async () => {
    await removeCreditAllocation(db, { userId: owner }, org, manager);
    const tx = await listCreditTransactions(db, { userId: owner }, org, { type: 'credit_usage' });
    expect(tx.rows.some((t) => t.userId === manager && t.credits === -2000)).toBe(true);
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
    expect(d.rate.headline).toBe('100 Credits = $1.00');
    expect(d.balance.available).toBe(11500);
    expect(d.plan.name).toBe('Pay Per Use');
    expect(d.usage.used).toBe(1000);
    expect(d.usage.byCategory).toEqual([
      { key: 'tools', label: 'Document Tools', credits: 1000, pct: 100 },
    ]);
    const purchases = d.recent.filter((t) => t.type === 'credit_purchase');
    expect(new Set(purchases.map((p) => p.id)).size).toBe(purchases.length);
    const usage = d.recent.find((t) => t.type === 'credit_usage')!;
    expect(usage).toMatchObject({ credits: -1000, amountMinor: null, description: 'Merge PDF' });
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
    await buyCredits(ws, owner, 50000);
    await ownerDb.db.execute(sql`
      insert into app_config (key, value, description) values (${CREDIT_SETTINGS_KEY},
        ${JSON.stringify({ planAllowances: { dc_test_plan: 999 } })}::jsonb, 'test')
      on conflict (key) do update set value = excluded.value`);
    // Allowances are granted only once approved for the credit rate in force. The migrations
    // approve the live rate, so clear that first (other test files may or may not have run),
    // and put the original back at the end.
    const [savedApprovals] = (await ownerDb.db.execute(
      sql`select value from app_config where key = ${PRICING_APPROVALS_KEY}`,
    )) as unknown as { value: unknown }[];
    await ownerDb.db.execute(sql`
      insert into app_config (key, value, description) values (${PRICING_APPROVALS_KEY}, '{}'::jsonb, 'test')
      on conflict (key) do update set value = excluded.value`);
    const pending = await withBillingSystem(db, (tx) =>
      grantSubscriptionAllowance(tx, {
        workspaceId: ws,
        invoiceId: `in_dc_unapproved_${Date.now()}`,
        planCode: 'dc_test_plan',
        planName: 'Test',
        billingReason: 'subscription_create',
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
      }),
    );
    expect(pending).toBe(0);
    const [usd] = (await ownerDb.db.execute(
      sql`select id from credit_rate_versions where currency = 'USD' and status = 'published'
        and coalesce(effective_at, published_at) <= now() order by coalesce(effective_at, published_at) desc limit 1`,
    )) as unknown as { id: string }[];
    await ownerDb.db.execute(sql`
      insert into app_config (key, value, description) values (${PRICING_APPROVALS_KEY},
        ${JSON.stringify({ allowancesRateId: usd!.id })}::jsonb, 'test')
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
      expect(b.ledger.purchased).toBe(50000);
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
      await ownerDb.db.execute(
        sql`delete from app_config where key in (${CREDIT_SETTINGS_KEY}, ${PRICING_APPROVALS_KEY})`,
      );
      if (savedApprovals)
        await ownerDb.db.execute(sql`
          insert into app_config (key, value, description) values (${PRICING_APPROVALS_KEY},
            ${JSON.stringify(savedApprovals.value)}::jsonb, 'Pricing approvals')`);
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
          minCredits: 500,
          maxCredits: 100000,
          packages: [1000, 5000],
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
      packages: [1000],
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
    // 50,000 + 10,000 purchased − 600 last month − 1,400 this month; no plan credits in the demo.
    expect(d.balance.pools.purchased).toBe(58000);
    expect(d.balance.pools.subscription).toBe(0);
    expect(d.allocation?.members).toHaveLength(4);
  });
});
