import { STRIPE_MINIMUM_CHARGE, fromMinorUnits, formatMinor } from './currency';

/**
 * The global price engine (pure; no database, no Stripe). Given a product, a country and the
 * pricing data, it settles the one price a customer sees and pays:
 *
 *   1. an approved, active country price in the market's currency;
 *   2. an approved, active regional price;
 *   3. Stripe Adaptive Pricing on the U.S. price, where enabled for that market;
 *   4. the global U.S. price in USD, disclosed as USD;
 *   5. unavailable, when the market is disabled.
 *
 * Drafts are never inputs here: callers pass only active versions.
 */

export type MarketStatus =
  | 'draft'
  | 'pending_verification'
  | 'pricing_approved'
  | 'checkout_enabled'
  | 'restricted'
  | 'disabled';

export interface EngineMarket {
  countryCode: string;
  name: string;
  currency: string;
  regionCode: string | null;
  status: MarketStatus;
  adaptivePricing: string;
  minimumPurchase: number | null;
}

export interface EngineVersion {
  id: string;
  productCode: string;
  scope: 'global' | 'country' | 'region' | string;
  countryCode: string | null;
  regionCode: string | null;
  currency: string;
  unitAmount: number;
  credits: number | null;
  includedRequests: number | null;
  overageAmount: number | null;
  billingInterval: string | null;
}

export interface MarginPolicy {
  targetMarginBps: number;
  minimumMarginBps: number;
  maxProcessingCostBps: number;
  estimatedRequestCostCents: { low: number; high: number; measured: boolean };
  card: { percentBps: number; fixedCents: number };
}

export const DEFAULT_MARGIN_POLICY: MarginPolicy = {
  targetMarginBps: 7000,
  minimumMarginBps: 5000,
  maxProcessingCostBps: 2500,
  estimatedRequestCostCents: { low: 15, high: 25, measured: false },
  card: { percentBps: 290, fixedCents: 30 },
};

export type PricingMode = 'country' | 'regional' | 'adaptive' | 'fallback' | 'unavailable';

export interface ResolvedPrice {
  productCode: string;
  mode: PricingMode;
  /** The country the price is for, and the currency the customer is charged in. */
  countryCode: string;
  currency: string;
  unitAmount: number;
  overageAmount: number | null;
  includedRequests: number | null;
  credits: number | null;
  priceVersionId: string | null;
  display: string;
  displayOverage: string | null;
  /** Plain-language note shown next to the price, e.g. "Charged in US dollars". */
  disclosure: string | null;
  purchasable: boolean;
  reason: string | null;
  warnings: string[];
}

export interface EngineInput {
  productCode: string;
  countryCode: string;
  market: EngineMarket | null;
  /** Active versions for this product (any scope). */
  versions: EngineVersion[];
  /** Units of a currency per USD, from an approved rate, for minimum and margin checks only. */
  fxPerUsd?: Record<string, number>;
  /** Whether Stripe Adaptive Pricing is switched on for the account (verified by staff). */
  adaptivePricingEnabled?: boolean;
}

const SELLING: MarketStatus[] = ['checkout_enabled', 'restricted'];

function usdValue(minor: number, currency: string, fx?: Record<string, number>): number | null {
  if (currency === 'USD') return minor / 100;
  const rate = fx?.[currency];
  return rate ? fromMinorUnits(minor, currency) / rate : null;
}

export function resolvePrice(input: EngineInput): ResolvedPrice {
  const { productCode, countryCode, market, versions } = input;
  const global = versions.find((v) => v.scope === 'global' && v.currency === 'USD');
  const base = (
    v: EngineVersion | undefined,
    mode: PricingMode,
    disclosure: string | null,
  ): ResolvedPrice => ({
    productCode,
    mode,
    countryCode,
    currency: v?.currency ?? 'USD',
    unitAmount: v?.unitAmount ?? 0,
    overageAmount: v?.overageAmount ?? null,
    includedRequests: v?.includedRequests ?? null,
    credits: v?.credits ?? null,
    priceVersionId: v?.id ?? null,
    display: v ? formatMinor(v.unitAmount, v.currency) : '',
    displayOverage: v?.overageAmount != null ? formatMinor(v.overageAmount, v.currency) : null,
    disclosure,
    purchasable: Boolean(v),
    reason: v ? null : 'This product has no published price.',
    warnings: [],
  });

  if (market?.status === 'disabled') {
    const r = base(global, 'unavailable', null);
    return {
      ...r,
      purchasable: false,
      reason: `Purchases are not available in ${market.name} at the moment.`,
    };
  }

  let out: ResolvedPrice;
  const selling = market && SELLING.includes(market.status);
  const country =
    selling &&
    versions.find(
      (v) =>
        v.scope === 'country' && v.countryCode === countryCode && v.currency === market.currency,
    );
  const regional =
    selling &&
    market.regionCode &&
    versions.find(
      (v) =>
        v.scope === 'region' &&
        v.regionCode === market.regionCode &&
        v.currency === market.currency,
    );
  if (country) out = base(country, 'country', null);
  else if (regional) out = base(regional, 'regional', null);
  else if (
    selling &&
    global &&
    market.currency !== 'USD' &&
    input.adaptivePricingEnabled &&
    market.adaptivePricing === 'yes'
  )
    out = base(
      global,
      'adaptive',
      `Shown in US dollars. Checkout offers ${market.currency} at Stripe's exchange rate before you pay.`,
    );
  else
    out = base(
      global,
      'fallback',
      market && market.currency !== 'USD' ? 'Prices are in US dollars (USD).' : null,
    );

  // Stripe's minimum for a U.S. account is $0.50 after conversion.
  const usd = usdValue(out.unitAmount, out.currency, input.fxPerUsd);
  if (out.purchasable && usd !== null && usd < STRIPE_MINIMUM_CHARGE.USD!) {
    out.purchasable = false;
    out.reason = 'This price is below the payment provider’s minimum charge.';
  }
  if (out.purchasable && market?.minimumPurchase && out.currency === market.currency) {
    if (out.unitAmount < market.minimumPurchase)
      out.warnings.push('Below the disclosed minimum purchase for this market.');
  }
  if (usd === null && out.currency !== 'USD')
    out.warnings.push('No approved exchange rate: minimum-charge check skipped.');
  return out;
}

