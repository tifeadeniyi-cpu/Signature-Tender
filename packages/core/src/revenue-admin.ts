import { and, eq, sql } from 'drizzle-orm';
import { schema, type Database } from '@st/db';
import { AppError } from './errors';
import { resolveCheckoutPrice } from './pricing-engine-db';

/**
 * Staff money actions for Transactions & Revenue: refunds, credit adjustments, subscription
 * changes, dispute handling and review flags. Each runs as the billing system only after the
 * database confirms the staff member's role allows it (st_admin_require_perm), and each writes a
 * row to the hash-chained revenue_admin_actions log plus the general audit log.
 *
 * Stripe calls happen in the web layer, between "request" and "result" here, so this package
 * stays free of the Stripe SDK. A refund is only ever marked completed by Stripe's own answer
 * (the API response or the webhook), never by this code.
 */

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Perm = 'revenue.manage' | 'revenue.view';

/** Postgres returns bigint counts as strings inside jsonb; make them numbers. */
function numbers<T>(v: T): T {
  if (Array.isArray(v)) return v.map(numbers) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = numbers(x);
    return o as T;
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v) && v.length < 16) return Number(v) as T;
  return v;
}

function denied(err: unknown): never {
  const code =
    (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  if (code === '42501') throw new AppError('forbidden', 'Your admin role does not allow this.');
  throw err;
}

async function withRevenueAdmin<T>(
  db: Database,
  staffUserId: string,
  view: string,
  fn: (tx: Tx) => Promise<T>,
  perm: Perm = 'revenue.manage',
): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${staffUserId}, true)`);
      await tx.execute(sql`select set_config('app.system_actor', 'billing', true)`);
      await tx.execute(sql`select st_admin_require_perm(${perm}, ${view})`);
      return fn(tx);
    });
  } catch (err) {
    denied(err);
  }
}

async function one<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T> {
  const rows = (await tx.execute(q)) as unknown as { o: T }[];
  return numbers(rows[0]?.o as T);
}

const isUuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function cleanReason(v: unknown, what = 'a reason'): string {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 500) : '';
  if (s.length < 5) throw new AppError('invalid', `Give ${what} (at least a few words).`);
  return s;
}

interface ActionRow {
  action: string;
  targetRef: string | null;
  saleId?: string | null;
  workspaceId?: string | null;
  stripeObject?: string | null;
  amountCents?: number | null;
  currency?: string | null;
  reason: string;
  details?: Record<string, unknown>;
}

/** Writes the tamper-evident action row and the matching audit event, in the same transaction. */
async function logAction(tx: Tx, staffUserId: string, a: ActionRow) {
  await tx.insert(schema.revenueAdminActions).values({
    action: a.action,
    targetRef: a.targetRef,
    saleId: a.saleId ?? null,
    workspaceId: a.workspaceId ?? null,
    stripeObject: a.stripeObject ?? null,
    amountCents: a.amountCents ?? null,
    currency: a.currency ?? null,
    reason: a.reason,
    details: a.details ?? {},
    actorUserId: staffUserId,
  });
  await tx.execute(sql`insert into audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
    values (null, ${staffUserId}, ${`admin.revenue_${a.action}`}, 'revenue', ${a.targetRef ?? ''},
      ${JSON.stringify({ amountCents: a.amountCents ?? null, currency: a.currency ?? null, stripe: a.stripeObject ?? null })}::jsonb)`);
}

// ---------------------------------------------------------------------------------------------
// Refunds

/** Our reason codes, and the reason Stripe is given (Stripe accepts only three). */
export const REFUND_REASONS = {
  customer_request: { label: 'Customer requested', stripe: 'requested_by_customer' },
  duplicate: { label: 'Duplicate payment', stripe: 'duplicate' },
  service_issue: { label: 'Service problem', stripe: 'requested_by_customer' },
  billing_error: { label: 'Billing error', stripe: 'requested_by_customer' },
  goodwill: { label: 'Goodwill gesture', stripe: 'requested_by_customer' },
  fraud: { label: 'Suspected fraud', stripe: 'fraudulent' },
  other: { label: 'Other', stripe: 'requested_by_customer' },
} as const;
export type RefundReasonCode = keyof typeof REFUND_REASONS;

export interface RefundContext {
  id: string;
  ref: string;
  source: 'payment' | 'studio';
  product: string;
  category: string;
  status: string;
  paid: boolean;
  amount: number;
  currency: string;
  occurred_at: string;
  payment_intent: string | null;
  workspace_id: string | null;
  account: string | null;
  refunded: number;
  pending: number;
  open_dispute: boolean;
  lost_dispute: boolean;
  credits: number;
  credits_reversed: number;
  purchased_balance: number | null;
  entitlement_active: boolean | null;
  livemode: boolean | null;
  history: { at: string; action: string; amount: number | null; reason: string; by: string | null }[];
  refunds: { amount: number; status: string; origin: string; requested_at: string; processed_at: string | null; failure: string | null }[];
}

export const refundableCents = (c: RefundContext) => Math.max(0, c.amount - c.refunded - c.pending);

/** Why this sale cannot be refunded from here; empty when it can. */
export function refundBlockers(c: RefundContext): string[] {
  const out: string[] = [];
  if (!c.paid) out.push('This payment was never collected, so there is nothing to refund.');
  if (c.status === 'duplicate')
    out.push('This duplicate payment is refunded automatically by Signature Tender.');
  if (c.open_dispute)
    out.push('The customer has an open dispute with their bank. Respond to the dispute in Stripe instead; a refund now could repay them twice.');
  if (c.lost_dispute) out.push('A dispute on this payment was lost, so the money has already gone back to the customer.');
  if (!c.payment_intent) out.push('There is no Stripe payment on record for this transaction.');
  if (c.paid && c.pending > 0)
    out.push('A refund is already waiting for Stripe to confirm it. Wait for it to finish first.');
  else if (c.paid && refundableCents(c) <= 0) out.push('This payment has already been fully refunded.');
  return out;
}

/**
 * What a refund of `amountCents` would take back. Mirrors applyReversal in billing.ts, which the
 * webhook runs once Stripe confirms the refund: credits in proportion to the amount (all of
 * them on a full refund), never more than the workspace still holds.
 */
export function refundImpact(c: RefundContext, amountCents: number) {
  const refundedAfter = Math.min(c.amount, c.refunded + amountCents);
  const full = refundedAfter >= c.amount;
  const target = full ? c.credits : Math.floor((c.credits * refundedAfter) / Math.max(1, c.amount));
  const wanted = Math.max(0, target - c.credits_reversed);
  const removable = c.purchased_balance == null ? wanted : Math.min(wanted, Math.max(0, c.purchased_balance));
  return {
    full,
    statusAfter: full ? 'Refunded' : 'Partially refunded',
    creditsRemoved: removable,
    creditsAlreadyUsed: wanted - removable,
    revokesStudioDownload: c.source === 'studio' && !!c.entitlement_active,
  };
}

export async function getRefundContext(db: Database, staffUserId: string, saleId: string) {
  if (!isUuid(saleId)) return null;
  return withRevenueAdmin(db, staffUserId, 'revenue_refund', (tx) =>
    one<RefundContext | null>(tx, sql`select st_admin_revenue_refund_context(${saleId}::uuid) as o`),
  );
}

export interface RefundRequest {
  refundId: string;
  key: string;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  stripeReason: (typeof REFUND_REASONS)[RefundReasonCode]['stripe'];
  ref: string;
  /** True when this key was already used: the earlier request is returned, nothing new is made. */
  repeat: boolean;
  status: string;
}

/**
 * Records a staff refund as "requested" before Stripe is called. The key comes from the form, so
 * a double click or a retried submit finds the same row instead of refunding twice; the same key
 * is sent to Stripe as its idempotency key.
 */
export async function requestRefund(
  db: Database,
  staffUserId: string,
  input: { saleId: string; amountCents: number; reasonCode: string; note: string; key: string },
): Promise<RefundRequest> {
  if (!isUuid(input.saleId)) throw new AppError('not_found', 'Transaction not found.');
  if (!isUuid(input.key)) throw new AppError('invalid', 'Reload the page and try again.');
  const code = input.reasonCode as RefundReasonCode;
  if (!(code in REFUND_REASONS)) throw new AppError('invalid', 'Choose a reason for the refund.');
  const note = cleanReason(input.note, 'a note explaining the refund');
  const amount = Math.trunc(Number(input.amountCents));
  return withRevenueAdmin(db, staffUserId, 'revenue_refund', async (tx) => {
    const [prior] = await tx
      .select()
      .from(schema.paymentRefunds)
      .where(eq(schema.paymentRefunds.idempotencyKey, input.key));
    const c = await one<RefundContext | null>(
      tx,
      sql`select st_admin_revenue_refund_context(${input.saleId}::uuid) as o`,
    );
    if (!c) throw new AppError('not_found', 'Transaction not found.');
    if (prior) {
      if ((prior.paymentId ?? prior.studioPurchaseId) !== input.saleId)
        throw new AppError('conflict', 'Reload the page and try again.');
      return {
        refundId: prior.id,
        key: input.key,
        paymentIntentId: prior.stripePaymentIntentId ?? c.payment_intent ?? '',
        amountCents: prior.amountCents,
        currency: prior.currency,
        stripeReason: REFUND_REASONS[(prior.reasonCode as RefundReasonCode) ?? 'other']?.stripe ?? 'requested_by_customer',
        ref: c.ref,
        repeat: true,
        status: prior.status,
      };
    }
    const blockers = refundBlockers(c);
    if (blockers.length) throw new AppError('conflict', blockers[0]!);
    const max = refundableCents(c);
    if (!Number.isFinite(amount) || amount < 1 || amount > max)
      throw new AppError('invalid', `Refund between 0.01 and ${(max / 100).toFixed(2)} ${c.currency}.`);
    // Serialize refunds of the same sale, then re-check what is left under the lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'refund:' + c.id}, 0))`);
    const [{ open } = { open: 0 }] = (await tx.execute(sql`
      select coalesce(sum(amount_cents), 0)::int as open from payment_refunds
      where (payment_id = ${c.id}::uuid or studio_purchase_id = ${c.id}::uuid)
        and status in ('requested', 'pending', 'requires_action')`)) as unknown as { open: number }[];
    if (open > 0) throw new AppError('conflict', 'A refund is already waiting for Stripe to confirm it.');
    const [row] = await tx
      .insert(schema.paymentRefunds)
      .values({
        stripePaymentIntentId: c.payment_intent,
        paymentId: c.source === 'payment' ? c.id : null,
        studioPurchaseId: c.source === 'studio' ? c.id : null,
        amountCents: amount,
        currency: c.currency,
        status: 'requested',
        reasonCode: code,
        reason: note,
        origin: 'admin',
        requestedBy: staffUserId,
        idempotencyKey: input.key,
        requestedAt: new Date(),
      })
      .returning({ id: schema.paymentRefunds.id });
    const impact = refundImpact(c, amount);
    await logAction(tx, staffUserId, {
      action: 'refund_requested',
      targetRef: c.ref,
      saleId: c.id,
      workspaceId: c.workspace_id,
      stripeObject: c.payment_intent,
      amountCents: amount,
      currency: c.currency,
      reason: `${REFUND_REASONS[code].label}: ${note}`,
      details: {
        refundId: row!.id,
        full: impact.full,
        creditsToRemove: impact.creditsRemoved,
        revokesStudioDownload: impact.revokesStudioDownload,
      },
    });
    return {
      refundId: row!.id,
      key: input.key,
      paymentIntentId: c.payment_intent!,
      amountCents: amount,
      currency: c.currency,
      stripeReason: REFUND_REASONS[code].stripe,
      ref: c.ref,
      repeat: false,
      status: 'requested',
    };
  });
}

