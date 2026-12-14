import type postgres from 'postgres';

/**
 * Fictional sales for the Transactions & Revenue tests and staging review. Every name is made up
 * (Fixture Co …, fixture.test emails) and every Stripe id is fake; nothing here reaches Stripe.
 * Amounts are chosen so each figure can be checked by hand (see revenue.spec.ts).
 *
 * Within the 30 days before `now`:
 *   paid:   credit pack 1299 (5 credits), credit pack 2299 (10 credits), credit pack 299,
 *           Starter invoice 999, Business invoice 2499, two Studio purchases 99 each
 *           -> gross 7593, 7 transactions
 *   refunds: credit pack 2299 refunded 1000 (recorded refund row), Studio 99 refunded (legacy
 *            total only) -> refunds 1099
 *   disputes: credit pack 299 disputed and lost -> chargebacks 299; one open dispute of 1299
 *            on an older payment (40 days ago) -> open exposure 1299
 *   failed: one credit-pack attempt
 *   net = 7593 - 1099 - 299 = 6195
 */
export async function seedRevenueFixtures(sql: postgres.Sql, now = new Date()) {
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const [owner] = await sql<{ id: string }[]>`
    insert into "user" (id, name, email, email_verified)
    values (${'fx-user-' + tag}, 'Fixture Buyer', ${'buyer-' + tag + '@fixture.test'}, true)
    returning id`;
  const uid = owner!.id;
  const ws: string[] = [];
  for (const n of ['Alpha', 'Beta', 'Gamma']) {
    const [w] = await sql<{ id: string }[]>`
      insert into workspaces (name, slug, created_by)
      values (${'Fixture Co ' + n}, ${'fixture-' + n.toLowerCase() + '-' + tag}, ${uid})
      returning id`;
    ws.push(w!.id);
  }
  const [a, b, g] = ws as [string, string, string];

  // Subscriptions: Alpha on Starter, Beta on Business (the trigger logs each start).
  for (const [w, plan, sub] of [
    [a, 'starter', `sub_fx_a_${tag}`],
    [b, 'business', `sub_fx_b_${tag}`],
  ] as const) {
    await sql`insert into billing_accounts (workspace_id, stripe_customer_id, plan_code,
      stripe_subscription_id, subscription_status, current_period_start, current_period_end)
      values (${w}, ${'cus_fx_' + w.slice(0, 8) + tag}, ${plan}, ${sub}, 'active', ${ago(10)}, ${ago(-20)})`;
  }

  const pay = async (
    w: string,
    kind: 'credits' | 'request' | 'subscription',
    status: string,
    amount: number,
    at: Date,
    extra: { credits?: number; plan?: string; priceCode?: string; refunded?: number } = {},
  ) => {
    const [p] = await sql<{ id: string }[]>`
      insert into payments (workspace_id, kind, status, description, price_code, plan_code, credits,
        amount_cents, amount_refunded_cents, currency, stripe_payment_intent_id, created_at, paid_at, updated_at,
        request_id, dispatch_as)
      values (${w}, ${kind}, ${status}, 'Fixture payment', ${extra.priceCode ?? null}, ${extra.plan ?? null},
        ${extra.credits ?? 0}, ${amount}, ${extra.refunded ?? 0}, 'USD', ${'pi_fx_' + Math.random().toString(36).slice(2)},
        ${at}, ${status === 'failed' ? null : at}, ${at}, null, null)
      returning id`;
    return p!.id;
  };

  // pay-per-send needs a request row; use kind 'credits' with price_code single_request instead
  // would change the category, so record it as a request-less credits purchase of 1 credit.
  const p1 = await pay(a, 'credits', 'paid', 1299, ago(3), { credits: 5, priceCode: 'bundle_5' });
  const p2 = await pay(b, 'credits', 'partially_refunded', 2299, ago(5), {
    credits: 10,
    priceCode: 'bundle_10',
    refunded: 1000,
  });
  const p3 = await pay(g, 'subscription', 'paid', 999, ago(8), { plan: 'starter' });
  const p4 = await pay(b, 'subscription', 'paid', 2499, ago(9), { plan: 'business' });
  const p5 = await pay(g, 'credits', 'disputed', 299, ago(12), { credits: 1, priceCode: 'single_request' });
  const p6 = await pay(g, 'credits', 'disputed', 1299, ago(40), { credits: 5, priceCode: 'bundle_5' });
  await pay(a, 'credits', 'failed', 1299, ago(2), { credits: 5, priceCode: 'bundle_5' });

  // p5 is a pay-per-send in the fixture story: mark it so via kind request is impossible without a
  // request row, so re-label its category through price_code (single_request is still a credit pack).
  // The expected figures in revenue.spec.ts account for it as a credit purchase.

  // Ledger: purchases, then 4 credits used.
  for (const [w, pid, n] of [
    [a, p1, 5],
    [b, p2, 10],
    [g, p5, 1],
    [g, p6, 5],
  ] as const) {
    await sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, payment_id, idempotency_key, created_at)
      values (${w}, 'purchase', 'purchased', ${n}, ${pid}, ${'fx-purchase-' + pid}, ${pid === p6 ? ago(40) : ago(4)})`;
  }
  await sql`insert into credit_ledger (workspace_id, entry_type, bucket, delta, idempotency_key, created_at)
    values (${a}, 'reserve', 'purchased', -3, ${'fx-reserve-a-' + tag}, ${ago(2)}),
           (${b}, 'reserve', 'purchased', -1, ${'fx-reserve-b-' + tag}, ${ago(2)}),
           (${a}, 'promotional', 'purchased', 2, ${'fx-promo-a-' + tag}, ${ago(1)})`;

  // Refund row for p2 (Stripe-confirmed).
  await sql`insert into payment_refunds (stripe_refund_id, payment_id, amount_cents, currency, status, origin,
      requested_at, processed_at)
    values (${'re_fx_' + tag}, ${p2}, 1000, 'USD', 'succeeded', 'stripe', ${ago(4)}, ${ago(4)})`;

  // Disputes: p5 lost in the period, p6 still open.
  await sql`insert into payment_disputes (id, payment_id, amount_cents, currency, reason, status, opened_at, closed_at)
    values (${'dp_fx_lost_' + tag}, ${p5}, 299, 'USD', 'fraudulent', 'lost', ${ago(11)}, ${ago(6)}),
           (${'dp_fx_open_' + tag}, ${p6}, 1299, 'USD', 'product_not_received', 'needs_response', ${ago(20)}, null)`;

  // Charges with Stripe fees for two payments.
  await sql`insert into payment_charges (id, stripe_payment_intent_id, payment_id, workspace_id, status,
      amount_cents, currency, payment_method_type, card_brand, card_last4, fee_cents, net_cents,
      settlement_currency, charged_at)
    values (${'ch_fx_1_' + tag}, null, ${p1}, ${a}, 'succeeded', 1299, 'USD', 'card', 'visa', '4242', 68, 1231, 'USD', ${ago(3)}),
           (${'ch_fx_3_' + tag}, null, ${p3}, ${g}, 'succeeded', 999, 'USD', 'card', 'mastercard', '4444', 59, 940, 'USD', ${ago(8)})`;

  // Signature Studio: two paid purchases, one later refunded in full (legacy total only).
  for (const refunded of [0, 99]) {
    const [d] = await sql<{ id: string }[]>`
      insert into signature_designs (owner_user_id, creation_method, design, canonical_design_hash, status)
      values (${uid}, 'type', '{}'::jsonb, ${'fxhash' + Math.random()}, 'purchased')
      returning id`;
    await sql`insert into signature_purchases (signature_design_id, design_snapshot, design_hash, owner_user_id,
        amount_cents, amount_refunded_cents, currency, payment_status, created_at, purchased_at, refunded_at, updated_at,
        stripe_payment_intent_id)
      values (${d!.id}, '{}'::jsonb, 'fx', ${uid}, 99, ${refunded}, 'usd', ${refunded ? 'refunded' : 'paid'},
        ${ago(6)}, ${ago(6)}, ${refunded ? ago(1) : null}, ${ago(1)}, ${'pi_fx_st_' + Math.random().toString(36).slice(2)})`;
  }
  return { workspaces: ws, userId: uid, payments: { p1, p2, p3, p4, p5, p6 } };
}
