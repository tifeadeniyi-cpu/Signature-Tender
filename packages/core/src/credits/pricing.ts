import { z } from 'zod';
import { formatCreditMoney } from './rates';

/**
 * Service prices in Document Credits (pure, browser-safe). Prices live in versions
 * (service_price_versions): a draft is edited in Founder Admin and changes nothing until it is
 * published; a published version can be scheduled for a later effective date.
 *
 * A quote is: base credits (which include `includedUnits` of the service's billing unit), plus
 * `additionalCredits` for every started block of `blockUnits` above that, never less than the
 * minimum charge. Every amount is computed on the server; the browser only shows it.
 */

export const BILLING_UNITS = [
  'document',
  'job',
  'file',
  'page',
  'request',
  'recipient',
  'session',
  'word',
  'character',
] as const;
export type BillingUnit = (typeof BILLING_UNITS)[number];

export const UNIT_LABEL: Record<BillingUnit, [string, string]> = {
  document: ['document', 'documents'],
  job: ['job', 'jobs'],
  file: ['file', 'files'],
  page: ['page', 'pages'],
  request: ['request', 'requests'],
  recipient: ['recipient', 'recipients'],
  session: ['session', 'sessions'],
  word: ['word', 'words'],
  character: ['character', 'characters'],
};

export const SERVICE_CATEGORIES = ['tools', 'ai', 'signing', 'templates', 'other'] as const;

export const servicePriceSchema = z.object({
  service: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9:_-]+$/),
  label: z.string().trim().min(1).max(80),
  category: z.enum(SERVICE_CATEGORIES),
  /** Base charge, covering `includedUnits`. */
  credits: z.number().int().min(0).max(100_000),
  unit: z.enum(BILLING_UNITS),
  includedUnits: z.number().int().min(0).max(10_000_000).default(0),
  /** Credits for each started block of `blockUnits` above the included amount. */
  additionalCredits: z.number().int().min(0).max(100_000).default(0),
  blockUnits: z.number().int().min(1).max(10_000_000).default(1),
  /** Lowest charge for this service in credits (the market minimum still applies). */
  minCredits: z.number().int().min(0).max(100_000).default(0),
  /** Largest job accepted, in units (0 = no service limit beyond the platform's). */
  maxUnits: z.number().int().min(0).max(100_000_000).default(0),
  /** Plan codes that may use it; empty = everyone. */
  eligiblePlans: z.array(z.string().max(40)).max(20).default([]),
  active: z.boolean().default(true),
  status: z.enum(['proposed', 'approved']).default('approved'),
  /** Estimates for margin reporting, in millionths of a USD per operation. */
  providerCostMicros: z.number().int().min(0).max(1_000_000_000).default(0),
  operatingCostMicros: z.number().int().min(0).max(1_000_000_000).default(0),
  /** Per-currency override of the base credits (rare; e.g. a market promotion). */
  marketOverrides: z.record(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(0)).default({}),
});
export type ServicePrice = z.infer<typeof servicePriceSchema>;

export const servicePriceListSchema = z
  .array(servicePriceSchema)
  .min(1)
  .max(100)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((p, i) => {
      if (seen.has(p.service))
        ctx.addIssue({
          code: 'custom',
          path: [i, 'service'],
          message: `${p.label} is listed twice.`,
        });
      seen.add(p.service);
    });
  });

export interface ServicePricing {
  versionId: string | null;
  prices: ServicePrice[];
  /** Minimum charge per billable operation, per currency (minor units). */
  minChargeMinor: Record<string, number>;
  effectiveAt: Date | null;
}

export interface UsageUnits {
  pages?: number;
  files?: number;
  recipients?: number;
  words?: number;
  characters?: number;
}

export function unitsFor(unit: BillingUnit, u: UsageUnits): number {
  switch (unit) {
    case 'page':
      return u.pages ?? 0;
    case 'file':
      return Math.max(1, u.files ?? 1);
    case 'recipient':
      return u.recipients ?? 0;
    case 'word':
      return u.words ?? 0;
    case 'character':
      return u.characters ?? 0;
    default:
      return 1;
  }
}

/** Whole credits that make up the minimum charge at a credit price (minor units per credit). */
export function minimumCredits(minChargeMinor: number, creditPriceMinor: number): number {
  if (minChargeMinor <= 0 || creditPriceMinor <= 0) return 0;
  return Math.ceil(minChargeMinor / creditPriceMinor);
}

export interface ServiceQuote {
  service: string;
  label: string;
  unit: BillingUnit;
  units: number;
  base: number;
  extra: number;
  credits: number;
  /** A sentence the customer sees, e.g. "3 credits, includes 20 pages; 1 more per 10 pages". */
  explanation: string;
  /** Set when the job is larger than the service accepts. */
  overLimit: string | null;
}