/** Stripe refused the refund request: nothing was refunded. Records why and raises an alert. */
export async function failRefundRequest(db: Database, staffUserId: string, key: string, message: string) {
  return withRevenueAdmin(db, staffUserId, 'revenue_refund', async (tx) => {
    const [r] = await tx
      .update(schema.paymentRefunds)
      .set({ status: 'failed', failureReason: message.slice(0, 300), updatedAt: new Date() })
      .where(and(eq(schema.paymentRefunds.idempotencyKey, key), eq(schema.paymentRefunds.status, 'requested')))
      .returning();
    if (!r) return;
    const saleId = r.paymentId ?? r.studioPurchaseId;
    const ref = saleId ? `TRX-${saleId.replace(/-/g, '').slice(0, 12).toUpperCase()}` : null;
    await logAction(tx, staffUserId, {
      action: 'refund_failed',
      targetRef: ref,
      saleId,
      stripeObject: r.stripePaymentIntentId,
      amountCents: r.amountCents,
      currency: r.currency,
      reason: `Stripe refused the refund: ${message.slice(0, 200)}`,
    });
    await tx
      .insert(schema.revenueAlerts)
      .values({
        kind: 'refund_failed',
        severity: 'warning',
        title: `Refund of ${ref ?? 'a transaction'} failed`,
        detail: message.slice(0, 300),
        saleId,
        targetRef: ref,
        dedupeKey: `refund_failed:${r.id}`,
        createdBy: staffUserId,
      })
      .onConflictDoNothing();
  });
}

