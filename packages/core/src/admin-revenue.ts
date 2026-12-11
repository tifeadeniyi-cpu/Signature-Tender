import { sql } from 'drizzle-orm';
import { withActor, type Database, type ActorContext } from '@st/db';
import { AppError } from './errors';
import { pctChange, rate, type Period } from './period';

/**
 * Founder Admin, Transactions & Revenue. Every number comes from permission-checked SQL
 * functions (migration 0040) over the real payment, Studio purchase, refund, dispute and credit
 * ledger records. Amounts are integer minor units (cents) of one currency; nothing is converted
 * between currencies. Key Insights are deterministic rules over those numbers.
 *
 * Definitions (shown in the page's tooltips):
 * - Gross collected: paid customer payments in the period, before refunds, by payment date.
 * - Refunds: refunds Stripe completed in the period, by refund date.
 * - Chargebacks: disputes lost in the period, by closing date. Open disputes are exposure only.
 * - Net collected: gross collected - refunds - chargebacks. Stripe fees are NOT deducted.
 */

export const REVENUE_TABS = [
  'overview',
  'transactions',
  'subscriptions',
  'credits',
  'refunds',
  'analytics',
] as const;
export type RevenueTab = (typeof REVENUE_TABS)[number];
export const REVENUE_TAB_LABEL: Record<RevenueTab, string> = {
  overview: 'Overview',
  transactions: 'Transactions',
  subscriptions: 'Subscriptions',
  credits: 'Credits',
  refunds: 'Refunds & Disputes',
  analytics: 'Revenue Analytics',
};
export const parseRevenueTab = (v: string | null | undefined): RevenueTab =>
  (REVENUE_TABS as readonly string[]).includes(v ?? '') ? (v as RevenueTab) : 'overview';

export const REVENUE_CATEGORIES = [
  'subscriptions',
  'pay_per_document',
  'credit_packs',
  'signature_studio',
  'api_usage',
  'add_ons',
] as const;
export type RevenueCategory = (typeof REVENUE_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<RevenueCategory, string> = {
  subscriptions: 'Subscriptions',
  pay_per_document: 'Pay-per-Document Signing',
  credit_packs: 'Document Credit Purchases',
  signature_studio: 'Signature Studio',
  api_usage: 'API Usage',
  add_ons: 'Add-ons',
};
/** Products that exist and are sold today. API usage and add-ons appear once they have sales. */
export const ACTIVE_CATEGORIES: RevenueCategory[] = [
  'subscriptions',
  'pay_per_document',
  'credit_packs',
  'signature_studio',
];

/** Billing-provider statuses mapped to the display values in the spec. */
export const STATUS_LABEL: Record<string, string> = {
  paid: 'Completed',
  pending: 'Pending',
  processing: 'Pending',
  failed: 'Failed',
  expired: 'Expired',
  refunded: 'Refunded',
  partially_refunded: 'Partially Refunded',
  disputed: 'Disputed',
  duplicate: 'Refunded (duplicate)',
};

type N = number;
export interface RevenueKpi {
  gross: N;
  txn: N;
  failed: N;
  refunds: N;
  refund_count: N;
  chargebacks: N;
  chargeback_count: N;
  disputes_opened: N;
  studio_count: N;
  pack_count: N;
  credits_sold: N;
  subs_started: N;
  subs_ended: N;
}
export interface RevenueOverview {
  currency: string;
  currencies: string[];
  kpi: { cur: RevenueKpi; cmp?: RevenueKpi };
  active_subs: N;
  active_subs_start: N;
  active_subs_cmp_start: N | null;
  open_disputes: { count: N; amount: N };
  series: {
    start: string;
    gross: N;
    refunds: N;
    chargebacks: N;
    net: N;
    txn: N;
    refunded_txn: N;
    failed_txn: N;
    cmp_net: N | null;
    cmp_gross: N | null;
    cmp_txn: N | null;
  }[];
  services: {
    category: RevenueCategory;
    gross: N;
    refunds: N;
    chargebacks: N;
    net: N;
    count: N;
  }[];
  plans: {
    code: string;
    name: string;
    subscribers: N;
    gross: N;
    refunds: N;
    net: N;
    monthly_price_cents: N | null;
    currency: string;
  }[];
  credits: {
    purchased: N;
    allowance: N;
    promotional: N;
    referral: N;
    admin_granted: N;
    admin_deducted: N;
    redeemed: N;
    expired: N;
    reversed: N;
    outstanding: Record<string, N>;
  };
  fees: { fees: N; charges_with_fee: N };
  recent:
    | {
        id: string;
        ref: string;
        at: string;
        account: string | null;
        product: string;
        category: RevenueCategory;
        amount: N;
        refunded: N;
        currency: string;
        status: string;
        provider: string;
      }[]
    | null;
  freshness: { generated_at: string; last_stripe_event: string | null; unprocessed_events: N };
}

/** Postgres returns bigint counts as strings inside jsonb; make them numbers. */
function numbers<T>(v: T): T {
  if (Array.isArray(v)) return v.map(numbers) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = numbers(x);
    return o as T;
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v) && v.length < 16) return Number(v) as T;
  return v;
}

