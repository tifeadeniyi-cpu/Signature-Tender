import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  bigserial,
  index,
  uniqueIndex,
  pgEnum,
  check,
  jsonb,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { workspaces } from './tenancy';
import { signingRequests } from './signing';
import { priceVersions } from './pricing';

/**
 * Billing for one workspace. Stripe holds card details; this row only links the workspace to its
 * Stripe customer and mirrors the subscription state that Stripe reports through webhooks.
 */
export const billingAccounts = pgTable(
  'billing_accounts',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    stripeCustomerId: text('stripe_customer_id'),
    /** `payg` unless an active subscription says otherwise. */
    planCode: text('plan_code').notNull().default('payg'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    subscriptionStatus: text('subscription_status'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    /** The card saved for the company (Stripe Checkout setup mode); display details only. */
    cardPaymentMethodId: text('card_payment_method_id'),
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    cardSavedAt: timestamp('card_saved_at', { withTimezone: true }),
    /**
     * The plan terms this subscription started on (allowance, overage price). Renewals read these,
     * not the live plan row, so a later price change never alters an existing subscriber's terms
     * until an authorized migration moves them.
     */
    /** The billing country the customer chose (ISO2). Prices are shown for it; checkout confirms it. */
    billingCountry: text('billing_country'),
    planPriceVersionId: uuid('plan_price_version_id').references(() => priceVersions.id, {
      onDelete: 'restrict',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('billing_accounts_customer_uq').on(t.stripeCustomerId),
    uniqueIndex('billing_accounts_subscription_uq').on(t.stripeSubscriptionId),
  ],
);

export const paymentKind = pgEnum('payment_kind', [
  'credits',
  'request',
  'subscription',
  'document_credits',
  'tool_operation',
]);
export const paymentStatus = pgEnum('payment_status', [
  'pending',
  'processing',
  'paid',
  'failed',
  'expired',
  'refunded',
  'partially_refunded',
  'disputed',
]);

/**
 * One payment attempt. The amount and credits are fixed here, from the database price, before the
 * customer reaches Stripe; a webhook must match them before anything is granted.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    kind: paymentKind('kind').notNull(),
    status: paymentStatus('status').notNull().default('pending'),
    description: text('description').notNull(),
    priceCode: text('price_code'),
    planCode: text('plan_code'),
    credits: integer('credits').notNull().default(0),
    amountCents: integer('amount_cents').notNull(),
    amountRefundedCents: integer('amount_refunded_cents').notNull().default(0),
    currency: text('currency').notNull(),
    /** For `request` payments: the request to send once payment is confirmed, and as whom. */
    requestId: uuid('request_id').references(() => signingRequests.id, { onDelete: 'restrict' }),
    dispatchAs: text('dispatch_as').references(() => user.id, { onDelete: 'restrict' }),
    stripeCheckoutSessionId: text('stripe_checkout_session_id'),
    stripePaymentIntentId: text('stripe_payment_intent_id'),
    stripeInvoiceId: text('stripe_invoice_id'),
    failureReason: text('failure_reason'),
    /** The price version this payment was charged at, and the billing country the buyer confirmed. */
    priceVersionId: uuid('price_version_id').references(() => priceVersions.id, {
      onDelete: 'restrict',
    }),
    billingCountry: text('billing_country'),
    /** `document_credits` payments: Document Credits bought, the rate they were sold at, and where to return. */
    documentCredits: integer('document_credits').notNull().default(0),
    creditRateVersionId: uuid('credit_rate_version_id'),
    returnPath: text('return_path'),
    /** `tool_operation` (Pay Once): the Document Tools session and tool it pays one run for. */
    toolSessionId: uuid('tool_session_id'),
    toolSlug: text('tool_slug'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payments_session_uq').on(t.stripeCheckoutSessionId),
    uniqueIndex('payments_invoice_uq').on(t.stripeInvoiceId),
    index('payments_workspace_idx').on(t.workspaceId, t.createdAt),
    index('payments_intent_idx').on(t.stripePaymentIntentId),
    check('payments_amount_nonneg', sql`${t.amountCents} >= 0`),
    check('payments_credits_nonneg', sql`${t.credits} >= 0`),
    check(
      'payments_request_has_sender',
      sql`${t.kind} <> 'request' or (${t.requestId} is not null and ${t.dispatchAs} is not null)`,
    ),
  ],
);

export const creditEntryType = pgEnum('credit_entry_type', [
  'purchase',
  'subscription_allowance',
  'promotional',
  'admin_adjustment',
  'reserve',
  'restore',
  'expire',
  'reversal',
  'referral_welcome',
  'referral_reward',
  'referral_reversal',
  'referral_adjustment',
]);
/**
 * Purchased credits never expire; a subscription allowance lasts one billing period. Referral
 * credits (Give 1, Get 2) never expire, have no cash value and pay only for web sends.
 */
export const creditBucket = pgEnum('credit_bucket', ['purchased', 'allowance', 'referral']);

/**
 * Append-only credit ledger. The balance is always the sum of `delta`; nothing is ever edited. The
 * unique idempotency key makes a repeated webhook or double click a no-op instead of a double grant.
 */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    entryType: creditEntryType('entry_type').notNull(),
    bucket: creditBucket('bucket').notNull(),
    delta: integer('delta').notNull(),
    requestId: uuid('request_id').references(() => signingRequests.id, { onDelete: 'restrict' }),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key').notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    note: text('note'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('credit_ledger_idem_uq').on(t.idempotencyKey),
    index('credit_ledger_workspace_idx').on(t.workspaceId, t.seq),
    check('credit_ledger_delta_nonzero', sql`${t.delta} <> 0`),
  ],
);