// ---------------------------------------------------------------------------------------------
// Credit adjustments

export interface OrgLookup {
  matches: number;
  workspace_id?: string;
  ref?: string;
  balances?: Record<string, number>;
  recent?: { at: string; action: string; amount: number | null; reason: string; details: Record<string, unknown> }[];
}

export async function findRevenueOrg(db: Database, staffUserId: string, ref: string) {
  const r = (ref ?? '').trim().toUpperCase();
  return withRevenueAdmin(db, staffUserId, 'revenue_credit_adjustment', (tx) =>
    one<OrgLookup | null>(tx, sql`select st_admin_revenue_org(${r}) as o`),
  );
}

export const CREDIT_ADJUSTMENTS = {
  admin_grant: { label: 'Administrative grant', entryType: 'admin_adjustment', sign: 1 },
  promotional_grant: { label: 'Promotional grant', entryType: 'promotional', sign: 1 },
  admin_deduction: { label: 'Administrative deduction', entryType: 'admin_adjustment', sign: -1 },
  correction_add: { label: 'Correction (add)', entryType: 'admin_adjustment', sign: 1 },
  correction_remove: { label: 'Correction (remove)', entryType: 'admin_adjustment', sign: -1 },
} as const;
export type CreditAdjustmentKind = keyof typeof CREDIT_ADJUSTMENTS;

