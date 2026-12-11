/**
 * Currency rules for prices sent to Stripe (https://docs.stripe.com/currencies, read 2026-12-11).
 *
 * Amounts are stored and sent in the currency's Stripe minor unit. Most currencies use two
 * decimals. Zero-decimal currencies are sent as whole units. ISK and UGX are whole-unit currencies
 * that Stripe still expects as two-decimal values ending in 00. Three-decimal currencies must end
 * in 0 when sent to Stripe.
 */

const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);
/** Charged in whole units but written to Stripe with two decimals (always 00). */
const WHOLE_TWO_DECIMAL = new Set(['ISK', 'UGX']);

/**
 * Stripe's published minimum charge, in major units, for a settlement currency. Charges in another
 * currency must meet the settlement currency's minimum after conversion.
 */
export const STRIPE_MINIMUM_CHARGE: Record<string, number> = {
  USD: 0.5,
  AED: 2,
  ARS: 0.5,
  AUD: 0.5,
  BRL: 0.5,
  CAD: 0.5,
  CHF: 0.5,
  COP: 0.5,
  CZK: 15,
  DKK: 2.5,
  EUR: 0.5,
  GBP: 0.3,
  HKD: 4,
  HUF: 175,
  IDR: 0.5,
  ILS: 0.5,
  INR: 0.5,
  JPY: 50,
  KRW: 50,
  MXN: 10,
  MYR: 2,
  NOK: 3,
  NZD: 0.5,
  PHP: 0.5,
  PLN: 2,
  RON: 2,
  RUB: 0.5,
  SEK: 3,
  SGD: 0.5,
  THB: 10,
  ZAR: 0.5,
};

export function normalizeCurrency(code: string): string {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new Error(`Not a currency code: ${code}`);
  return c;
}

/** Digits after the decimal point in Stripe's minor unit. */
export function minorUnitDigits(currency: string): number {
  const c = normalizeCurrency(currency);
  if (ZERO_DECIMAL.has(c)) return 0;
  if (THREE_DECIMAL.has(c)) return 3;
  return 2;
}

/** Digits a customer sees (ISK and UGX show whole units though Stripe takes two decimals). */
export function displayDigits(currency: string): number {
  const c = normalizeCurrency(currency);
  return WHOLE_TWO_DECIMAL.has(c) ? 0 : minorUnitDigits(c);
}

/**
 * Major units (e.g. 1.99 GBP, 2310 NGN) to the Stripe amount. Rounds half up at the minor unit, so
 * a spreadsheet float such as 29.990000000000002 becomes 2999. Throws when the value cannot be
 * charged exactly in that currency (a fraction of a yen, or ISK with decimals).
 */
export function toMinorUnits(major: number, currency: string): number {
  const c = normalizeCurrency(currency);
  if (!Number.isFinite(major) || major < 0) throw new Error(`Invalid amount ${major} ${c}`);
  const digits = minorUnitDigits(c);
  const scaled = major * 10 ** digits;
  const minor = Math.round(scaled + Number.EPSILON * Math.max(1, scaled));
  if (Math.abs(minor - scaled) > 1e-6 * Math.max(1, scaled))
    throw new Error(`${major} ${c} has more decimals than ${c} allows`);
  if (WHOLE_TWO_DECIMAL.has(c) && minor % 100 !== 0)
    throw new Error(`${c} is charged in whole units only (got ${major})`);
  if (THREE_DECIMAL.has(c) && minor % 10 !== 0)
    throw new Error(`${c} amounts sent to Stripe must end in 0 (got ${major})`);
  return minor;
}

export function fromMinorUnits(minor: number, currency: string): number {
  return minor / 10 ** minorUnitDigits(currency);
}

/**
 * Formats a Stripe amount for display. `locale` defaults to English with the currency's own
 * symbol where it is unambiguous; USD outside the U.S. shows as "US$".
 */
export function formatMinor(minor: number, currency: string, locale = 'en-US'): string {
  const c = normalizeCurrency(currency);
  const digits = displayDigits(c);
  const major = fromMinorUnits(minor, c);
  // Whole amounts in large-unit currencies read better without ".00" (₦2,310, ₹157).
  const whole = Number.isInteger(major) && major >= 100;
  const opts = (display: 'symbol' | 'narrowSymbol'): Intl.NumberFormatOptions => ({
    style: 'currency',
    currency: c,
    currencyDisplay: display,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: digits,
  });
  const text = new Intl.NumberFormat(locale, opts('symbol')).format(major);
  // Where English has no symbol (it prints "NGN 2,310"), use the local sign, e.g. ₦.
  if (text.includes(c)) {
    const narrow = new Intl.NumberFormat(locale, opts('narrowSymbol')).format(major);
    if (!/^[\s\d.,-]*\$/.test(narrow.replace(/[\d.,\s-]/g, '')) || narrow.includes(c))
      return narrow.includes('$') ? text : narrow;
  }
  return text;
}
