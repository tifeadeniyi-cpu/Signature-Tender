import { minorUnitDigits, normalizeCurrency, toMinorUnits } from './currency';

/**
 * Reads the global price book (Signature_Tender_Global_Pricing_249_Markets_Draft.xlsx, sheet
 * "Country Price Matrix") into checked draft records. Pure: no database, no Stripe. The workbook is
 * a proposal; nothing here enables a market or publishes a price.
 */

export type PriceBookProduct =
  | 'single_request'
  | 'bundle_5'
  | 'bundle_10'
  | 'bundle_25'
  | 'bundle_100'
  | 'plan:starter:month'
  | 'plan:business:month'
  | 'plan:team:month'
  | 'studio_design';

interface ProductColumn {
  product: PriceBookProduct;
  header: string;
  credits?: number;
  includedRequests?: number;
  overageHeader?: string;
}

/** The workbook's 12 price categories: 9 products, with the 3 overages stored on their plans. */
export const PRICE_BOOK_PRODUCTS: ProductColumn[] = [
  { product: 'single_request', header: 'Pay-as-you-go / request', credits: 1 },
  { product: 'bundle_5', header: '5 credits', credits: 5 },
  { product: 'bundle_10', header: '10 credits', credits: 10 },
  { product: 'bundle_25', header: '25 credits', credits: 25 },
  { product: 'bundle_100', header: '100 credits', credits: 100 },
  {
    product: 'plan:starter:month',
    header: 'Starter / month (10)',
    includedRequests: 10,
    overageHeader: 'Starter overage',
  },
  {
    product: 'plan:business:month',
    header: 'Business / month (35)',
    includedRequests: 35,
    overageHeader: 'Business overage',
  },
  {
    product: 'plan:team:month',
    header: 'Team / month (90)',
    includedRequests: 90,
    overageHeader: 'Team overage',
  },
  { product: 'studio_design', header: 'Studio design' },
];

/** U.S. reference prices in cents (the workbook's US Baseline sheet and the approved spec). */
export const US_BASELINE: Record<PriceBookProduct, { amount: number; overage?: number }> = {
  single_request: { amount: 199 },
  bundle_5: { amount: 849 },
  bundle_10: { amount: 1499 },
  bundle_25: { amount: 2999 },
  bundle_100: { amount: 9999 },
  'plan:starter:month': { amount: 899, overage: 99 },
  'plan:business:month': { amount: 2299, overage: 79 },
  'plan:team:month': { amount: 4999, overage: 69 },
  studio_design: { amount: 99 },
};

const REQUIRED_HEADERS = [
  'Country / territory',
  'ISO2',
  'Reference currency',
  'Pricing band',
  'Band multiplier',
  'Rounding increment',
  'Checkout readiness',
  'Tax/Legal readiness',
  ...PRICE_BOOK_PRODUCTS.map((p) => p.header),
  ...PRICE_BOOK_PRODUCTS.flatMap((p) => (p.overageHeader ? [p.overageHeader] : [])),
];

export const BAND_REGIONS: Record<string, { code: string; adjustmentBps: number }> = {
  standard: { code: 'standard', adjustmentBps: 10000 },
  'moderate pilot': { code: 'moderate_pilot', adjustmentBps: 9000 },
  'affordability pilot': { code: 'affordability_pilot', adjustmentBps: 8500 },
};

/**
 * Currency changes the price book predates. Bulgaria replaced the lev with the euro on
 * 2026-01-01 (European Commission, "Bulgaria adopts euro as of 1 January 2026").
 */
const CURRENCY_CORRECTIONS: Record<string, { from: string; to: string; note: string }> = {
  BG: { from: 'BGN', to: 'EUR', note: 'Bulgaria has used the euro since 1 January 2026.' },
};

export type IssueLevel = 'error' | 'review';

export interface PriceBookIssue {
  level: IssueLevel;
  country?: string;
  product?: string;
  message: string;
}

export interface PriceBookPrice {
  product: PriceBookProduct;
  /** Stripe minor units of `currency`. */
  unitAmount: number;
  credits: number | null;
  includedRequests: number | null;
  overageAmount: number | null;
  /** The same price in U.S. dollars at the workbook's reference rate (planning only). */
  usdEquivalent: number | null;
}

export interface PriceBookMarket {
  countryCode: string;
  name: string;
  currency: string;
  regionCode: string | null;
  bandMultiplier: number | null;
  fxPerUsd: number | null;
  roundingIncrement: number | null;
  readiness: string;
  taxNote: string;
  /** The status a newly created market starts in. Imports never change an existing status. */
  initialStatus: 'pending_verification' | 'disabled';
  prices: PriceBookPrice[];
  needsReview: string[];
}