/**
 * Adds or removes credits with a new ledger entry (the ledger is never edited). Credits added by
 * staff go in the never-expiring bucket, as the billing system already does for promotional and
 * administrative credits. A deduction can never take a balance below zero. The form's key makes
 * a repeated submit a no-op.
 */
export async function adjustRevenueCredits(
  db: Database,
  staffUserId: string,
  input: { orgRef: string; kind: string; quantity: number; reason: string; key: string },
) {
  const kind = input.kind as CreditAdjustmentKind;
  const spec = CREDIT_ADJUSTMENTS[kind];
  if (!spec) throw new AppError('invalid', 'Choose the type of adjustment.');
  if (!isUuid(input.key)) throw new AppError('invalid', 'Reload the page and try again.');
  const qty = Math.trunc(Number(input.quantity));
  if (!Number.isFinite(qty) || qty < 1 || qty > 1000)
    throw new AppError('invalid', 'Adjust by 1 to 1,000 credits at a time.');
  const reason = cleanReason(input.reason);
  const delta = spec.sign * qty;
  return withRevenueAdmin(db, staffUserId, 'revenue_credit_adjustment', async (tx) => {
    const org = await one<OrgLookup | null>(tx, sql`select st_admin_revenue_org(${input.orgRef.trim().toUpperCase()}) as o`);
    if (!org || org.matches !== 1 || !org.workspace_id)
      throw new AppError('not_found', org && org.matches > 1 ? 'That reference matches more than one organization. Use the full reference.' : 'No organization has that reference.');
    const ws = org.workspace_id;
    const idem = `admin_credit:${input.key}`;
    const [prior] = await tx
      .select({ id: schema.creditLedger.id })
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.idempotencyKey, idem));
    if (prior) return { repeat: true, ref: org.ref!, delta, balanceAfter: null as number | null };
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'credits:' + ws}, 0))`);
    const [{ bal } = { bal: 0 }] = (await tx.execute(sql`
      select coalesce(sum(delta), 0)::int as bal from credit_ledger
      where workspace_id = ${ws}::uuid and bucket = 'purchased'`)) as unknown as { bal: number }[];
    if (delta < 0 && bal + delta < 0)
      throw new AppError('conflict', `That organization holds only ${bal} adjustable credit${bal === 1 ? '' : 's'}; a deduction cannot make the balance negative.`);
    const [entry] = await tx
      .insert(schema.creditLedger)
      .values({
        workspaceId: ws,
        entryType: spec.entryType,
        bucket: 'purchased',
        delta,
        idempotencyKey: idem,
        note: `${spec.label}: ${reason}`,
        createdBy: staffUserId,
      })
      .returning({ seq: schema.creditLedger.seq });
    await logAction(tx, staffUserId, {
      action: 'credits_adjusted',
      targetRef: org.ref!,
      workspaceId: ws,
      reason,
      details: { kind, delta, balanceBefore: bal, balanceAfter: bal + delta, ledger: `LED-${entry!.seq}` },
    });
    return { repeat: false, ref: org.ref!, delta, balanceAfter: bal + delta };
  });
}

// ---------------------------------------------------------------------------------------------
// Subscriptions

export const SUBSCRIPTION_ACTIONS = {
  change_plan: 'Change plan',
  cancel_at_period_end: 'Cancel at end of billing period',
  cancel_now: 'Cancel immediately',
  restore: 'Withdraw scheduled cancellation',
  retry_payment: 'Retry the unpaid invoice',
} as const;
export type SubscriptionAction = keyof typeof SUBSCRIPTION_ACTIONS;

export interface SubscriptionActionPlan {
  subscriptionId: string;
  workspaceId: string;
  ref: string;
  action: SubscriptionAction;
  reason: string;
  current: { planCode: string; status: string | null; cancelAtPeriodEnd: boolean; periodEnd: string | null };
  plan?: { code: string; name: string; amountCents: number; currency: string; upgrade: boolean };
}

const subRef = (sid: string) => `SUB-${sid}`;

/**
 * Checks a subscription action is allowed and returns what the web layer should ask Stripe to do.
 * Nothing changes here: billing_accounts is updated by the webhook once Stripe applies it.
 */
export async function planSubscriptionAction(
  db: Database,
  staffUserId: string,
  input: { sid: string; action: string; planCode?: string; reason: string },
): Promise<SubscriptionActionPlan> {
  if (!/^sub_[A-Za-z0-9_]{3,250}$/.test(input.sid)) throw new AppError('not_found', 'Subscription not found.');
  const action = input.action as SubscriptionAction;
  if (!(action in SUBSCRIPTION_ACTIONS)) throw new AppError('invalid', 'Choose an action.');
  const reason = cleanReason(input.reason);
  return withRevenueAdmin(db, staffUserId, 'revenue_subscription_manage', async (tx) => {
    const [a] = await tx
      .select()
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.stripeSubscriptionId, input.sid));
    if (!a) throw new AppError('not_found', 'Subscription not found.');
    const [{ ref } = { ref: '' }] = (await tx.execute(
      sql`select 'SUB-' || upper(left(md5(${input.sid}), 8)) as ref`,
    )) as unknown as { ref: string }[];
    const status = a.subscriptionStatus ?? null;
    const ended = !status || status === 'canceled' || status === 'incomplete_expired';
    const current = {
      planCode: a.planCode,
      status,
      cancelAtPeriodEnd: !!a.cancelAtPeriodEnd,
      periodEnd: a.currentPeriodEnd?.toISOString() ?? null,
    };
    const base = { subscriptionId: input.sid, workspaceId: a.workspaceId, ref: ref || subRef(input.sid), action, reason, current };
    if (ended) throw new AppError('conflict', 'This subscription has ended; there is nothing to change.');
    if (action === 'cancel_at_period_end' && current.cancelAtPeriodEnd)
      throw new AppError('conflict', 'Cancellation is already scheduled for the end of this period.');
    if (action === 'restore' && !current.cancelAtPeriodEnd)
      throw new AppError('conflict', 'No cancellation is scheduled.');
    if (action === 'retry_payment' && status !== 'past_due' && status !== 'unpaid')
      throw new AppError('conflict', 'The subscription has no unpaid renewal to retry.');
    if (action === 'change_plan') {
      const plans = await tx.select().from(schema.subscriptionPlans);
      const from = plans.find((p) => p.code === a.planCode);
      const to = plans.find((p) => p.code === input.planCode && p.active);
      if (!to || to.isCustom || !to.monthlyPriceCents)
        throw new AppError('invalid', 'Choose a plan with a monthly price.');
      if (to.code === a.planCode) throw new AppError('conflict', 'The subscription is already on that plan.');
      // Stripe can't change a subscription's currency: a local-currency subscription moves to the
      // target plan's approved price in that same currency, or the change is refused.
      let amountCents = to.monthlyPriceCents;
      let currency = to.currency;
      const [cur] = a.planPriceVersionId
        ? await tx
            .select({ currency: schema.priceVersions.currency })
            .from(schema.priceVersions)
            .where(eq(schema.priceVersions.id, a.planPriceVersionId))
        : [];
      if (cur && cur.currency.toUpperCase() !== to.currency.toUpperCase()) {
        const r = a.billingCountry
          ? await resolveCheckoutPrice(tx, { productCode: `plan:${to.code}:month`, countryCode: a.billingCountry })
          : null;
        if (!r || r.currency !== cur.currency || !['country', 'regional'].includes(r.mode))
          throw new AppError(
            'conflict',
            `The ${to.name} plan has no approved ${cur.currency} price yet, and Stripe can't change a subscription's currency.`,
          );
        amountCents = r.unitAmount;
        currency = r.currency;
      }
      return {
        ...base,
        plan: {
          code: to.code,
          name: to.name,
          amountCents,
          currency,
          upgrade: to.monthlyPriceCents > (from?.monthlyPriceCents ?? 0),
        },
      };
    }
    return base;
  });
}

/** Records what Stripe did (or why it refused) for a subscription action. */
export async function recordSubscriptionAction(
  db: Database,
  staffUserId: string,
  p: SubscriptionActionPlan,
  outcome: { ok: true; detail?: Record<string, unknown> } | { ok: false; error: string },
) {
  return withRevenueAdmin(db, staffUserId, 'revenue_subscription_manage', async (tx) => {
    await logAction(tx, staffUserId, {
      action: outcome.ok ? `subscription_${p.action}` : 'subscription_action_failed',
      targetRef: p.ref,
      workspaceId: p.workspaceId,
      stripeObject: p.subscriptionId,
      amountCents: p.plan?.amountCents ?? null,
      currency: p.plan?.currency ?? null,
      reason: p.reason,
      details: {
        action: p.action,
        from: p.current.planCode,
        ...(p.plan ? { to: p.plan.code, upgrade: p.plan.upgrade } : {}),
        ...(outcome.ok ? (outcome.detail ?? {}) : { error: outcome.error.slice(0, 300) }),
      },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Disputes and review flags

export async function updateDispute(
  db: Database,
  staffUserId: string,
  input: { disputeId: string; assign?: 'me' | 'nobody'; evidenceSubmitted?: boolean; note: string },
) {
  if (!/^(dp|du)_[A-Za-z0-9_]{3,250}$/.test(input.disputeId)) throw new AppError('not_found', 'Dispute not found.');
  const note = cleanReason(input.note, 'a note');
  return withRevenueAdmin(db, staffUserId, 'revenue_dispute', async (tx) => {
    const [d] = await tx.select().from(schema.paymentDisputes).where(eq(schema.paymentDisputes.id, input.disputeId));
    if (!d) throw new AppError('not_found', 'Dispute not found.');
    const set: Partial<typeof schema.paymentDisputes.$inferInsert> = { updatedAt: new Date() };
    if (input.assign) set.assignedTo = input.assign === 'me' ? staffUserId : null;
    if (input.evidenceSubmitted != null) set.evidenceSubmitted = input.evidenceSubmitted;
    await tx.update(schema.paymentDisputes).set(set).where(eq(schema.paymentDisputes.id, d.id));
    const saleId = d.paymentId ?? d.studioPurchaseId;
    await logAction(tx, staffUserId, {
      action: 'dispute_updated',
      targetRef: saleId ? `TRX-${saleId.replace(/-/g, '').slice(0, 12).toUpperCase()}` : null,
      saleId,
      stripeObject: d.id,
      amountCents: d.amountCents,
      currency: d.currency,
      reason: note,
      details: { assign: input.assign ?? null, evidenceSubmitted: input.evidenceSubmitted ?? null },
    });
  });
}

/** Flags a transaction for a second look. Shows on the alerts list until resolved. */
export async function flagTransaction(db: Database, staffUserId: string, input: { saleId: string; reason: string }) {
  if (!isUuid(input.saleId)) throw new AppError('not_found', 'Transaction not found.');
  const reason = cleanReason(input.reason);
  // Flagging is a review step, not a money movement: finance viewers may flag too.
  return withRevenueAdmin(
    db,
    staffUserId,
    'revenue_flag',
    async (tx) => {
      const [{ ok } = { ok: false }] = (await tx.execute(sql`
        select st_admin_revenue_sale_exists(${input.saleId}::uuid) as ok`)) as unknown as { ok: boolean }[];
      if (!ok) throw new AppError('not_found', 'Transaction not found.');
      const ref = `TRX-${input.saleId.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
      const [a] = await tx
        .insert(schema.revenueAlerts)
        .values({
          kind: 'flagged',
          severity: 'info',
          title: `${ref} flagged for review`,
          detail: reason,
          saleId: input.saleId,
          targetRef: ref,
          dedupeKey: `flag:${input.saleId}`,
          createdBy: staffUserId,
        })
        .onConflictDoNothing()
        .returning({ id: schema.revenueAlerts.id });
      if (!a) throw new AppError('conflict', 'This transaction is already flagged for review.');
      await logAction(tx, staffUserId, { action: 'transaction_flagged', targetRef: ref, saleId: input.saleId, reason });
      return { ref };
    },
    'revenue.view',
  );
}

