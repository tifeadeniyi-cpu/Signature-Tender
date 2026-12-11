import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  bigserial,
  jsonb,
  numeric,
  index,
  uniqueIndex,
  pgEnum,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';

/**
 * Global pricing (pricing rebaseline, phase 2). Every price the platform charges is a row in
 * `price_versions`; rows are never edited once they leave draft, so payments, subscriptions and
 * reports can point at the exact terms that applied. The legacy `prices` and `subscription_plans`
 * tables still drive checkout and are kept in step with the active global USD versions.
 */

export const priceVersionStatus = pgEnum('price_version_status', [
  'draft',
  'pending_approval',
  'scheduled',
  'active',
  'superseded',
  'archived',
]);

/**
 * Market readiness. Only `checkout_enabled` (and `restricted`, with its stated limits) may sell.
 * A price in the price book never moves a market past `pending_verification` by itself.
 */
export const marketStatus = pgEnum('market_status', [
  'draft',
  'pending_verification',
  'pricing_approved',
  'checkout_enabled',
  'restricted',
  'disabled',
]);

/**
 * Pricing regions (affordability bands). `adjustment_bps` is the share of the U.S. reference price,
 * in basis points: 10000 = 100%, 8500 = 85%. A band only suggests draft prices; nothing is
 * published from a band without approval.
 */
export const pricingRegions = pgTable(
  'pricing_regions',
  {
    code: text('code').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    adjustmentBps: integer('adjustment_bps').notNull().default(10000),
    /** Lowest acceptable contribution margin for prices in this band, basis points. */
    marginFloorBps: integer('margin_floor_bps').notNull().default(5000),
    /** Rounding rule name (see packages/core/src/pricing-engine.ts), e.g. `charm_99`. */
    rounding: text('rounding').notNull().default('charm_99'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }),
    active: boolean('active').notNull().default(true),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('pricing_regions_adjustment', sql`${t.adjustmentBps} between 1000 and 20000`),
    check('pricing_regions_floor', sql`${t.marginFloorBps} between 0 and 10000`),
  ],
);

/**
 * One row per country (ISO 3166-1 alpha-2). Status is set by people after checking payment,
 * currency, tax and legal readiness; a currency appearing in a list never enables a country.
 */