export const holdStatus = pgEnum('credit_hold_status', ['reserved', 'consumed', 'restored']);

/** The credit set aside for one signing request: reserved, then consumed or restored. */
export const creditHolds = pgTable(
  'credit_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    requestId: uuid('request_id')
      .notNull()
      .references(() => signingRequests.id, { onDelete: 'restrict' }),
    bucket: creditBucket('bucket').notNull(),
    status: holdStatus('status').notNull().default('reserved'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('credit_holds_request_uq').on(t.requestId),
    index('credit_holds_workspace_idx').on(t.workspaceId),
  ],
);

/** Invoices and receipts as Stripe reports them; the PDF and hosted page stay on Stripe. */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    stripeInvoiceId: text('stripe_invoice_id').notNull(),
    number: text('number'),
    status: text('status').notNull(),
    description: text('description'),
    amountDueCents: integer('amount_due_cents').notNull(),
    amountPaidCents: integer('amount_paid_cents').notNull(),
    currency: text('currency').notNull(),
    hostedUrl: text('hosted_url'),
    pdfUrl: text('pdf_url'),
    billingReason: text('billing_reason'),
    periodStart: timestamp('period_start', { withTimezone: true }),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('invoices_stripe_uq').on(t.stripeInvoiceId),
    index('invoices_workspace_idx').on(t.workspaceId, t.issuedAt),
  ],
);

/** Every Stripe event received, so a retried delivery is recognised and processed once. */
export const stripeEvents = pgTable('stripe_events', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  livemode: boolean('livemode').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  attempts: integer('attempts').notNull().default(0),
  error: text('error'),
});

/** Pools of universal Document Credits ($0.01 reference value each). Migration 0044. */
export const documentCreditPool = pgEnum('document_credit_pool', [
  'purchased',
  'subscription',
  'promotional',
  'legacy',
]);

/**
 * Universal Document Credits ledger. Separate from `credit_ledger`, whose signing credits each pay
 * for one whole request. Only the billing system writes here.
 */
export const documentCreditLedger = pgTable(
  'document_credit_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    pool: documentCreditPool('pool').notNull(),
    delta: integer('delta').notNull(),
    entryType: text('entry_type').notNull(),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    note: text('note'),
    /** Who spent or bought (attribution only; credits belong to the workspace). Migration 0048. */
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    service: text('service'),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    holdId: uuid('hold_id'),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    /** Service price version a redemption was charged at. Migration 0052. */
    priceVersionId: uuid('price_version_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('document_credit_ledger_idem_uq').on(t.idempotencyKey)],
);

/** The published sale rate of a Document Credit, per currency. Migration 0048. */
export const creditRateVersions = pgTable('credit_rate_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  currency: text('currency').notNull(),
  /** Price of 100 credits in the currency's minor units (USD: 100 = $1.00). */
  per100Minor: integer('per_100_minor').notNull(),
  minCredits: integer('min_credits').notNull().default(5),
  maxCredits: integer('max_credits').notNull().default(10000),
  /** Purchases above this many credits need Founder Admin approval. Migration 0052. */
  reviewAboveCredits: integer('review_above_credits'),
  /** When a published version takes effect (scheduled when in the future). Migration 0052. */
  effectiveAt: timestamp('effective_at', { withTimezone: true }),
  packages: integer('packages').array().notNull(),
  allowCustom: boolean('allow_custom').notNull().default(true),
  status: text('status').notNull().default('draft'),
  note: text('note').notNull().default(''),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedBy: text('published_by').references(() => user.id, { onDelete: 'set null' }),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
});