/**
 * Credits for one billable operation. `minCreditsForCharge` is the market minimum in credits
 * (one operation is charged it once, never per internal step).
 */
export function quoteService(
  price: ServicePrice,
  usage: UsageUnits,
  opts: { currency?: string; minCreditsForCharge?: number } = {},
): ServiceQuote {
  const units = unitsFor(price.unit, usage);
  const base =
    opts.currency && price.marketOverrides[opts.currency] !== undefined
      ? price.marketOverrides[opts.currency]!
      : price.credits;
  const over = Math.max(0, units - price.includedUnits);
  const extra =
    price.unit === 'document' ||
    price.unit === 'job' ||
    price.unit === 'request' ||
    price.unit === 'session'
      ? 0
      : over > 0
        ? Math.ceil(over / price.blockUnits) * price.additionalCredits
        : 0;
  const floor = Math.max(price.minCredits, opts.minCreditsForCharge ?? 0);
  const credits = base + extra > 0 ? Math.max(floor, base + extra) : 0;
  const [one, many] = UNIT_LABEL[price.unit];
  const parts = [`${credits} credit${credits === 1 ? '' : 's'}`];
  if (price.includedUnits > 0)
    parts.push(
      `includes ${price.includedUnits.toLocaleString('en-US')} ${price.includedUnits === 1 ? one : many}`,
    );
  if (price.additionalCredits > 0 && extra >= 0 && price.includedUnits > 0)
    parts.push(
      `${price.additionalCredits} more per ${price.blockUnits === 1 ? one : `${price.blockUnits.toLocaleString('en-US')} ${many}`}`,
    );
  if (
    price.unit !== 'document' &&
    price.unit !== 'job' &&
    price.unit !== 'request' &&
    price.unit !== 'session' &&
    price.includedUnits === 0 &&
    price.additionalCredits === 0
  )
    parts.push(`per ${one}`);
  return {
    service: price.service,
    label: price.label,
    unit: price.unit,
    units,
    base,
    extra,
    credits,
    explanation: parts.join('; '),
    overLimit:
      price.maxUnits > 0 && units > price.maxUnits
        ? `${price.label} handles up to ${price.maxUnits.toLocaleString('en-US')} ${many}.`
        : null,
  };
}

/**
 * Problems that block publishing a price list: a chargeable service below the market minimum,
 * nonsensical blocks. `creditPriceMinor` is the active USD price of one credit in cents.
 */
export function priceListProblems(
  prices: ServicePrice[],
  minChargeMinor: Record<string, number>,
  creditPriceMinor: number,
): string[] {
  const out: string[] = [];
  const usdMin = minChargeMinor.USD ?? 0;
  for (const p of prices) {
    if (!p.active) continue;
    const lowest = Math.max(p.credits, p.minCredits);
    if (lowest > 0 && usdMin > 0 && lowest * creditPriceMinor < usdMin)
      out.push(
        `${p.label}: ${lowest} credit${lowest === 1 ? '' : 's'} is ${formatCreditMoney(lowest * creditPriceMinor)}, below the ${formatCreditMoney(usdMin)} minimum charge.`,
      );
    if (p.additionalCredits > 0 && p.unit === 'document')
      out.push(`${p.label}: per-document services cannot add usage charges.`);
  }
  return out;
}

/** What changes between two price lists (for Preview Changes). */
export function diffPriceLists(before: ServicePrice[], after: ServicePrice[]) {
  const changes: { service: string; label: string; field: string; from: string; to: string }[] = [];
  const fields: (keyof ServicePrice)[] = [
    'credits',
    'unit',
    'includedUnits',
    'additionalCredits',
    'blockUnits',
    'minCredits',
    'maxUnits',
    'active',
    'status',
  ];
  for (const a of after) {
    const b = before.find((x) => x.service === a.service);
    if (!b) {
      changes.push({
        service: a.service,
        label: a.label,
        field: 'service',
        from: '—',
        to: 'added',
      });
      continue;
    }
    for (const f of fields)
      if (JSON.stringify(a[f]) !== JSON.stringify(b[f]))
        changes.push({
          service: a.service,
          label: a.label,
          field: f,
          from: String(b[f]),
          to: String(a[f]),
        });
  }
  for (const b of before)
    if (!after.some((a) => a.service === b.service))
      changes.push({
        service: b.service,
        label: b.label,
        field: 'service',
        from: 'listed',
        to: 'removed',
      });
  return changes;
}
