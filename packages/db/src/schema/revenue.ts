import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  index,
  uniqueIndex,
  check,
  jsonb,
  numeric,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { workspaces } from './tenancy';
import { payments } from './billing';
import { signaturePurchases } from './studio';

/**
 * Founder Admin, Transactions & Revenue. Stripe stays the source of truth: these tables keep the
 * parts of each payment's life that the payments and signature_purchases rows never held (the
 * charge and its processing fee, each refund, each dispute, and subscription changes over time).
 * Only the Stripe webhook and the billing system write them; staff read them through
 * permission-checked functions. No card numbers are stored: brand and last four only.
 */

/** One Stripe charge, linked to the purchase it paid for. */
export const paymentCharges = pgTable(
  'payment_charges',
  {
    /** Stripe charge id (ch_…). */
    id: text('id').primaryKey(),
    stripePaymentIntentId: text('stripe_payment_intent_id'),
    stripeInvoiceId: text('stripe_invoice_id'),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    studioPurchaseId: uuid('studio_purchase_id').references(() => signaturePurchases.id, {
      onDelete: 'restrict',
    }),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'restrict' }),
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'restrict' }),
    status: text('status').notNull(),
    amountCents: integer('amount_cents').notNull(),
    amountRefundedCents: integer('amount_refunded_cents').notNull().default(0),
    currency: text('currency').notNull(),
    paymentMethodType: text('payment_method_type'),
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    failureCode: text('failure_code'),
    /** Stripe's hosted receipt page, shown to finance staff only. */
    receiptUrl: text('receipt_url'),
    balanceTransactionId: text('balance_transaction_id'),
    /** Stripe's processing fee and what was left, in the settlement currency. */
    feeCents: integer('fee_cents'),
    netCents: integer('net_cents'),
    settlementCurrency: text('settlement_currency'),
    /** Sales & Usage Ledger: the settled amount and Stripe's exchange rate (balance transaction). */
    settlementAmountCents: integer('settlement_amount_cents'),
    exchangeRate: numeric('exchange_rate', { precision: 20, scale: 10 }),
    availableOn: timestamp('available_on', { withTimezone: true }),
    livemode: boolean('livemode').notNull().default(false),
    chargedAt: timestamp('charged_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payment_charges_intent_idx').on(t.stripePaymentIntentId),
    index('payment_charges_payment_idx').on(t.paymentId),
    index('payment_charges_studio_idx').on(t.studioPurchaseId),
    index('payment_charges_charged_idx').on(t.chargedAt),
    check('payment_charges_amount_nonneg', sql`${t.amountCents} >= 0`),
  ],
);

/**
 * One refund. Rows come from Stripe (webhook or reconciliation); a refund staff start is recorded
 * as `requested` first and completes only when Stripe confirms it.
 */
