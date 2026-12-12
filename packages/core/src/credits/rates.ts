import { fromMinorUnits } from '../currency';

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
 * The U.S. reference rate is 10 credits = $0.10 (1 credit = $0.01). Every package has the same unit
 * price: there are no volume discounts. A credit is prepaid eligibility to use Signature Tender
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
}

/** Amount for a quantity, in minor units. Exact for USD; other currencies round half up per purchase. */
export function priceForCredits(rate: Pick<CreditRate, 'per100Minor'>, credits: number): number {
  return Math.floor((credits * rate.per100Minor + 50) / 100);
}

export function formatCreditAmount(minor: number, currency: string): string {
  return formatMoney(minor, currency);
}

/** "10 Credits = $0.10" */
export function rateHeadline(rate: Pick<CreditRate, 'per100Minor' | 'currency'>): string {
  return `10 Credits = ${formatMoney(priceForCredits(rate, 10), rate.currency)}`;
}

/** Why a quantity cannot be bought, or null when it can. */
export function quantityProblem(rate: CreditRate, credits: number): string | null {
  if (!Number.isInteger(credits) || credits <= 0) return 'Enter a whole number of credits.';
  if (credits < rate.minCredits)
    return `The minimum purchase is ${rate.minCredits.toLocaleString('en-US')} credits.`;
  if (credits > rate.maxCredits)
    return `The maximum purchase is ${rate.maxCredits.toLocaleString('en-US')} credits.`;
  if (!rate.packages.includes(credits) && !rate.allowCustom)
    return 'Choose one of the listed credit packages.';
  return null;
}

export function packageOptions(rate: CreditRate) {
  return [...rate.packages]
    .filter((c) => c >= rate.minCredits && c <= rate.maxCredits)
    .sort((a, b) => a - b)
    .map((credits) => ({ credits, amountMinor: priceForCredits(rate, credits) }));
}

export type ServiceCategory = 'signing' | 'tools' | 'templates' | 'other';
export const CATEGORY_LABEL: Record<ServiceCategory, string> = {
  signing: 'Send for Signature',
  tools: 'Document Tools',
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

/** Staging baseline (10–20 credits per operation). Proposed; nothing is charged from this list yet. */
export const DEFAULT_CREDIT_SETTINGS: CreditSettings = {
  serviceCosts: [
    { service: 'merge', label: 'Merge PDF', category: 'tools', credits: 10, status: 'proposed' },
    { service: 'split', label: 'Split PDF', category: 'tools', credits: 10, status: 'proposed' },
    {
      service: 'organize',
      label: 'Organize Pages',
      category: 'tools',
      credits: 10,
      status: 'proposed',
    },
    {
      service: 'compress',
      label: 'Compress PDF',
      category: 'tools',
      credits: 10,
      status: 'proposed',
    },
    { service: 'edit', label: 'Edit PDF', category: 'tools', credits: 10, status: 'proposed' },
    {
      service: 'convert',
      label: 'Convert File',
      category: 'tools',
      credits: 10,
      status: 'proposed',
    },
    {
      service: 'protect',
      label: 'Protect PDF',
      category: 'tools',
      credits: 10,
      status: 'proposed',
    },
    { service: 'ocr', label: 'OCR & Scan', category: 'tools', credits: 15, status: 'proposed' },
    {
      service: 'self-sign',
      label: 'Sign for Yourself',
      category: 'signing',
      credits: 99,
      status: 'proposed',
    },
    {
      service: 'send-for-signature',
      label: 'Send for Signature',
      category: 'signing',
      credits: 20,
      status: 'proposed',
    },
  ],
  planAllowances: {},
  redemptionOrder: ['subscription', 'promotional', 'purchased'],
  purchasedCreditsExpire: false,
};

export function resolveCreditSettings(stored: unknown): CreditSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<CreditSettings>;
  const order = Array.isArray(s.redemptionOrder)
    ? s.redemptionOrder.filter((p): p is DocPool => DOC_POOLS.includes(p as DocPool))
    : DEFAULT_CREDIT_SETTINGS.redemptionOrder;
  const allowances: Record<string, number> = {};
  if (s.planAllowances && typeof s.planAllowances === 'object')
    for (const [k, v] of Object.entries(s.planAllowances))
      if (Number.isInteger(v) && (v as number) >= 0) allowances[k] = v as number;
  return {
    serviceCosts: Array.isArray(s.serviceCosts)
      ? s.serviceCosts.filter(
          (c) => c && typeof c.service === 'string' && Number.isInteger(c.credits) && c.credits > 0,
        )
      : DEFAULT_CREDIT_SETTINGS.serviceCosts,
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
