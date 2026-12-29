import { fromMinorUnits } from '../currency';
import { TOOLS } from '../document-tools/catalog';

/** Formats a minor-unit amount. Pure (safe in the browser), unlike the config module. */
export function formatCreditMoney(minor: number, currency = 'USD'): string {
  const code = currency.toUpperCase();
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(
    fromMinorUnits(minor, code),
  );
}
const formatMoney = formatCreditMoney;

/**
 * Universal Document Credits: sale rate, packages and settings. Pure functions, no database.
 *
 * The U.S. rate is 1 credit = $1.00 (founder pricing workbook, 2026-12-12; earlier versions sold
 * 10 credits = $0.10). Every package has the same unit price: there are no volume discounts. A credit is prepaid eligibility to use Signature Tender
 * services. It is not money, it cannot be withdrawn, transferred or redeemed for cash.
 */

export type DocPool = 'subscription' | 'promotional' | 'purchased' | 'legacy';
export const DOC_POOLS: DocPool[] = ['subscription', 'promotional', 'purchased', 'legacy'];

export const POOL_LABEL: Record<DocPool, string> = {
  purchased: 'Purchased Document Credits',
  subscription: 'Monthly Subscription Allowance',
  promotional: 'Promotional Credits',
  legacy: 'Legacy Credits',
};

/** Billing country to the currency its approved credit schedule is in. Others pay in USD. */
export const DOC_CREDIT_MARKETS: Record<string, string> = {
  US: 'USD',
  CA: 'CAD',
  GB: 'GBP',
  AU: 'AUD',
};

export interface CreditRate {
  id: string;
  currency: string;
  /** Price of 100 credits in minor units (USD 100 = $1.00). */
  per100Minor: number;
  minCredits: number;
  maxCredits: number;
  packages: number[];
  allowCustom: boolean;
  /** Purchases above this many credits need Founder Admin approval (null = no review step). */
  reviewAboveCredits?: number | null;
  effectiveAt?: Date | null;
}

/** Price of one credit in minor units (USD 10000 per 100 credits -> 100 cents). */
export function creditPriceMinor(rate: Pick<CreditRate, 'per100Minor'>): number {
  return rate.per100Minor / 100;
}

/**
 * Whole credits a money amount buys, rounding down to whole credits (the published rounding
 * rule). The amount charged is then exactly priceForCredits(credits).
 */
export function creditsForAmount(
  rate: Pick<CreditRate, 'per100Minor'>,
  amountMinor: number,
): number {
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) return 0;
  return Math.floor((amountMinor * 100) / rate.per100Minor + 1e-9);
}

/** Amount for a quantity, in minor units. Exact for USD; other currencies round half up per purchase. */
export function priceForCredits(rate: Pick<CreditRate, 'per100Minor'>, credits: number): number {
  return Math.floor((credits * rate.per100Minor + 50) / 100);
}

export function formatCreditAmount(minor: number, currency: string): string {
  return formatMoney(minor, currency);
}

/** "1 Credit = $1.00" (or "10 Credits = $0.10" for rates below one minor unit per credit). */
export function rateHeadline(rate: Pick<CreditRate, 'per100Minor' | 'currency'>): string {
  if (rate.per100Minor >= 10_000)
    return `1 Credit = ${formatMoney(priceForCredits(rate, 1), rate.currency)}`;
  return `100 Credits = ${formatMoney(priceForCredits(rate, 100), rate.currency)}`;
}

/** Why a quantity cannot be bought, or null when it can. */
export function quantityProblem(rate: CreditRate, credits: number): string | null {
  const money = (c: number) =>
    `${formatMoney(priceForCredits(rate, c), rate.currency)} ${rate.currency}`;
  if (!Number.isInteger(credits) || credits <= 0) return 'Enter an amount.';
  if (credits < rate.minCredits) return `Minimum credit purchase is ${money(rate.minCredits)}.`;
  if (credits > rate.maxCredits)
    return `The maximum credit purchase is ${money(rate.maxCredits)}. Contact support for a larger purchase.`;
  if (!rate.packages.includes(credits) && !rate.allowCustom)
    return 'Choose one of the listed amounts.';
  if (rate.reviewAboveCredits && credits > rate.reviewAboveCredits)
    return `Purchases over ${money(rate.reviewAboveCredits)} need approval. Contact support to arrange a larger purchase.`;
  return null;
}

/** Why a typed money amount cannot be bought, or null. Validated again on the server. */
export function amountProblem(rate: CreditRate, raw: string): string | null {
  const t = raw
    .trim()
    .replace(/[,\s]/g, '')
    .replace(/^(?:[A-Z]{1,3})?[$£€]/, '');
  if (!t) return 'Enter an amount.';
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return 'Enter a valid amount, like 25 or 25.00.';
  const minor = Math.round(Number(t) * 100);
  if (minor <= 0) return 'Enter an amount greater than zero.';
  return (
    quantityProblem(rate, creditsForAmount(rate, minor)) ??
    (creditsForAmount(rate, minor) < 1 ? 'Enter a larger amount.' : null)
  );
}