export const pricingMarkets = pgTable(
  'pricing_markets',
  {
    countryCode: text('country_code').primaryKey(),
    name: text('name').notNull(),
    /** ISO 4217, upper case. The currency we present in when a local price is approved. */
    currency: text('currency').notNull(),
    /** Currency charged when no local price is approved (USD unless set). */
    fallbackCurrency: text('fallback_currency').notNull().default('USD'),
    regionCode: text('region_code').references(() => pricingRegions.code, {
      onDelete: 'set null',
    }),
    status: marketStatus('status').notNull().default('draft'),
    /** Free-text readiness states, kept as short codes: unknown | yes | no | limited. */
    paymentEligibility: text('payment_eligibility').notNull().default('unknown'),
    currencySupport: text('currency_support').notNull().default('unknown'),
    adaptivePricing: text('adaptive_pricing').notNull().default('unknown'),
    taxReadiness: text('tax_readiness').notNull().default('not_assessed'),
    legalReadiness: text('legal_readiness').notNull().default('not_assessed'),
    riskLevel: text('risk_level').notNull().default('unknown'),
    /** Payment methods confirmed for this market, e.g. ["card","apple_pay"]. */
    paymentMethods: jsonb('payment_methods')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Disclosed minimum purchase in this market, minor units of `currency`; null = none. */
    minimumPurchase: integer('minimum_purchase'),
    /** Rounding step for proposed prices, in major units (0.01, 1, 10 ...), from the price book. */
    roundingIncrement: numeric('rounding_increment', { precision: 12, scale: 4 }),
    /** The price book's own readiness notes, kept verbatim for review. */
    priceBookReadiness: text('price_book_readiness').notNull().default(''),
    priceBookTaxNote: text('price_book_tax_note').notNull().default(''),
    notes: text('notes').notNull().default(''),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('pricing_markets_country', sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    check('pricing_markets_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    index('pricing_markets_region_idx').on(t.regionCode),
  ],
);

/**
 * A price for one product, in one currency, for everyone (`global`), one country or one region.
 * `unit_amount` is in the currency's Stripe minor unit (cents for USD, yen for JPY).
 *
 * Product codes: `single_request`, `bundle_5` ... `bundle_100`, `plan:<code>:month`,
 * `plan:<code>:year`, `studio_design`, `self_sign`.
 */
export const priceVersions = pgTable(
  'price_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productCode: text('product_code').notNull(),
    scope: text('scope').notNull().default('global'),
    countryCode: text('country_code').references(() => pricingMarkets.countryCode, {
      onDelete: 'restrict',
    }),
    regionCode: text('region_code').references(() => pricingRegions.code, {
      onDelete: 'restrict',
    }),
    currency: text('currency').notNull(),
    unitAmount: integer('unit_amount').notNull(),
    /** Credits granted by a one-time pack (1 for a single request). */
    credits: integer('credits'),
    /** Plans: requests included each month, and the price of each extra request. */
    includedRequests: integer('included_requests'),
    overageAmount: integer('overage_amount'),
    billingInterval: text('billing_interval'),
    status: priceVersionStatus('status').notNull().default('draft'),
    effectiveStart: timestamp('effective_start', { withTimezone: true }),
    effectiveEnd: timestamp('effective_end', { withTimezone: true }),
    reason: text('reason').notNull().default(''),
    supersedesId: uuid('supersedes_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    submittedBy: text('submitted_by').references(() => user.id, { onDelete: 'restrict' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedBy: text('approved_by').references(() => user.id, { onDelete: 'restrict' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('price_versions_scope', sql`${t.scope} in ('global','country','region')`),
    check(
      'price_versions_scope_target',
      sql`(${t.scope} = 'global' and ${t.countryCode} is null and ${t.regionCode} is null)
        or (${t.scope} = 'country' and ${t.countryCode} is not null and ${t.regionCode} is null)
        or (${t.scope} = 'region' and ${t.regionCode} is not null and ${t.countryCode} is null)`,
    ),
    check('price_versions_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('price_versions_amount_nonneg', sql`${t.unitAmount} >= 0`),
    check(
      'price_versions_interval',
      sql`${t.billingInterval} is null or ${t.billingInterval} in ('month','year')`,
    ),
    check(
      'price_versions_window',
      sql`${t.effectiveEnd} is null or ${t.effectiveStart} is null or ${t.effectiveEnd} > ${t.effectiveStart}`,
    ),
    // At most one active price per product, place and currency.
    uniqueIndex('price_versions_one_active_uq')
      .on(
        t.productCode,
        t.scope,
        sql`coalesce(${t.countryCode}, '')`,
        sql`coalesce(${t.regionCode}, '')`,
        t.currency,
      )
      .where(sql`${t.status} = 'active'`),
    index('price_versions_product_idx').on(t.productCode, t.status),
  ],
);

/**
 * Exchange rates people have approved for pricing analysis and minimum-charge checks. Never used
 * to set a customer's price on its own: a local price is always an approved price version.
 */
export const fxRates = pgTable(
  'fx_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    currency: text('currency').notNull(),
    /** Units of `currency` per 1 USD. */
    perUsd: numeric('per_usd', { precision: 20, scale: 8 }).notNull(),
    source: text('source').notNull(),
    asOf: timestamp('as_of', { withTimezone: true }).notNull(),
    recordedBy: text('recorded_by').references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('fx_rates_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('fx_rates_positive', sql`${t.perUsd} > 0`),
    index('fx_rates_currency_idx').on(t.currency, t.asOf),
  ],
);

/** One row per price-book import: who ran it, which file (by hash), and what it changed. */
export const pricingImports = pgTable(
  'pricing_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    filename: text('filename').notNull(),
    sha256: text('sha256').notNull(),
    importedBy: text('imported_by').references(() => user.id, { onDelete: 'restrict' }),
    summary: jsonb('summary')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('pricing_imports_created_idx').on(t.createdAt)],
);

/** Append-only history of every pricing configuration change (no updates or deletes). */
export const pricingAuditEvents = pgTable(
  'pricing_audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    priceVersionId: uuid('price_version_id'),
    productCode: text('product_code'),
    countryCode: text('country_code'),
    regionCode: text('region_code'),
    currency: text('currency'),
    previousAmount: integer('previous_amount'),
    newAmount: integer('new_amount'),
    effectiveAt: timestamp('effective_at', { withTimezone: true }),
    approval: text('approval'),
    outcome: text('outcome').notNull().default('success'),
    reason: text('reason').notNull().default(''),
    details: jsonb('details')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('pricing_audit_seq_idx').on(t.seq),
    index('pricing_audit_version_idx').on(t.priceVersionId),
  ],
);