export const paymentRefunds = pgTable(
  'payment_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    stripeRefundId: text('stripe_refund_id'),
    chargeId: text('charge_id'),
    stripePaymentIntentId: text('stripe_payment_intent_id'),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    studioPurchaseId: uuid('studio_purchase_id').references(() => signaturePurchases.id, {
      onDelete: 'restrict',
    }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    /** requested, pending, succeeded, failed, canceled, requires_action. */
    status: text('status').notNull(),
    /** Stripe's reason code (duplicate, fraudulent, requested_by_customer) when given. */
    reasonCode: text('reason_code'),
    /** The staff member's written reason, for refunds started in the admin. */
    reason: text('reason'),
    /** stripe (dashboard or customer flow), admin, or automatic (duplicate Studio payment). */
    origin: text('origin').notNull().default('stripe'),
    requestedBy: text('requested_by').references(() => user.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key'),
    failureReason: text('failure_reason'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payment_refunds_stripe_uq').on(t.stripeRefundId),
    uniqueIndex('payment_refunds_idem_uq').on(t.idempotencyKey),
    index('payment_refunds_payment_idx').on(t.paymentId),
    index('payment_refunds_studio_idx').on(t.studioPurchaseId),
    index('payment_refunds_requested_idx').on(t.requestedAt),
    check('payment_refunds_amount_pos', sql`${t.amountCents} > 0`),
  ],
);

/** One payment dispute (chargeback or inquiry), as Stripe reports it over its life. */
export const paymentDisputes = pgTable(
  'payment_disputes',
  {
    /** Stripe dispute id (dp_… or du_…). */
    id: text('id').primaryKey(),
    chargeId: text('charge_id'),
    stripePaymentIntentId: text('stripe_payment_intent_id'),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    studioPurchaseId: uuid('studio_purchase_id').references(() => signaturePurchases.id, {
      onDelete: 'restrict',
    }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    reason: text('reason'),
    status: text('status').notNull(),
    evidenceDueBy: timestamp('evidence_due_by', { withTimezone: true }),
    evidenceSubmitted: boolean('evidence_submitted').notNull().default(false),
    isChargeRefundable: boolean('is_charge_refundable'),
    assignedTo: text('assigned_to').references(() => user.id, { onDelete: 'restrict' }),
    livemode: boolean('livemode').notNull().default(false),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payment_disputes_payment_idx').on(t.paymentId),
    index('payment_disputes_studio_idx').on(t.studioPurchaseId),
    index('payment_disputes_opened_idx').on(t.openedAt),
    index('payment_disputes_intent_idx').on(t.stripePaymentIntentId),
  ],
);

/**
 * Subscription history, one row per change to a workspace's subscription (start, plan change,
 * status change, cancellation scheduled or withdrawn, end). Written by a database trigger on
 * billing_accounts, so every path that changes a subscription is recorded. Append-only.
 */
export const subscriptionHistory = pgTable(
  'subscription_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    stripeSubscriptionId: text('stripe_subscription_id'),
    event: text('event').notNull(),
    fromPlan: text('from_plan'),
    toPlan: text('to_plan'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end'),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    /** True for the one-off rows that describe subscriptions which existed before this log. */
    backfilled: boolean('backfilled').notNull().default(false),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('subscription_history_workspace_idx').on(t.workspaceId, t.occurredAt),
    index('subscription_history_occurred_idx').on(t.occurredAt),
    check(
      'subscription_history_event',
      sql`${t.event} in ('started','plan_changed','status_changed','cancel_scheduled','cancel_withdrawn','ended')`,
    ),
  ],
);

/**
 * Every staff money action (refund requested, plan changed, credits adjusted, dispute assigned,
 * transaction flagged), hash-chained: each row's hash covers the previous row's hash, so editing
 * or removing any past row breaks the chain and the reconciliation check reports it. Append-only.
 */
export const revenueAdminActions = pgTable(
  'revenue_admin_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Assigned inside the insert trigger, after the chain lock, so order matches the chain. */
    seq: integer('seq').notNull().default(0),
    action: text('action').notNull(),
    targetRef: text('target_ref'),
    saleId: uuid('sale_id'),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'restrict' }),
    stripeObject: text('stripe_object'),
    amountCents: integer('amount_cents'),
    currency: text('currency'),
    reason: text('reason').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    prevHash: text('prev_hash').notNull().default(''),
    hash: text('hash').notNull().default(''),
  },
  (t) => [
    uniqueIndex('revenue_admin_actions_seq_uq').on(t.seq),
    index('revenue_admin_actions_sale_idx').on(t.saleId),
    check('revenue_admin_actions_reason', sql`length(btrim(${t.reason})) > 0`),
  ],
);

/** Finance alerts and review flags: open until a staff member resolves or dismisses them. */
export const revenueAlerts = pgTable(
  'revenue_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    severity: text('severity').notNull().default('warning'),
    title: text('title').notNull(),
    detail: text('detail'),
    saleId: uuid('sale_id'),
    targetRef: text('target_ref'),
    status: text('status').notNull().default('open'),
    assignedTo: text('assigned_to').references(() => user.id, { onDelete: 'restrict' }),
    /** One open alert per condition: a re-run of the same check does not duplicate it. */
    dedupeKey: text('dedupe_key'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
  },
  (t) => [
    uniqueIndex('revenue_alerts_dedupe_uq').on(t.dedupeKey),
    index('revenue_alerts_status_idx').on(t.status, t.createdAt),
    check(
      'revenue_alerts_kind',
      sql`${t.kind} in ('flagged','reconciliation','refund_failed','dispute_due','payment_failures','webhook_backlog','chain_broken')`,
    ),
    check('revenue_alerts_severity', sql`${t.severity} in ('info','warning','critical')`),
    check(
      'revenue_alerts_status',
      sql`${t.status} in ('open','acknowledged','resolved','dismissed')`,
    ),
  ],
);

/** Each reconciliation run: when, what it compared, and how many exceptions it raised. */
export const revenueReconciliationRuns = pgTable('revenue_reconciliation_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  status: text('status').notNull().default('running'),
  checked: integer('checked').notNull().default(0),
  exceptions: integer('exceptions').notNull().default(0),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  triggeredBy: text('triggered_by').references(() => user.id, { onDelete: 'restrict' }),
});