export function packageOptions(rate: CreditRate) {
  return [...rate.packages]
    .filter((c) => c >= rate.minCredits && c <= rate.maxCredits)
    .sort((a, b) => a - b)
    .map((credits) => ({ credits, amountMinor: priceForCredits(rate, credits) }));
}

export type ServiceCategory = 'signing' | 'tools' | 'ai' | 'templates' | 'other';
export const SERVICE_CATEGORY_LABEL: Record<ServiceCategory, string> = {
  signing: 'Send for Signature',
  tools: 'Document Tools',
  ai: 'AI Tools',
  templates: 'Templates & Forms',
  other: 'Other Eligible Services',
};

export interface ServiceCost {
  service: string;
  label: string;
  category: ServiceCategory;
  credits: number;
  /** Charged only when the founder approves and the service's own phase switches charging on. */
  status: 'proposed' | 'approved';
}

export interface CreditSettings {
  serviceCosts: ServiceCost[];
  /** Document Credits included each month, by subscription plan code. Empty until approved. */
  planAllowances: Record<string, number>;
  /** Which pools pay first. Legacy is spent only when a service lists it. */
  redemptionOrder: DocPool[];
  /** Purchased credits do not expire (approved concept); allowances last one billing period. */
  purchasedCreditsExpire: boolean;
}

/** Fallback from the tool registry at 100 credits = $1.00; the published service prices override it. */
export const DEFAULT_CREDIT_SETTINGS: CreditSettings = {
  serviceCosts: [
    ...TOOLS.filter((t) => t.plannedCredits && t.workspace).map((t): ServiceCost => ({
      service: t.slug,
      label: t.name,
      category: 'tools',
      credits: t.plannedCredits!,
      status: 'proposed',
    })),
    {
      service: 'self-sign',
      label: 'Sign for Yourself',
      category: 'signing',
      credits: 200,
      status: 'proposed',
    },
    {
      service: 'send-for-signature',
      label: 'Send for Signature',
      category: 'signing',
      credits: 200,
      status: 'proposed',
    },
  ],
  // Approved 2026-12-12 at 100 credits = $1.00: the monthly price in whole dollars, rounded up,
  // x100 (Starter $9.99 -> 1,000, Business $24.99 -> 2,500, Team $49.99 -> 5,000). Editable.
  planAllowances: { starter: 1000, business: 2500, team: 5000 },
  redemptionOrder: ['subscription', 'promotional', 'purchased'],
  purchasedCreditsExpire: false,
};

export function resolveCreditSettings(stored: unknown): CreditSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<CreditSettings>;
  const order = Array.isArray(s.redemptionOrder)
    ? s.redemptionOrder.filter((p): p is DocPool => DOC_POOLS.includes(p as DocPool))
    : DEFAULT_CREDIT_SETTINGS.redemptionOrder;
  const allowances: Record<string, number> =
    s.planAllowances && typeof s.planAllowances === 'object'
      ? {}
      : { ...DEFAULT_CREDIT_SETTINGS.planAllowances };
  if (s.planAllowances && typeof s.planAllowances === 'object')
    for (const [k, v] of Object.entries(s.planAllowances))
      if (Number.isInteger(v) && (v as number) >= 0) allowances[k] = v as number;
  return {
    // Saved costs win; services added later keep their baseline until someone sets them.
    serviceCosts: (() => {
      const saved = Array.isArray(s.serviceCosts)
        ? s.serviceCosts.filter(
            (c) =>
              c && typeof c.service === 'string' && Number.isInteger(c.credits) && c.credits > 0,
          )
        : [];
      return [
        ...saved,
        ...DEFAULT_CREDIT_SETTINGS.serviceCosts.filter(
          (d) => !saved.some((c) => c.service === d.service),
        ),
      ];
    })(),
    planAllowances: allowances,
    redemptionOrder: order.length ? order : DEFAULT_CREDIT_SETTINGS.redemptionOrder,
    purchasedCreditsExpire: false,
  };
}

/** Category for a service key, for "Usage by Activity". */
export function serviceCategory(settings: CreditSettings, service: string | null): ServiceCategory {
  if (!service) return 'other';
  const known = settings.serviceCosts.find((c) => c.service === service);
  if (known) return known.category;
  if (service === 'send-for-signature' || service.startsWith('signing')) return 'signing';
  if (service.startsWith('template') || service.startsWith('form')) return 'templates';
  return 'other';
}

export function serviceLabel(settings: CreditSettings, service: string | null): string {
  if (!service) return 'Other service';
  return (
    settings.serviceCosts.find((c) => c.service === service)?.label ??
    service.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
  );
}

/**
 * Which pools pay for an amount, in priority order. Returns null when the eligible pools together
 * cannot cover it.
 */
export function planRedemption(
  available: Partial<Record<DocPool, number>>,
  amount: number,
  order: DocPool[],
): Record<string, number> | null {
  let left = amount;
  const plan: Record<string, number> = {};
  for (const pool of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, available[pool] ?? 0));
    if (take > 0) {
      plan[pool] = take;
      left -= take;
    }
  }
  return left > 0 ? null : plan;
}

/** The model formula for dollar-equivalent plan allowances: monthly USD price × 100, whole credits. */
export function modelAllowance(monthlyUsdCents: number): number {
  return Math.round(monthlyUsdCents);
}
