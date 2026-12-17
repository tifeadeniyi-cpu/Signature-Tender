import { pgTable, uuid, text, timestamp, integer, boolean, bigint, jsonb, index, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';

/**
 * Founder Admin, Sales & Usage Ledger (migration 0044). The ledger itself is a read model over
 * the existing payment, refund, dispute, credit and signing records; these tables hold only what
 * was never recorded before. Staff reach them through permission-checked SQL functions.
 */

/** Stripe payouts from verified webhook events. Bank details are never stored. */
export const stripePayouts = pgTable(
  'stripe_payouts',
  {
    id: text('id').primaryKey(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: text('status').notNull(),
    method: text('method'),
    automatic: boolean('automatic').notNull().default(true),
    arrivalDate: timestamp('arrival_date', { withTimezone: true }),
    failureCode: text('failure_code'),
    balanceTransactionId: text('balance_transaction_id'),
    livemode: boolean('livemode').notNull().default(false),
    stripeCreatedAt: timestamp('stripe_created_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stripe_payouts_arrival_idx').on(t.arrivalDate)],
);

/**
 * Processing cost per operation or page of a service, in US micro-dollars. Append-only: a new
 * row with a later effective date replaces an estimate; history is never edited.
 */
export const serviceCostEstimates = pgTable(
  'service_cost_estimates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    service: text('service').notNull(),
    unit: text('unit').notNull(),
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('USD'),
    basis: text('basis').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    note: text('note').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('service_cost_estimates_service_idx').on(t.service, t.effectiveFrom),
    check('service_cost_estimates_unit', sql`${t.unit} in ('operation','page')`),
    check('service_cost_estimates_basis', sql`${t.basis} in ('estimate','vendor_invoice')`),
    check('service_cost_estimates_cost', sql`${t.costMicros} >= 0`),
    check('service_cost_estimates_currency', sql`${t.currency} = 'USD'`),
  ],
);

/** Each staff member's own saved ledger filters. */
export const ledgerSavedViews = pgTable(
  'ledger_saved_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    params: jsonb('params').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('ledger_saved_views_name', sql`char_length(btrim(${t.name})) between 1 and 60`)],
);