export interface MarginEstimate {
  grossUsd: number;
  paymentFeeUsd: number;
  fulfilmentUsd: { low: number; high: number };
  contributionUsd: { low: number; high: number };
  marginBps: { low: number; high: number };
  feeShareBps: number;
  requests: number;
  costMeasured: boolean;
  warnings: string[];
}

/**
 * Scenario margin for one purchase. The card fee is charged once per payment and spread over the
 * requests it pays for (a pack, or a plan's full allowance), never once per redeemed credit.
 * Request cost is a planning range until it is measured. International and conversion surcharges
 * are not included and are flagged.
 */
export function estimateMargin(
  price: {
    unitAmount: number;
    currency: string;
    credits?: number | null;
    includedRequests?: number | null;
  },
  policy: MarginPolicy = DEFAULT_MARGIN_POLICY,
  fx?: Record<string, number>,
  opts: { requestsOverride?: number; utilisation?: number } = {},
): MarginEstimate | null {
  const gross = usdValue(price.unitAmount, price.currency, fx);
  if (gross === null) return null;
  const fee = (gross * policy.card.percentBps) / 10000 + policy.card.fixedCents / 100;
  const requestsPaid = opts.requestsOverride ?? price.includedRequests ?? price.credits ?? 0;
  const used = Math.round(requestsPaid * (opts.utilisation ?? 1));
  const costLow = (used * policy.estimatedRequestCostCents.low) / 100;
  const costHigh = (used * policy.estimatedRequestCostCents.high) / 100;
  const contributionLow = gross - fee - costHigh;
  const contributionHigh = gross - fee - costLow;
  const bps = (v: number) => (gross > 0 ? Math.round((v / gross) * 10000) : 0);
  const warnings: string[] = [];
  if (bps(contributionLow) < policy.minimumMarginBps)
    warnings.push('Below the minimum contribution margin at the high cost estimate.');
  if (bps(fee) > policy.maxProcessingCostBps)
    warnings.push('Payment fee exceeds the maximum share of the sale.');
  if (price.currency !== 'USD')
    warnings.push('International card and currency conversion fees not included.');
  if (!policy.estimatedRequestCostCents.measured)
    warnings.push('Request cost is a planning assumption, not measured.');
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    grossUsd: r2(gross),
    paymentFeeUsd: r2(fee),
    fulfilmentUsd: { low: r2(costLow), high: r2(costHigh) },
    contributionUsd: { low: r2(contributionLow), high: r2(contributionHigh) },
    marginBps: { low: bps(contributionLow), high: bps(contributionHigh) },
    feeShareBps: bps(fee),
    requests: used,
    costMeasured: policy.estimatedRequestCostCents.measured,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// Country detection

export type CountrySource = 'account' | 'saved' | 'edge' | 'language' | 'default';

export interface CountryHints {
  /** The signed-in customer's saved billing country. */
  account?: string | null;
  /** The visitor's explicit choice (cookie). `auto` means "use my location". */
  saved?: string | null;
  /** Country from the hosting edge (Vercel's x-vercel-ip-country). */
  edge?: string | null;
  acceptLanguage?: string | null;
}

const ISO2 = /^[A-Z]{2}$/;
const clean = (v: string | null | undefined) => {
  const c = (v ?? '').trim().toUpperCase();
  // XX and T1 are what CDNs send for unknown and Tor traffic.
  return ISO2.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
};

/**
 * Picks the country to show prices for: an explicit choice wins over location, location over
 * browser language, and the U.S. is the default. This only chooses what to display; checkout
 * confirms the billing country separately.
 */
export function resolveCountry(h: CountryHints): { country: string; source: CountrySource } {
  const saved = h.saved && h.saved !== 'auto' ? clean(h.saved) : null;
  if (saved) return { country: saved, source: 'saved' };
  const account = clean(h.account);
  if (account) return { country: account, source: 'account' };
  const edge = clean(h.edge);
  if (edge) return { country: edge, source: 'edge' };
  const lang = /^[a-z]{2,3}-([A-Za-z]{2})\b/.exec(
    (h.acceptLanguage ?? '').split(',')[0]?.trim() ?? '',
  );
  const fromLang = clean(lang?.[1]);
  if (fromLang) return { country: fromLang, source: 'language' };
  return { country: 'US', source: 'default' };
}