// ---------------------------------------------------------------------------------------------
// Alerts and reconciliation

export interface RevenueAlert {
  id: string;
  kind: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string | null;
  sale_id: string | null;
  ref: string | null;
  status: 'open' | 'acknowledged' | 'resolved' | 'dismissed';
  assignee: string | null;
  mine: boolean | null;
  created_by: string | null;
  created_at: string;
  resolved_at: string | null;
  note: string | null;
}
export interface RevenueAlerts {
  counts: { open: number; critical: number };
  alerts: RevenueAlert[];
  last_run: {
    started_at: string;
    finished_at: string | null;
    status: string;
    checked: number;
    exceptions: number;
    details: { chain?: { intact: boolean; broken_at?: number }; stripe_checked?: number; stripe_error?: string | null };
    by: string | null;
  } | null;
  actions: { seq: number; at: string; action: string; ref: string | null; amount: number | null; currency: string | null; reason: string; by: string | null; hash: string }[];
}

export async function listRevenueAlerts(db: Database, staffUserId: string, status: string | undefined) {
  const s = status === 'closed' || status === 'all' ? status : 'open';
  return withRevenueAdmin(
    db,
    staffUserId,
    'revenue_alerts',
    (tx) => one<RevenueAlerts>(tx, sql`select st_admin_revenue_alerts(${s}) as o`),
    'revenue.view',
  );
}