/** Document Credits set aside for one operation: reserved, then consumed or released. */
export const documentCreditHolds = pgTable(
  'document_credit_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    service: text('service').notNull(),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    amount: integer('amount').notNull(),
    /** Credits taken from each pool, e.g. { subscription: 5, purchased: 15 }. */
    plan: jsonb('plan').$type<Record<string, number>>().notNull(),
    status: text('status').notNull().default('reserved'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    /** Service price version and usage units the amount was quoted from. Migration 0052. */
    priceVersionId: uuid('price_version_id'),
    units: jsonb('units').$type<Record<string, number>>(),
  },
  (t) => [uniqueIndex('document_credit_holds_idem_uq').on(t.idempotencyKey)],
);

/** Service prices in credits, versioned (draft -> published, optionally scheduled). Migration 0052. */
export const servicePriceVersions = pgTable('service_price_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: text('status').notNull().default('draft'),
  prices: jsonb('prices').$type<unknown[]>().notNull(),
  /** Minimum charge per billable operation, per currency in minor units (USD 100 = $1.00). */
  minChargeMinor: jsonb('min_charge_minor').$type<Record<string, number>>().notNull(),
  note: text('note').notNull().default(''),
  effectiveAt: timestamp('effective_at', { withTimezone: true }),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedBy: text('published_by').references(() => user.id, { onDelete: 'set null' }),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
});

/** A member's spending limit against the organization balance. Never a balance of its own. */
export const creditAllocations = pgTable(
  'credit_allocations',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    allocType: text('alloc_type').notNull(),
    limitCredits: integer('limit_credits'),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'credit_allocations_pk', columns: [t.workspaceId, t.userId] })],
);

export const creditAllocationEvents = pgTable('credit_allocation_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  before: jsonb('before'),
  after: jsonb('after'),
  actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Billing contact, address, tax id and organization spending policy for one workspace. */
export const billingProfiles = pgTable('billing_profiles', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  accountType: text('account_type'),
  billingName: text('billing_name'),
  billingEmail: text('billing_email'),
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  city: text('city'),
  region: text('region'),
  postalCode: text('postal_code'),
  taxId: text('tax_id'),
  receiptRecipients: text('receipt_recipients')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  notifySubscription: boolean('notify_subscription').notNull().default(true),
  notifyReceipts: boolean('notify_receipts').notNull().default(true),
  allocationMode: text('allocation_mode').notNull().default('caps'),
  memberDefault: text('member_default').notNull().default('shared'),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const signingRewardStatus = pgEnum('signing_reward_status', [
  'pending',
  'eligible',
  'issued',
  'rejected',
  'reversed',
]);

/** Sign-in signing rewards: one row per request, recipient and beneficiary role. */
export const signingRewardEvents = pgTable(
  'signing_reward_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => signingRequests.id, { onDelete: 'restrict' }),
    recipientId: uuid('recipient_id').notNull(),
    beneficiaryRole: text('beneficiary_role').notNull(),
    beneficiaryUserId: text('beneficiary_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    beneficiaryWorkspaceId: uuid('beneficiary_workspace_id').references(() => workspaces.id, {
      onDelete: 'restrict',
    }),
    credits: integer('credits').notNull(),
    status: signingRewardStatus('status').notNull(),
    reason: text('reason'),
    policyVersion: text('policy_version').notNull(),
    ledgerEntryId: uuid('ledger_entry_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('signing_reward_events_idem_uq').on(t.idempotencyKey)],
);
