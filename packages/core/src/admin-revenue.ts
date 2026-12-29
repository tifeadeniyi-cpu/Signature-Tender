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

// ---------------------------------------------------------------------------------------------
// Detail tabs

async function callJson<T>(db: Database, actor: ActorContext, q: ReturnType<typeof sql>): Promise<T> {
  try {
    const [r] = (await withActor(db, actor, (tx) => tx.execute(q))) as unknown as { o: T }[];
    return numbers(r!.o);
  } catch (err) {
    denied(err);
  }
}

const text = (v: unknown, max = 120) =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const int = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== '' && v != null ? Math.round(n) : null;
};
export const PAGE_SIZES = [25, 50, 100] as const;
export function pageOf(v: unknown, size: unknown) {
  const s = PAGE_SIZES.includes(Number(size) as 25) ? Number(size) : 25;
  const page = Math.min(Math.max(int(v) ?? 1, 1), 10_000);
  return { page, size: s, offset: (page - 1) * s };
}
const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export interface TxnRow {
  id: string;
  ref: string;
  at: string;
  account: string | null;
  org: string | null;
  product: string;
  category: RevenueCategory;
  gross: N;
  fees: N | null;
  refunds: N;
  net: N;
  fee_known: boolean;
  currency: string;
  status: string;
  provider: string;
  method: string | null;
}
export interface TxnList {
  kpi: { total: N; successful: N; paid_any: N; failed: N; pending: N; refunded: N; disputed: N };
  total: N;
  currencies: string[];
  methods: string[];
  rows: TxnRow[];
}
export interface TxnFilter {
  q?: string;
  status?: string;
  category?: string;
  currency?: string;
  method?: string;
  /** Major units (dollars) as typed in the filter. */
  min?: string;
  max?: string;
  sort?: string;
  page?: string;
  size?: string;
}
export async function listRevenueTransactions(db: Database, actor: ActorContext, p: Period, f: TxnFilter) {
  const { size, offset } = pageOf(f.page, f.size);
  const cents = (v: unknown) => {
    const n = Number(v);
    return v !== '' && v != null && Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  return callJson<TxnList>(
    db,
    actor,
    sql`select st_admin_revenue_transactions(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz,
      ${text(f.q)}, ${text(f.status, 32)}, ${text(f.category, 32)}, ${text(f.currency, 3)},
      ${text(f.method, 32)}, ${cents(f.min)}::int, ${cents(f.max)}::int, ${text(f.sort, 16)},
      ${size}, ${offset}) as o`,
  );
}

export interface TxnDetail {
  id: string;
  ref: string;
  source: 'payment' | 'studio';
  type: string;
  product: string;
  category: RevenueCategory;
  amount: N;
  refunded: N;
  currency: string;
  status: string;
  paid: boolean;
  created_at: string;
  paid_at: string | null;
  account: string | null;
  org: string | null;
  workspace_id: string | null;
  provider: string;
  payment_intent: string | null;
  invoice: string | null;
  checkout_session: string | null;
  charges: {
    id: string;
    status: string;
    amount: N;
    refunded: N;
    currency: string;
    method: string | null;
    brand: string | null;
    last4: string | null;
    fee: N | null;
    net: N | null;
    settlement_currency: string | null;
    available_on: string | null;
    balance_transaction: string | null;
    receipt_url: string | null;
    failure: string | null;
    livemode: boolean;
    at: string;
  }[];
  invoice_record: {
    number: string | null;
    status: string;
    hosted_url: string | null;
    billing_reason: string | null;
    period_start: string | null;
    period_end: string | null;
  } | null;
  related: {
    subscription: string | null;
    plan: string | null;
    credit_ledger: { ref: string; type: string; quantity: N; at: string }[];
    studio_purchase: string | null;
    studio_design: string | null;
    entitlement: string | null;
    document_purchase: string | null;
    invoice: string | null;
  };
  refunds: {
    ref: string;
    stripe_id: string | null;
    amount: N;
    currency: string;
    status: string;
    reason: string | null;
    origin: string;
    requested_at: string;
    processed_at: string | null;
    by: string | null;
  }[];
  disputes: {
    id: string;
    amount: N;
    currency: string;
    reason: string | null;
    status: string;
    due_by: string | null;
    opened_at: string;
    closed_at: string | null;
  }[];
  activity: { at: string; event: string; detail: string | null }[];
}
export async function getRevenueTransaction(db: Database, actor: ActorContext, id: string) {
  if (!isUuid(id)) return null;
  return callJson<TxnDetail | null>(db, actor, sql`select st_admin_revenue_transaction(${id}::uuid) as o`);
}

export interface SubRow {
  ref: string;
  sid: string;
  org: string;
  workspace_id: string;
  plan: string | null;
  plan_code: string | null;
  frequency: string;
  amount: N | null;
  currency: string;
  status: string;
  cancel_at_period_end: boolean;
  started_at: string | null;
  backfilled: boolean;
  next_renewal: string | null;
  cancelled_at: string | null;
}
export interface SubList {
  kpi: {
    active: N;
    past_due: N;
    trialing: N;
    cancelling: N;
    cancelled: N;
    mrr: N;
    active_start: N;
    renewals_ok: N;
    renewals_failed: N;
    trials_supported: boolean;
  };
  plans: { code: string; name: string }[];
  total: N;
  rows: SubRow[];
}
export async function listRevenueSubscriptions(
  db: Database,
  actor: ActorContext,
  p: Period,
  f: { q?: string; status?: string; plan?: string; page?: string; size?: string },
) {
  const { size, offset } = pageOf(f.page, f.size);
  return callJson<SubList>(
    db,
    actor,
    sql`select st_admin_revenue_subscriptions(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz,
      ${text(f.q)}, ${text(f.status, 32)}, ${text(f.plan, 64)}, ${size}, ${offset}) as o`,
  );
}

export interface SubDetail {
  ref: string;
  sid: string;
  org: string;
  workspace_id: string;
  current: {
    plan_code: string;
    plan: string | null;
    status: string | null;
    period_start: string | null;
    period_end: string | null;
    cancel_at_period_end: boolean;
    monthly_price_cents: N | null;
    included_requests: N | null;
    overage_price_cents: N | null;
    currency: string | null;
  } | null;
  allowance_balance: N;
  billing: { ref: string; id: string; at: string; amount: N; refunded: N; currency: string; status: string; plan: string | null }[];
  invoices: {
    number: string | null;
    status: string;
    reason: string | null;
    due: N;
    paid: N;
    currency: string;
    issued_at: string;
    period_start: string | null;
    period_end: string | null;
    hosted_url: string | null;
  }[];
  events: {
    at: string;
    event: string;
    from_plan: string | null;
    to_plan: string | null;
    from_status: string | null;
    to_status: string | null;
    backfilled: boolean;
  }[];
  audit: { at: string; action: string; by: string | null; details: Record<string, unknown> }[];
}
export async function getRevenueSubscription(db: Database, actor: ActorContext, sid: string) {
  if (!/^sub_[A-Za-z0-9_]{3,250}$/.test(sid)) return null;
  return callJson<SubDetail | null>(db, actor, sql`select st_admin_revenue_subscription(${sid}) as o`);
}

export const CREDIT_TYPES = [
  'purchase',
  'redemption',
  'redemption_returned',
  'plan_allowance',
  'referral_reward',
  'promotional_grant',
  'admin_grant',
  'admin_deduction',
  'expiration',
  'refund_reversal',
  'correction',
] as const;
export const CREDIT_TYPE_LABEL: Record<string, string> = {
  purchase: 'Purchase',
  redemption: 'Redemption',
  redemption_returned: 'Redemption returned',
  plan_allowance: 'Plan allowance',
  referral_reward: 'Referral Reward',
  promotional_grant: 'Promotional Grant',
  admin_grant: 'Administrative Grant',
  admin_deduction: 'Administrative Deduction',
  expiration: 'Expiration',
  refund_reversal: 'Refund Reversal',
  correction: 'Correction',
};
export interface CreditList {
  kpi: {
    purchased: N;
    allowance: N;
    promotional: N;
    referral: N;
    admin_granted: N;
    admin_deducted: N;
    redeemed: N;
    expired: N;
    refunded: N;
    outstanding: N;
    outstanding_by_bucket: Record<string, N>;
    cents_per_credit: N | null;
    liability_cents: N | null;
  };
  total: N;
  rows: {
    ref: string;
    at: string;
    org: string;
    type: string;
    bucket: string;
    quantity: N;
    balance_after: N;
    transaction: string | null;
    payment_id: string | null;
    reason: string | null;
    by: string | null;
    status: string;
  }[];
}
export async function listRevenueCredits(
  db: Database,
  actor: ActorContext,
  p: Period,
  f: { q?: string; type?: string; page?: string; size?: string },
) {
  const { size, offset } = pageOf(f.page, f.size);
  return callJson<CreditList>(
    db,
    actor,
    sql`select st_admin_revenue_credits(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz,
      ${text(f.q)}, ${text(f.type, 32)}, ${size}, ${offset}) as o`,
  );
}

export interface RefundList {
  kpi: {
    refunds: N;
    refunded_amount: N;
    refunds_pending: N;
    open_disputes: N;
    disputed_amount: N;
    disputes_opened: N;
    won: N;
    lost: N;
    paid_count: N;
    paid_gross: N;
  };
  refunds_total: N;
  refunds: {
    ref: string;
    recorded: boolean;
    transaction: string;
    sale_id: string;
    account: string | null;
    amount: N;
    currency: string;
    reason: string | null;
    origin: string | null;
    status: string;
    requested_at: string;
    processed_at: string | null;
    by: string | null;
  }[];
  disputes: {
    id: string;
    transaction: string;
    sale_id: string;
    provider: string;
    amount: N;
    currency: string;
    reason: string | null;
    due_by: string | null;
    status: string;
    outcome: 'open' | 'won' | 'lost';
    evidence_submitted: boolean;
    owner: string | null;
    opened_at: string;
    closed_at: string | null;
  }[];
}
export async function listRevenueRefunds(
  db: Database,
  actor: ActorContext,
  p: Period,
  f: { q?: string; status?: string; page?: string; size?: string },
) {
  const { size, offset } = pageOf(f.page, f.size);
  return callJson<RefundList>(
    db,
    actor,
    sql`select st_admin_revenue_refunds(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz,
      ${text(f.q)}, ${text(f.status, 32)}, ${size}, ${offset}) as o`,
  );
}

export interface AnalyticsWindow {
  gross: N;
  refunds: N;
  chargebacks: N;
  paid_count: N;
  paid_count_cur: N;
  failed: N;
  paying_accounts: N;
  paying_orgs: N;
  org_gross: N;
  repeat_accounts: N;
  fees: N;
  fee_count: N;
  pack_purchases: N;
  pack_buyers: N;
}
export interface RevenueAnalytics {
  currency: string;
  m: { cur: AnalyticsWindow; cmp?: AnalyticsWindow };
  mrr: N;
  subs_start: N;
  subs_retained: N;
  studio_buyers: N;
  studio_repeat_buyers: N;
  series: {
    start: string;
    gross: N;
    recurring: N;
    one_time: N;
    refunds: N;
    chargebacks: N;
    net: N;
    refund_count: N;
    disputes_opened: N;
    ok: N;
    failed: N;
  }[];
  services: { category: RevenueCategory; gross: N; net: N }[];
  plans: { code: string; name: string; subscribers: N; net: N }[];
  account_types: { type: 'subscriber' | 'pay_as_you_go' | 'individual'; gross: N; net: N; accounts: N }[];
}
export async function getRevenueAnalytics(db: Database, actor: ActorContext, p: Period, currency = 'USD') {
  return callJson<RevenueAnalytics>(
    db,
    actor,
    sql`select st_admin_revenue_analytics(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz,
      ${ts(p.cmpFrom)}::timestamptz, ${ts(p.cmpTo)}::timestamptz, ${p.bucket}, ${parseCurrency(currency)}) as o`,
  );
}

/** Escapes a CSV cell and defuses spreadsheet formulas (=, +, -, @, tab, CR at the start). */
export function revenueCsvCell(v: unknown): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