function denied(err: unknown): never {
  const code =
    (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  if (code === '42501') throw new AppError('forbidden', 'Signature Tender staff only.');
  throw err;
}

const ts = (d: Date | null) => d?.toISOString() ?? null;
export const parseCurrency = (v: string | null | undefined) =>
  /^[A-Za-z]{3}$/.test(v ?? '') ? v!.toUpperCase() : 'USD';

export async function getRevenueOverview(
  db: Database,
  actor: ActorContext,
  p: Period,
  currency = 'USD',
): Promise<RevenueOverview> {
  try {
    const [r] = (await withActor(db, actor, (tx) =>
      tx.execute(sql`select st_admin_revenue_overview(${ts(p.from)}::timestamptz,
        ${ts(p.to)}::timestamptz, ${ts(p.cmpFrom)}::timestamptz, ${ts(p.cmpTo)}::timestamptz,
        ${p.bucket}, ${parseCurrency(currency)}) as o`),
    )) as unknown as { o: RevenueOverview }[];
    return numbers(r!.o);
  } catch (err) {
    denied(err);
  }
}

export const netOf = (k: Pick<RevenueKpi, 'gross' | 'refunds' | 'chargebacks'>) =>
  k.gross - k.refunds - k.chargebacks;

/** Money in minor units, for display. */
export function formatRevenue(cents: number, currency = 'USD', compact = false): string {
  const v = cents / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      notation: compact && Math.abs(v) >= 10_000 ? 'compact' : 'standard',
      maximumFractionDigits: compact && Math.abs(v) >= 10_000 ? 1 : 2,
    }).format(v);
  } catch {
    return `${currency} ${v.toFixed(2)}`;
  }
}

export type RevenueInsightTone = 'good' | 'info' | 'bad';
export interface RevenueInsight {
  id: string;
  metric: string;
  title: string;
  detail: string;
  direction: 'up' | 'down' | 'flat';
  change: string;
  tone: RevenueInsightTone;
  severity: 'low' | 'medium' | 'high';
  /** Which report supports it: a tab and optional filter. */
  tab: RevenueTab;
  filter?: Record<string, string>;
}

/**
 * Up to five insights from fixed rules, in a fixed priority order. A rule fires only when there
 * is a comparison period with a non-zero baseline (or, for rates, enough volume), so a quiet
 * period produces no insight rather than a misleading one.
 */