export const ALERT_OPS = ['acknowledge', 'assign_me', 'unassign', 'resolve', 'dismiss', 'reopen'] as const;

/** Acknowledge, assign, resolve, dismiss or reopen an alert. Resolving or dismissing needs a note. */
export async function updateRevenueAlert(
  db: Database,
  staffUserId: string,
  input: { id: string; op: string; note: string },
) {
  if (!isUuid(input.id)) throw new AppError('not_found', 'Alert not found.');
  const op = input.op as (typeof ALERT_OPS)[number];
  if (!ALERT_OPS.includes(op)) throw new AppError('invalid', 'Choose an action.');
  const closing = op === 'resolve' || op === 'dismiss';
  const note = closing ? cleanReason(input.note, 'a note saying what was done') : input.note?.trim().slice(0, 500) || null;
  return withRevenueAdmin(
    db,
    staffUserId,
    'revenue_alerts',
    async (tx) => {
      const [a] = await tx.select().from(schema.revenueAlerts).where(eq(schema.revenueAlerts.id, input.id)).for('update');
      if (!a) throw new AppError('not_found', 'Alert not found.');
      const now = new Date();
      const set: Partial<typeof schema.revenueAlerts.$inferInsert> = { updatedAt: now };
      if (op === 'acknowledge') set.status = 'acknowledged';
      if (op === 'assign_me') Object.assign(set, { assignedTo: staffUserId, status: a.status === 'open' ? 'acknowledged' : a.status });
      if (op === 'unassign') set.assignedTo = null;
      if (closing) {
        // Clearing the key lets the same condition raise a new alert if it happens again.
        Object.assign(set, { status: op === 'resolve' ? 'resolved' : 'dismissed', resolvedAt: now, resolutionNote: note, dedupeKey: null });
      }
      if (op === 'reopen') {
        if (a.status !== 'resolved' && a.status !== 'dismissed') throw new AppError('conflict', 'This alert is already open.');
        Object.assign(set, { status: 'open', resolvedAt: null });
      }
      await tx.update(schema.revenueAlerts).set(set).where(eq(schema.revenueAlerts.id, a.id));
      if (closing || op === 'reopen')
        await logAction(tx, staffUserId, {
          action: `alert_${op}`,
          targetRef: a.targetRef ?? a.title.slice(0, 60),
          saleId: a.saleId,
          reason: note ?? `Alert ${op}`,
          details: { alert: a.id, kind: a.kind },
        });
    },
    'revenue.view',
  );
}

