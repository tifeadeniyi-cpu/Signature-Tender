import { and, eq, isNull } from 'drizzle-orm';
import { schema, type Database } from '@st/db';

/**
 * Staging-only Billing & Credits demonstration data: one individual (Jordan Ellis) and one
 * organization (Reed Consulting, four members). Every dashboard figure comes from these persisted
 * rows: payments, invoices, ledger entries, holds and allocations. People are fictional
 * (example.test addresses, "(demo)" names); Stripe ids are marked demo and never charged.
 * Idempotent: a second run changes nothing. Refuses to run outside staging and test.
 */
export async function seedBillingDemo(owner: Database, env: { APP_ENV?: string }) {
  if (env.APP_ENV !== 'staging' && env.APP_ENV !== 'test')
    throw new Error('Billing demo data is for staging only. Set APP_ENV=staging to run it.');

  const people = [
    { id: 'demo-jordan-ellis', name: 'Jordan Ellis (demo)', email: 'jordan.ellis@example.test' },
    { id: 'demo-morgan-reed', name: 'Morgan Reed (demo)', email: 'morgan.reed@example.test' },
    { id: 'demo-alex-brooks', name: 'Alex Brooks (demo)', email: 'alex.brooks@example.test' },
    { id: 'demo-casey-johnson', name: 'Casey Johnson (demo)', email: 'casey.johnson@example.test' },
    { id: 'demo-taylor-cole', name: 'Taylor Cole (demo)', email: 'taylor.cole@example.test' },
  ];
  for (const p of people)
    await owner
      .insert(schema.user)
      .values({ ...p, emailVerified: true })
      .onConflictDoNothing();

  const role = async (key: string) => {
    const [r] = await owner
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(and(isNull(schema.roles.workspaceId), eq(schema.roles.key, key)));
    if (!r) throw new Error(`Role ${key} is not seeded`);
    return r.id;
  };

  const now = new Date();
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  const workspace = async (slug: string, name: string, createdBy: string) => {
    const [ws] = await owner
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, slug));
    if (ws) return { id: ws.id, created: false };
    const [row] = await owner
      .insert(schema.workspaces)
      .values({ name, slug, createdBy })
      .returning({ id: schema.workspaces.id });
    return { id: row!.id, created: true };
  };

  const pay = async (
    ws: string,
    v: {
      key: string;
      kind: 'document_credits' | 'subscription';
      description: string;
      credits?: number;
      amount: number;
      plan?: string;
      by: string;
      at: Date;
    },
  ) => {
    const [p] = await owner
      .insert(schema.payments)
      .values({
        workspaceId: ws,
        kind: v.kind,
        status: 'paid',
        description: `${v.description} (demo)`,
        documentCredits: v.credits ?? 0,
        planCode: v.plan ?? null,
        amountCents: v.amount,
        currency: 'USD',
        stripeInvoiceId: `in_demo_${v.key}`,
        createdBy: v.by,
        createdAt: v.at,
        paidAt: v.at,
      })
      .returning();
    await owner.insert(schema.invoices).values({
      workspaceId: ws,
      stripeInvoiceId: `in_demo_${v.key}`,
      number: `DEMO-${v.key.toUpperCase()}`,
      status: 'paid',
      description: `${v.description} (demo invoice, synthetic)`,
      amountDueCents: v.amount,
      amountPaidCents: v.amount,
      currency: 'usd',
      billingReason: v.kind === 'subscription' ? 'subscription_cycle' : 'manual',
      issuedAt: v.at,
    });
    if (v.kind === 'document_credits')
      await owner.insert(schema.documentCreditLedger).values({
        workspaceId: ws,
        pool: 'purchased',
        delta: v.credits!,
        entryType: 'purchase',
        idempotencyKey: `demo:docpurchase:${v.key}`,
        paymentId: p!.id,
        userId: v.by,
        note: `${v.description} (demo)`,
        createdAt: v.at,
      });
    return p!;
  };

  const grant = async (ws: string, key: string, credits: number, at: Date, note: string) =>
    owner.insert(schema.documentCreditLedger).values({
      workspaceId: ws,
      pool: 'subscription',
      delta: credits,
      entryType: 'subscription_grant',
      idempotencyKey: `demo:docsub:${key}`,
      periodEnd,
      note: `${note} (demo)`,
      createdAt: at,
    });

  const use = async (
    ws: string,
    key: string,
    userId: string,
    service: string,
    credits: number,
    at: Date,
    pool: 'subscription' | 'purchased' = 'purchased',
  ) => {
    const [h] = await owner
      .insert(schema.documentCreditHolds)
      .values({
        workspaceId: ws,
        userId,
        service,
        referenceType: 'demo',
        referenceId: key,
        amount: credits,
        plan: { [pool]: credits },
        status: 'consumed',
        idempotencyKey: `demo:${key}`,
        createdAt: at,
        settledAt: at,
      })
      .returning();
    await owner.insert(schema.documentCreditLedger).values({
      workspaceId: ws,
      pool,
      delta: -credits,
      entryType: 'redemption',
      idempotencyKey: `demo:redeem:${key}`,
      userId,
      service,
      holdId: h!.id,
      referenceType: 'demo',
      referenceId: key,
      createdAt: at,
    });
  };

  // Individual: Jordan Ellis.
  const jordan = await workspace('demo-jordan-ellis-billing', 'Jordan Ellis (demo)', people[0]!.id);
  if (jordan.created) {
    await owner
      .insert(schema.workspaceMemberships)
      .values({ workspaceId: jordan.id, userId: people[0]!.id, roleId: await role('owner') })
      .onConflictDoNothing();
    await owner.insert(schema.billingProfiles).values({
      workspaceId: jordan.id,
      accountType: 'individual',
      billingName: 'Jordan Ellis (demo)',
    });
    await owner.insert(schema.billingAccounts).values({
      workspaceId: jordan.id,
      planCode: 'starter',
      stripeSubscriptionId: 'sub_demo_jordan',
      subscriptionStatus: 'active',
      currentPeriodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      currentPeriodEnd: periodEnd,
      billingCountry: 'US',
    });
    await pay(jordan.id, {
      key: 'jordan_sub',
      kind: 'subscription',
      description: 'Starter plan',
      amount: 899,
      plan: 'starter',
      by: people[0]!.id,
      at: day(9),
    });
    await grant(
      jordan.id,
      'jordan',
      899,
      day(9),
      'Starter: 899 Document Credits for this billing period',
    );
    await pay(jordan.id, {
      key: 'jordan_1000',
      kind: 'document_credits',
      description: '1,000 Document Credits',
      credits: 1000,
      amount: 1000,
      by: people[0]!.id,
      at: day(8),
    });
    await use(
      jordan.id,
      'jordan-1',
      people[0]!.id,
      'send-for-signature',
      20,
      day(7),
      'subscription',
    );
    await use(jordan.id, 'jordan-2', people[0]!.id, 'merge', 10, day(6), 'subscription');
    await use(jordan.id, 'jordan-3', people[0]!.id, 'compress', 10, day(4), 'subscription');
    await use(
      jordan.id,
      'jordan-4',
      people[0]!.id,
      'send-for-signature',
      20,
      day(2),
      'subscription',
    );
    await use(jordan.id, 'jordan-5', people[0]!.id, 'ocr', 15, day(1), 'subscription');
  }

  // Organization: Reed Consulting.
  const reed = await workspace('demo-reed-consulting', 'Reed Consulting (demo)', people[1]!.id);
  if (reed.created) {
    const members: [number, string][] = [
      [1, 'admin'],
      [2, 'manager'],
      [3, 'manager'],
      [4, 'editor'],
    ];
    for (const [i, key] of members)
      await owner
        .insert(schema.workspaceMemberships)
        .values({ workspaceId: reed.id, userId: people[i]!.id, roleId: await role(key) })
        .onConflictDoNothing();
    await owner.insert(schema.billingProfiles).values({
      workspaceId: reed.id,
      accountType: 'organization',
      billingName: 'Reed Consulting (demo)',
      billingEmail: 'billing@example.test',
    });
    await owner.insert(schema.billingAccounts).values({
      workspaceId: reed.id,
      planCode: 'team',
      stripeSubscriptionId: 'sub_demo_reed',
      subscriptionStatus: 'active',
      currentPeriodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      currentPeriodEnd: periodEnd,
      billingCountry: 'US',
    });
    const admin = people[1]!.id;
    await pay(reed.id, {
      key: 'reed_sub_prev',
      kind: 'subscription',
      description: 'Team plan',
      amount: 4999,
      plan: 'team',
      by: admin,
      at: day(40),
    });
    await pay(reed.id, {
      key: 'reed_sub',
      kind: 'subscription',
      description: 'Team plan',
      amount: 4999,
      plan: 'team',
      by: admin,
      at: day(10),
    });
    await grant(
      reed.id,
      'reed',
      5000,
      day(10),
      'Team: 5,000 Document Credits for this billing period',
    );
    await pay(reed.id, {
      key: 'reed_5000',
      kind: 'document_credits',
      description: '5,000 Document Credits',
      credits: 5000,
      amount: 5000,
      by: admin,
      at: day(45),
    });
    await pay(reed.id, {
      key: 'reed_1000',
      kind: 'document_credits',
      description: '1,000 Document Credits',
      credits: 1000,
      amount: 1000,
      by: admin,
      at: day(5),
    });
    // Last month: purchased credits.
    let n = 0;
    for (const [i, svc, c, d] of [
      [2, 'send-for-signature', 20, 38],
      [3, 'merge', 10, 36],
      [2, 'compress', 10, 33],
      [4, 'send-for-signature', 20, 31],
    ] as [number, string, number, number][])
      await use(reed.id, `reed-p${n++}`, people[i]!.id, svc, c, day(d), 'purchased');
    // This month: the allowance first.
    for (const [i, svc, c, d] of [
      [2, 'send-for-signature', 20, 9],
      [2, 'send-for-signature', 20, 8],
      [3, 'merge', 10, 8],
      [3, 'ocr', 15, 7],
      [4, 'split', 10, 6],
      [1, 'send-for-signature', 20, 5],
      [2, 'compress', 10, 3],
      [3, 'send-for-signature', 20, 2],
    ] as [number, string, number, number][])
      await use(reed.id, `reed-s${n++}`, people[i]!.id, svc, c, day(d), 'subscription');
    const alloc = [
      [2, 'monthly', 1200],
      [3, 'monthly', 1500],
      [4, 'fixed', 500],
    ] as [number, 'monthly' | 'fixed', number][];
    for (const [i, type, limit] of alloc) {
      await owner.insert(schema.creditAllocations).values({
        workspaceId: reed.id,
        userId: people[i]!.id,
        allocType: type,
        limitCredits: limit,
        periodStart: day(60),
        updatedBy: admin,
      });
      await owner.insert(schema.creditAllocationEvents).values({
        workspaceId: reed.id,
        userId: people[i]!.id,
        action: 'create',
        before: null,
        after: { type, limit },
        actorUserId: admin,
        createdAt: day(60),
      });
    }
  }
  return { individual: jordan.id, organization: reed.id };
}