export interface PriceBookResult {
  markets: PriceBookMarket[];
  issues: PriceBookIssue[];
  fxReference: { asOf: string | null; source: string | null };
  summary: {
    rows: number;
    markets: number;
    pricedMarkets: number;
    prices: number;
    unpricedMarkets: string[];
    heldMarkets: string[];
    nonMarkets: string[];
    reviewRows: number;
    errors: number;
  };
}

type Cell = string | number | boolean | Date | null | undefined;

const norm = (v: Cell) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function num(v: Cell): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Finds a header by name, ignoring case, spacing and the arrow/date suffix on the FX column. */
function headerIndex(headers: Cell[], name: string): number {
  const want = norm(name);
  return headers.findIndex((h) => norm(h) === want);
}

/**
 * Parses the matrix sheet. `rows[0]` must be the header row. `meta` carries the Read Me facts the
 * import records with the reference rates.
 */
export interface PriceBookOptions {
  /**
   * Round every local (non-U.S.) price up to the next whole unit of its currency, as the founder
   * asked on 2026-12-11 (£1.54 → £2). The U.S. baseline is never rounded.
   */
  roundUpToWhole?: boolean;
  /**
   * Currencies that keep the workbook's amounts even when rounding up. Defaults to the dinar
   * currencies, where one unit is worth about $3 (the founder chose this on 2026-12-11).
   */
  roundingExempt?: string[];
}

export const DEFAULT_ROUNDING_EXEMPT = ['KWD', 'BHD', 'OMR', 'JOD'];