export interface ReconcileStripeSide {
  /** Stripe charges checked against our records. */
  checked: number;
  /** Succeeded Stripe charges that match no purchase. */
  orphans: { id: string; amount: number; currency: string; created: string }[];
  error?: string | null;
}

/** Runs the reconciliation check: as the billing system (daily job) or as a staff member. */
export async function runRevenueReconciliation(
  db: Database,
  staffUserId: string | null,
  stripeSide: ReconcileStripeSide | null,
) {
  const payload = JSON.stringify(stripeSide ?? {});
  const q = sql`select st_revenue_reconcile(${payload}::jsonb) as o`;
  if (!staffUserId)
    return db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.system_actor', 'billing', true)`);
      return one<{ run: string; checked: number; exceptions: number }>(tx, q);
    });
  return withRevenueAdmin(db, staffUserId, 'revenue_reconcile', (tx) => one<{ run: string; checked: number; exceptions: number }>(tx, q), 'revenue.view');
}

/** Payment intents whose charge was never recorded (for the job to fetch from Stripe). */
export async function revenueMissingCharges(db: Database, limit = 50): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.system_actor', 'billing', true)`);
    const rows = (await tx.execute(sql`select st_revenue_missing_charges(${limit}) as pi`)) as unknown as { pi: string }[];
    return rows.map((r) => r.pi);
  });
}