export function revenueInsights(o: RevenueOverview, periodLabel: string): RevenueInsight[] {
  const cur = o.kpi.cur;
  const cmp = o.kpi.cmp;
  const out: RevenueInsight[] = [];
  const money = (n: number) => formatRevenue(n, o.currency);
  const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;

  if (cmp) {
    const net = netOf(cur);
    const netCmp = netOf(cmp);
    const ch = pctChange(net, netCmp);
    if (ch != null && Math.abs(ch) >= 5) {
      out.push({
        id: 'net',
        metric: 'Net collected',
        title: ch > 0 ? `Net collections up ${pct(ch)}` : `Net collections down ${pct(ch)}`,
        detail: `${money(net)} vs. ${money(netCmp)} in the ${periodLabel.toLowerCase()} (${net >= netCmp ? '+' : ''}${money(net - netCmp)}).`,
        direction: ch > 0 ? 'up' : 'down',
        change: pct(ch),
        tone: ch > 0 ? 'good' : 'bad',
        severity: ch <= -25 ? 'high' : ch < 0 ? 'medium' : 'low',
        tab: 'analytics',
      });
    }
  }
  const subCh = pctChange(o.active_subs, o.active_subs_start);
  if (subCh != null && o.active_subs !== o.active_subs_start) {
    out.push({
      id: 'subs',
      metric: 'Active subscriptions',
      title: subCh > 0 ? 'Active subscriptions grew' : 'Active subscriptions fell',
      detail: `${o.active_subs} active now, ${o.active_subs_start} at the start of the period (${pct(subCh)}).`,
      direction: subCh > 0 ? 'up' : 'down',
      change: pct(subCh),
      tone: subCh > 0 ? 'good' : 'bad',
      severity: subCh <= -10 ? 'high' : subCh < 0 ? 'medium' : 'low',
      tab: 'subscriptions',
    });
  }
  if (cmp) {
    const st = pctChange(cur.studio_count, cmp.studio_count);
    if (st != null && Math.abs(st) >= 10 && Math.max(cur.studio_count, cmp.studio_count) >= 3) {
      out.push({
        id: 'studio',
        metric: 'Signature Studio purchases',
        title: st > 0 ? 'Signature Studio purchases rose' : 'Signature Studio purchases fell',
        detail: `${cur.studio_count} purchases vs. ${cmp.studio_count} in the ${periodLabel.toLowerCase()}.`,
        direction: st > 0 ? 'up' : 'down',
        change: pct(st),
        tone: st > 0 ? 'good' : 'info',
        severity: 'low',
        tab: 'transactions',
        filter: { category: 'signature_studio' },
      });
    }
    const pk = pctChange(cur.pack_count, cmp.pack_count);
    if (pk != null && Math.abs(pk) >= 10 && Math.max(cur.pack_count, cmp.pack_count) >= 3) {
      out.push({
        id: 'packs',
        metric: 'Credit package purchases',
        title: pk > 0 ? 'Credit package purchases rose' : 'Credit package purchases declined',
        detail: `${cur.pack_count} packages (${cur.credits_sold.toLocaleString('en-US')} credits) vs. ${cmp.pack_count}.`,
        direction: pk > 0 ? 'up' : 'down',
        change: pct(pk),
        tone: pk > 0 ? 'good' : 'info',
        severity: 'low',
        tab: 'credits',
      });
    }
    const rr = rate(cur.refunds, cur.gross);
    const rrCmp = rate(cmp.refunds, cmp.gross);
    if (rr != null && cur.refund_count >= 1 && (rrCmp == null ? rr >= 5 : rr - rrCmp >= 2)) {
      out.push({
        id: 'refunds',
        metric: 'Refund rate',
        title: 'Refund rate above baseline',
        detail: `${rr.toFixed(1)}% of gross collections refunded${rrCmp != null ? `, vs. ${rrCmp.toFixed(1)}% before` : ''} (${cur.refund_count} refunds, ${money(cur.refunds)}).`,
        direction: 'up',
        change: rrCmp != null ? `${(rr - rrCmp).toFixed(1)} pp` : `${rr.toFixed(1)}%`,
        tone: 'bad',
        severity: rr >= 10 ? 'high' : 'medium',
        tab: 'refunds',
      });
    }
    const fr = rate(cur.failed, cur.failed + cur.txn);
    const frCmp = rate(cmp.failed, cmp.failed + cmp.txn);
    if (fr != null && cur.failed >= 3 && frCmp != null && fr - frCmp >= 5) {
      out.push({
        id: 'failures',
        metric: 'Payment failure rate',
        title: 'Payment failures increased',
        detail: `${fr.toFixed(1)}% of payment attempts failed, vs. ${frCmp.toFixed(1)}% before (${cur.failed} failed).`,
        direction: 'up',
        change: `${(fr - frCmp).toFixed(1)} pp`,
        tone: 'bad',
        severity: fr >= 20 ? 'high' : 'medium',
        tab: 'transactions',
        filter: { status: 'failed' },
      });
    }
  }
  if (o.open_disputes.count > 0) {
    out.push({
      id: 'disputes',
      metric: 'Open disputes',
      title: `${o.open_disputes.count} open dispute${o.open_disputes.count === 1 ? '' : 's'}`,
      detail: `${money(o.open_disputes.amount)} is under dispute and may be withdrawn by the card network.`,
      direction: 'flat',
      change: String(o.open_disputes.count),
      tone: 'bad',
      severity: 'high',
      tab: 'refunds',
    });
  }
  const order: Record<RevenueInsightTone, number> = { bad: 0, good: 1, info: 2 };
  const sev = { high: 0, medium: 1, low: 2 };
  return out
    .sort((a, b) => sev[a.severity] - sev[b.severity] || order[a.tone] - order[b.tone])
    .slice(0, 5);
}