export function parsePriceBook(
  rows: Cell[][],
  meta: { fxAsOf?: string | null; fxSource?: string | null } = {},
  options: PriceBookOptions = {},
): PriceBookResult {
  const issues: PriceBookIssue[] = [];
  const headers = rows[0] ?? [];
  const missing = REQUIRED_HEADERS.filter((h) => headerIndex(headers, h) < 0);
  const fxCol = headers.findIndex((h) => /^usd.*local fx/i.test(String(h ?? '')));
  if (fxCol < 0) missing.push('USD→local FX');
  if (missing.length) {
    issues.push({
      level: 'error',
      message: `The workbook is missing these columns: ${missing.join(', ')}`,
    });
    return emptyResult(issues, meta);
  }
  const col = (h: string) => headerIndex(headers, h);
  const seen = new Set<string>();
  const markets: PriceBookMarket[] = [];
  let validCurrencies: Set<string> | null = null;
  try {
    validCurrencies = new Set(Intl.supportedValuesOf('currency'));
  } catch {
    validCurrencies = null;
  }

  for (const row of rows.slice(1)) {
    if (!row || row.every((c) => c === null || c === undefined || c === '')) continue;
    const name = String(row[col('Country / territory')] ?? '').trim();
    const iso = String(row[col('ISO2')] ?? '')
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{2}$/.test(iso)) {
      issues.push({ level: 'error', message: `Row "${name}" has no valid ISO2 code ("${iso}")` });
      continue;
    }
    if (seen.has(iso)) {
      issues.push({ level: 'error', country: iso, message: `${iso} appears more than once` });
      continue;
    }
    seen.add(iso);
    const review: string[] = [];
    let currency: string;
    try {
      currency = normalizeCurrency(String(row[col('Reference currency')] ?? ''));
    } catch {
      issues.push({ level: 'error', country: iso, message: `${iso} has no valid currency code` });
      continue;
    }
    const fix = CURRENCY_CORRECTIONS[iso];
    let pricesUsable = true;
    if (fix && currency === fix.from) {
      review.push(`Currency changed from ${fix.from} to ${fix.to}: ${fix.note}`);
      currency = fix.to;
      pricesUsable = false;
    }
    if (validCurrencies && !validCurrencies.has(currency))
      review.push(`${currency} is not a recognised ISO 4217 currency`);

    const band = BAND_REGIONS[norm(row[col('Pricing band')])] ?? null;
    if (!band) review.push(`Unknown pricing band "${String(row[col('Pricing band')] ?? '')}"`);
    const multiplier = num(row[col('Band multiplier')]);
    const fx = num(row[fxCol]);
    const rounding = num(row[col('Rounding increment')]);
    const readiness = String(row[col('Checkout readiness')] ?? '').trim();
    const taxNote = String(row[col('Tax/Legal readiness')] ?? '').trim();
    const held = /^(hold|non-market)/i.test(readiness);
    if (/^hold/i.test(readiness)) review.push('On hold for legal or payment review');
    if (/^non-market/i.test(readiness)) review.push('Territory with no resident market');
    if (/^usd fallback/i.test(readiness)) review.push('Needs USD fallback or fresh FX');
    if (band && multiplier !== null && Math.abs(multiplier * 10000 - band.adjustmentBps) > 1)
      review.push(`Band multiplier ${multiplier} does not match the ${band.code} band`);

    const prices: PriceBookPrice[] = [];
    for (const p of PRICE_BOOK_PRODUCTS) {
      const raw = num(row[col(p.header)]);
      const rawOverage = p.overageHeader ? num(row[col(p.overageHeader)]) : null;
      if (raw === null || (p.overageHeader && rawOverage === null)) {
        if (!held && pricesUsable) review.push(`No proposed price for ${p.header}`);
        continue;
      }
      if (!pricesUsable) continue;
      if (raw < 0 || (rawOverage !== null && rawOverage < 0)) {
        issues.push({
          level: 'error',
          country: iso,
          product: p.product,
          message: 'Negative price',
        });
        continue;
      }
      let unitAmount: number;
      let overageAmount: number | null = null;
      const roundUp =
        options.roundUpToWhole &&
        iso !== 'US' &&
        !(options.roundingExempt ?? DEFAULT_ROUNDING_EXEMPT).includes(currency);
      // Strip float noise (29.990000000000002) before rounding up, so 3.0000001 stays 3.
      const up = (v: number) => (roundUp ? Math.ceil(Math.round(v * 1e6) / 1e6) : v);
      const price = up(raw);
      const overage = rawOverage === null ? null : up(rawOverage);
      if (roundUp && price >= raw * 1.5)
        review.push(`${p.header} rounds up from ${raw} to ${price} ${currency}`);
      if (roundUp && overage !== null && rawOverage !== null && overage >= rawOverage * 1.5)
        review.push(`${p.overageHeader} rounds up from ${rawOverage} to ${overage} ${currency}`);
      try {
        unitAmount = toMinorUnits(price, currency);
        if (overage !== null) overageAmount = toMinorUnits(overage, currency);
      } catch (err) {
        issues.push({
          level: 'error',
          country: iso,
          product: p.product,
          message: (err as Error).message,
        });
        continue;
      }
      const usd = fx ? price / fx : null;
      if (fx && multiplier && !roundUp) {
        const expected = (US_BASELINE[p.product].amount / 100) * multiplier;
        if (Math.abs((usd! - expected) / expected) > 0.1)
          review.push(
            `${p.header}: ${raw} ${currency} is ${Math.round((usd! / expected - 1) * 100)}% away from the band price`,
          );
      }
      if (fx) {
        if (usd! < 0.5) review.push(`${p.header} is below Stripe's $0.50 minimum after conversion`);
        if (overage !== null && overage / fx < 0.5)
          review.push(`${p.overageHeader} is below Stripe's $0.50 minimum after conversion`);
      }
      prices.push({
        product: p.product,
        unitAmount,
        credits: p.credits ?? null,
        includedRequests: p.includedRequests ?? null,
        overageAmount,
        usdEquivalent: usd === null ? null : Math.round(usd * 100) / 100,
      });
    }
    if (minorUnitDigits(currency) === 3) review.push(`${currency} uses three decimal places`);
    markets.push({
      countryCode: iso,
      name,
      currency,
      regionCode: band?.code ?? null,
      bandMultiplier: multiplier,
      fxPerUsd: fx,
      roundingIncrement: rounding,
      readiness,
      taxNote,
      initialStatus: held ? 'disabled' : 'pending_verification',
      prices,
      needsReview: [...new Set(review)],
    });
  }

  const us = markets.find((m) => m.countryCode === 'US');
  if (us) {
    for (const p of us.prices) {
      const base = US_BASELINE[p.product];
      if (p.unitAmount !== base.amount || (base.overage ?? null) !== (p.overageAmount ?? null))
        issues.push({
          level: 'error',
          country: 'US',
          product: p.product,
          message: `U.S. row differs from the approved U.S. baseline`,
        });
    }
  }

  return {
    markets,
    issues,
    fxReference: { asOf: meta.fxAsOf ?? null, source: meta.fxSource ?? null },
    summary: {
      rows: Math.max(0, rows.length - 1),
      markets: markets.length,
      pricedMarkets: markets.filter((m) => m.prices.length > 0).length,
      prices: markets.reduce((n, m) => n + m.prices.length, 0),
      unpricedMarkets: markets.filter((m) => m.prices.length === 0).map((m) => m.countryCode),
      heldMarkets: markets.filter((m) => /^hold/i.test(m.readiness)).map((m) => m.countryCode),
      nonMarkets: markets.filter((m) => /^non-market/i.test(m.readiness)).map((m) => m.countryCode),
      reviewRows: markets.filter((m) => m.needsReview.length > 0).length,
      errors: issues.filter((i) => i.level === 'error').length,
    },
  };
}

function emptyResult(
  issues: PriceBookIssue[],
  meta: { fxAsOf?: string | null; fxSource?: string | null },
): PriceBookResult {
  return {
    markets: [],
    issues,
    fxReference: { asOf: meta.fxAsOf ?? null, source: meta.fxSource ?? null },
    summary: {
      rows: 0,
      markets: 0,
      pricedMarkets: 0,
      prices: 0,
      unpricedMarkets: [],
      heldMarkets: [],
      nonMarkets: [],
      reviewRows: 0,
      errors: issues.length,
    },
  };
}