/** Which of these Stripe charges match a purchase of ours (by charge id or payment intent). */
export async function knownStripeCharges(db: Database, charges: { id: string; paymentIntent: string | null }[]) {
  if (!charges.length) return new Set<string>();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.system_actor', 'billing', true)`);
    const ids = charges.map((c) => c.id);
    const pis = charges.map((c) => c.paymentIntent ?? '');
    const rows = (await tx.execute(
      sql`select st_revenue_known_charges(${ids}::text[], ${pis}::text[]) as id`,
    )) as unknown as { id: string }[];
    return new Set(rows.map((r) => r.id));
  });
}

export interface AdminDispute {
  id: string;
  ref: string | null;
  sale_id: string | null;
  amount: number;
  currency: string;
  reason: string | null;
  status: string;
  due_by: string | null;
  evidence_submitted: boolean;
  assigned_to_me: boolean;
  assignee: string | null;
  opened_at: string;
}

export async function getAdminDispute(db: Database, staffUserId: string, disputeId: string) {
  if (!/^(dp|du)_[A-Za-z0-9_]{3,250}$/.test(disputeId)) return null;
  return withRevenueAdmin(db, staffUserId, 'revenue_dispute', async (tx) => {
    const rows = (await tx.execute(sql`
      select d.id, case when coalesce(d.payment_id, d.studio_purchase_id) is null then null
               else 'TRX-' || upper(left(replace(coalesce(d.payment_id, d.studio_purchase_id)::text, '-', ''), 12)) end as ref,
        coalesce(d.payment_id, d.studio_purchase_id) as sale_id, d.amount_cents as amount, upper(d.currency) as currency,
        d.reason, d.status, d.evidence_due_by as due_by, d.evidence_submitted, d.assigned_to = ${staffUserId} as assigned_to_me,
        (select u.name from "user" u where u.id = d.assigned_to) as assignee, d.opened_at
      from payment_disputes d where d.id = ${disputeId}`)) as unknown as AdminDispute[];
    return rows[0] ? numbers(rows[0]) : null;
  });
}
