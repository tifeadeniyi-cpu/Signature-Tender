import { sql } from 'drizzle-orm';
import { withActor, withBillingSystem, type Database, type ActorContext } from '@st/db';
import { AppError } from './errors';
import type { Period } from './period';
import { pageOf } from './admin-revenue';
import { formatMinor, minorUnitDigits } from './currency';

/**
 * Founder Admin, Sales & Usage Ledger. A read model over the records Signature Tender already
 * keeps (migration 0045): sales, refunds, disputes, credit ledger entries and service usage in
 * one chronological ledger. Nothing here writes financial history; corrections go through the
 * Transactions & Revenue money actions (refunds, credit adjustments), which are audited.
 *
 * Rules the numbers follow:
 * - Cash figures are per original currency. Different currencies are never added together; the
 *   consolidated figure is a USD reporting equivalent with its basis shown (see usdBasisLabel).
 * - A sale counts once, on its sale row. Credit grants and usage rows that share its reference
 *   carry credits, never money, so the ledger can be traced without double counting.
 * - Failed and pending payments are listed but never counted as sales.
 * - Promotional and referral credits are credits, never cash.
 * - Processing costs are founder-entered estimates (or verified vendor invoices), shown apart.
 */

export const LEDGER_TABS = ['all', 'sales', 'usage', 'credits', 'reconciliation'] as const;
export type LedgerTab = (typeof LEDGER_TABS)[number];
export const LEDGER_TAB_LABEL: Record<LedgerTab, string> = {
  all: 'All Transactions',
  sales: 'Sales & Payments',
  usage: 'Service Usage',
  credits: 'Credit Ledger',
  reconciliation: 'Reconciliation',
};
export const parseLedgerTab = (v: string | null | undefined): LedgerTab =>
  (LEDGER_TABS as readonly string[]).includes(v ?? '') ? (v as LedgerTab) : 'all';

/** Event types, grouped as the filter shows them. Labels match st_ledger_event_label(). */
export const LEDGER_EVENTS = {
  sales: [
    ['credit_package_purchase', 'Credit Package Purchase'],
    ['subscription_initial', 'Subscription Initial Payment'],
    ['subscription_renewal', 'Subscription Renewal'],
    ['signature_request_purchase', 'Signature Request Purchase'],
    ['self_signing_purchase', 'Self-Signing Purchase'],
    ['signature_studio_purchase', 'Signature Studio Purchase'],
    ['add_on_purchase', 'Add-On Purchase'],
    ['refund', 'Refund'],
    ['chargeback', 'Chargeback'],
    ['payment_failure', 'Payment Failure'],
    ['payment_pending', 'Payment Pending'],
  ],
  credits: [
    ['credit_purchase', 'Credit Purchase'],
    ['subscription_credit_grant', 'Subscription Credit Grant'],
    ['promotional_credit_grant', 'Promotional Credit Grant'],
    ['referral_reward', 'Referral Reward'],
    ['credit_redemption', 'Credit Redemption'],
    ['credit_refund', 'Credit Refund'],
    ['credit_expiration', 'Credit Expiration'],
    ['credit_adjustment', 'Credit Adjustment'],
    ['credit_reversal', 'Credit Reversal'],
  ],
  usage: [['service_usage', 'Service Usage']],
} as const;

/**
 * Things the spec lists that the product does not have yet. The page names them as "not tracked
 * yet" instead of showing zeros that look like real data.
 */
export const LEDGER_NOT_TRACKED = {
  events: ['Subscription Upgrade', 'Subscription Downgrade Adjustment', 'One-Time Document Tool Purchase', 'Payment Recovery'],
  services: ['PDF tools', 'OCR & Scan', 'AI tools'],
  credits: ['Signing Participation Reward', 'Credit Allocation', 'Credit Transfer'],
};

export const LEDGER_SERVICES = [
  ['signature_request', 'Send for signature'],
  ['self_signing', 'Sign it yourself'],
  ['signature_studio', 'Signature Studio'],
  ['credit_pack', 'Credit pack'],
  ['subscription', 'Subscription'],
  ['api', 'API'],
] as const;
export const CREDIT_BUCKETS = [
  ['purchased', 'Purchased credits'],
  ['allowance', 'Subscription credits'],
  ['referral', 'Promotional / referral credits'],
] as const;
export const COSTED_SERVICES = ['signature_request', 'self_signing', 'signature_studio', 'api'] as const;

type N = number;
export interface LedgerRow {
  id: string;
  kind: 'sale' | 'refund' | 'dispute' | 'credit' | 'usage';
  txn: string;
  reference: string;
  event: string;
  event_label: string;
  at: string;
  customer: string | null;
  email: string | null;
  org: string | null;
  org_id: string | null;
  service: string | null;
  service_label: string;
  item: string | null;
  method: string | null;
  currency: string | null;
  gross: N | null;
  tax: N | null;
  refund: N | null;
  fee: N | null;
  /** Stripe fees are in the settlement currency, which can differ from the sale's. */
  fee_currency: string | null;
  fee_known: boolean;
  net: N | null;
  usd: N | null;
  credits: N | null;
  bucket: string | null;
  before: N | null;
  after: N | null;
  status: string;
  source: string;
  doc: string | null;
  country: string | null;
  funding: string | null;
  idempotency: string | null;
  actor: string | null;
  note: string | null;
}
export interface LedgerCurrencyKpi {
  currency: string;
  gross: N;
  refunds: N;
  count: N;
}
export interface LedgerList {
  kpi: {
    by_currency: LedgerCurrencyKpi[];
    /** Stripe fees by settlement currency (fees are charged in the currency Stripe settles in). */
    fees: { currency: string; fees: N }[];
    /** Paid purchases whose fee Stripe has not reported yet. */
    fees_missing: N;
    usd: { gross: N; refunds: N; missing_rates: N };
    successful: N;
    failed: N;
    pending: N;
    credits_sold: N;
    credits_granted_plan: N;
    credits_promotional: N;
    credits_redeemed: N;
    credits_expired: N;
    outstanding: Record<string, N> | null;
    services_executed: N;
    service_cost: { micros: N | null; verified: boolean; priced_ops: N } | null;
  };
  counts: Record<LedgerTab, N>;
  facets: { currencies: string[]; countries: string[]; orgs: { id: string; name: string }[]; methods: string[] };
  total: N;
  rows: LedgerRow[];
}
export interface LedgerFilter {
  q?: string;
  event?: string;
  service?: string;
  currency?: string;
  country?: string;
  status?: string;
  provider?: string;
  method?: string;
  org?: string;
  customer?: string;
  doc?: string;
  credit?: string;
  ref?: string;
  sort?: string;
  page?: string;
  size?: string;
}
export const LEDGER_FILTER_KEYS = [
  'q',
  'event',
  'service',
  'currency',
  'country',
  'status',
  'provider',
  'method',
  'org',
  'customer',
  'doc',
  'credit',
  'ref',
  'sort',
] as const;

/** Postgres returns bigint values as strings inside jsonb; make them numbers. */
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
  if (code === '42501') throw new AppError('forbidden', 'Your admin role does not allow this.');
  if (code === '22023') throw new AppError('invalid', 'Check the values and give a reason (a few words).');
  throw err;
}
async function call<T>(db: Database, actor: ActorContext, q: ReturnType<typeof sql>): Promise<T> {
  try {
    const [r] = (await withActor(db, actor, (tx) => tx.execute(q))) as unknown as { o: T }[];
    return numbers(r!.o);
  } catch (err) {
    denied(err);
  }
}
const ts = (d: Date) => d.toISOString();
const clean = (v: unknown, max = 120) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

/** Only known filter keys, trimmed, so the URL can't smuggle anything else into the query. */
export function ledgerFilterJson(f: LedgerFilter): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of LEDGER_FILTER_KEYS) {
    if (k === 'sort') continue;
    const v = clean(f[k], k === 'q' ? 120 : 64);
    if (v) out[k] = v;
  }
  return out;
}

export async function listLedger(
  db: Database,
  actor: ActorContext,
  tab: LedgerTab,
  p: Pick<Period, 'from' | 'to'>,
  f: LedgerFilter,
): Promise<LedgerList> {
  const { size, offset } = pageOf(f.page, f.size);
  const sort = ['oldest', 'amount', 'credits'].includes(f.sort ?? '') ? f.sort! : 'newest';
  return call<LedgerList>(
    db,
    actor,
    sql`select st_admin_ledger(${tab === 'reconciliation' ? 'all' : tab}, ${ts(p.from)}::timestamptz,
      ${ts(p.to)}::timestamptz, ${JSON.stringify(ledgerFilterJson(f))}::jsonb, ${sort}, ${size}, ${offset}) as o`,
  );
}

export interface UsdEquivalent {
  usd_cents: N | null;
  basis: 'original' | 'stripe_settlement' | 'fx_rate' | 'unavailable';
  rate: number | string | null;
  rate_at: string | null;
  rate_source: string | null;
}
export interface LedgerEntry {
  id: string;
  kind: LedgerRow['kind'];
  txn: string;
  reference: string;
  event: string;
  event_label: string;
  at: string;
  status: string;
  customer: string | null;
  email: string | null;
  org: string | null;
  org_id: string | null;
  org_ref: string | null;
  service: string;
  item: string | null;
  sale_id: string | null;
  source: string;
  source_id: string;
  payment: {
    currency: string;
    gross: N;
    refund: N;
    fee: N | null;
    fee_known: boolean;
    net: N | null;
    tax: null;
    method: string | null;
    provider: string;
    country: string | null;
    settle_currency: string | null;
    settled: N | null;
    usd: UsdEquivalent | null;
  } | null;
  price_version: {
    id: string;
    product: string;
    scope: string;
    country: string | null;
    currency: string;
    amount: N;
    credits: N | null;
    effective_start: string | null;
    status: string;
  } | null;
  usage: {
    request: string;
    document: string;
    status: string;
    started: string;
    sent: string | null;
    completed: string | null;
    files: N;
    pages: N | null;
    recipients: N;
    funding: 'credit' | 'paid' | 'complimentary';
    credits_quoted: N;
    credits_reserved: N;
    credits_refunded: N;
    hold: string | null;
    bucket: string | null;
    cost: { micros: N | null; basis: string } | null;
  } | null;
  credit: {
    wallet: string;
    bucket: string;
    delta: N;
    before: N;
    after: N;
    idempotency: string;
    actor: string;
    reason: string | null;
    policy: string | null;
  } | null;
  related: {
    id: string;
    kind: string;
    txn: string;
    event_label: string;
    at: string;
    currency: string | null;
    gross: N | null;
    refund: N | null;
    credits: N | null;
    status: string;
  }[];
  workspace_balance: Record<string, N> | null;
  reconciliation: { title: string; status: string; severity: string; at: string; resolved_at: string | null; note: string | null }[];
  audit: { at: string; action: string; reason: string; by: string | null }[];
}
export async function getLedgerEntry(db: Database, actor: ActorContext, id: string) {
  if (!/^(sale|refund|dispute|credit|usage):[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  return call<LedgerEntry | null>(db, actor, sql`select st_admin_ledger_entry(${id}) as o`);
}

export interface DailyClosing {
  day: string;
  timezone: string;
  closed: boolean;
  received: { currency: string; gross: N; count: N }[];
  refunds: { currency: string; amount: N; count: N }[];
  usd_received: N | null;
  payments: N;
  failed: N;
  credits_sold: N;
  credits_used: N;
  credits_promotional: N;
  services: N;
  by_service: { service: string; count: N }[];
  open_exceptions: N;
  open_exceptions_today: N;
  pending_payments: N;
  last_reconciliation: { at: string; exceptions: N } | null;
}
export const parseDay = (v: string | null | undefined, fallback = new Date()) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
    ? v!
    : fallback.toISOString().slice(0, 10);
export async function getDailyClosing(db: Database, actor: ActorContext, day: string) {
  return call<DailyClosing>(db, actor, sql`select st_admin_ledger_closing(${parseDay(day)}::date) as o`);
}

export interface LedgerProfit {
  by_currency: { currency: string; gross: N; refunds: N; net_sales: N; usd_gross: N | null; usd_refunds: N | null }[];
  settlement: { currency: string; settled: N; fees: N; refunds: N; net_cash: N; unknown: N }[];
  by_service: {
    service: string;
    label: string;
    usd_gross: N | null;
    usd_refunds: N | null;
    usd_fees: N | null;
    operations: N;
    cost_micros: N | null;
    cost_basis: 'estimate' | 'vendor_invoice' | null;
  }[];
  by_country: { country: string; usd_gross: N | null; payments: N }[];
  usd_missing: N;
  cost_estimates: CostEstimate[];
  prepaid: Record<string, N> | null;
  payouts: { currency: string; amount: N; count: N }[];
}
export async function getLedgerProfit(db: Database, actor: ActorContext, p: Pick<Period, 'from' | 'to'>) {
  return call<LedgerProfit>(
    db,
    actor,
    sql`select st_admin_ledger_profit(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz) as o`,
  );
}

export const RECON_STATUSES = ['matched', 'pending', 'exception', 'resolved'] as const;
export interface LedgerRecon {
  summary: Record<(typeof RECON_STATUSES)[number], N>;
  total: N;
  rows: {
    id: string;
    txn: string;
    at: string;
    product: string;
    currency: string;
    amount: N;
    charged: N | null;
    credits_bought: N | null;
    credits_granted: N | null;
    status: string;
    recon: (typeof RECON_STATUSES)[number];
    why: string | null;
  }[];
  queue: {
    id: string;
    kind: string;
    severity: string;
    title: string;
    detail: string | null;
    status: string;
    ref: string | null;
    sale: string | null;
    at: string;
  }[];
  payouts: { id: string; amount: N; currency: string; status: string; arrival: string | null; method: string | null; failure: string | null }[];
  net_settled: { currency: string; net: N }[];
  last_run: { at: string | null; checked: N; exceptions: N; details: Record<string, unknown> } | null;
}
export async function getLedgerRecon(
  db: Database,
  actor: ActorContext,
  p: Pick<Period, 'from' | 'to'>,
  f: { status?: string; page?: string; size?: string },
) {
  const { size, offset } = pageOf(f.page, f.size);
  const status = (RECON_STATUSES as readonly string[]).includes(f.status ?? '') ? f.status! : '';
  return call<LedgerRecon>(
    db,
    actor,
    sql`select st_admin_ledger_recon(${ts(p.from)}::timestamptz, ${ts(p.to)}::timestamptz, ${status}, ${size}, ${offset}) as o`,
  );
}

export interface CostEstimate {
  service: string;
  unit: 'operation' | 'page';
  micros: N;
  basis: 'estimate' | 'vendor_invoice';
  effective_from: string;
  note: string;
  by: string | null;
  at: string;
}
export interface LedgerThresholds {
  large_purchase_usd: number;
  daily_volume_multiple: number;
  repeated_failures: number;
  refund_rate_pct: number;
  promo_credits_per_day: number;
  adjustment_credits: number;
  unit_cost_usd: number;
  negative_margin: boolean;
}
export interface LedgerSettings {
  thresholds: LedgerThresholds;
  costs: CostEstimate[];
  can_manage: boolean;
}
export async function getLedgerSettings(db: Database, actor: ActorContext) {
  return call<LedgerSettings>(db, actor, sql`select st_admin_ledger_settings() as o`);
}

/** Adds a cost estimate (never edits one). Dollars as typed, stored as micro-dollars. */
export async function addServiceCost(
  db: Database,
  actor: ActorContext,
  input: { service: string; unit: string; usd: string; basis: string; from?: string; note: string },
) {
  if (!(COSTED_SERVICES as readonly string[]).includes(input.service))
    throw new AppError('invalid', 'Pick a service.');
  if (!['operation', 'page'].includes(input.unit)) throw new AppError('invalid', 'Pick a unit.');
  if (!['estimate', 'vendor_invoice'].includes(input.basis)) throw new AppError('invalid', 'Pick a basis.');
  const usd = Number(input.usd);
  if (!Number.isFinite(usd) || usd < 0 || usd > 1000) throw new AppError('invalid', 'Enter a cost between $0 and $1,000.');
  const from = input.from && !Number.isNaN(Date.parse(input.from)) ? new Date(input.from) : null;
  const note = (input.note ?? '').trim().replace(/\s+/g, ' ').slice(0, 500);
  if (note.length < 5) throw new AppError('invalid', 'Say where the figure comes from (a few words).');
  await call(
    db,
    actor,
    sql`select st_admin_ledger_add_cost(${input.service}, ${input.unit}, ${Math.round(usd * 1e6)}::bigint,
      ${input.basis}, ${from ? from.toISOString() : null}::timestamptz, ${note}) as o`,
  );
}

export async function setLedgerThresholds(
  db: Database,
  actor: ActorContext,
  values: Partial<Record<keyof LedgerThresholds, string | boolean>>,
  reason: string,
) {
  const out: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(values)) {
    if (k === 'negative_margin') out[k] = v === true || v === 'on' || v === 'true';
    else if (v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0) out[k] = Number(v);
  }
  const r = (reason ?? '').trim().replace(/\s+/g, ' ').slice(0, 500);
  if (r.length < 5) throw new AppError('invalid', 'Give a reason (a few words).');
  await call(db, actor, sql`select st_admin_ledger_set_thresholds(${JSON.stringify(out)}::jsonb, ${r}) as o`);
}

export interface SavedView {
  id: string;
  name: string;
  params: Record<string, string>;
}
export async function ledgerSavedViews(
  db: Database,
  actor: ActorContext,
  op: 'list' | 'save' | 'delete' = 'list',
  input: { name?: string; params?: Record<string, string>; id?: string } = {},
) {
  const name = (input.name ?? '').trim().slice(0, 60);
  if (op === 'save' && !name) throw new AppError('invalid', 'Name the view.');
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.params ?? {}))
    if (['tab', 'range', 'from', 'to', 'size', ...LEDGER_FILTER_KEYS].includes(k) && typeof v === 'string')
      params[k] = v.slice(0, 120);
  const id = input.id && /^[0-9a-f-]{36}$/i.test(input.id) ? input.id : null;
  return call<SavedView[]>(
    db,
    actor,
    sql`select st_admin_ledger_views(${op}, ${name}, ${JSON.stringify(params)}::jsonb, ${id}::uuid) as o`,
  );
}

/** Ledger checks (duplicates, missing charges, thresholds), after the revenue reconciliation. */
export async function runLedgerChecks(db: Database, staffUserId: string | null): Promise<number> {
  const q = sql`select st_ledger_checks() as o`;
  if (!staffUserId)
    return withBillingSystem(db, async (tx) => {
      const [r] = (await tx.execute(q)) as unknown as { o: number }[];
      return Number(r?.o ?? 0);
    });
  return call<number>(db, { userId: staffUserId }, q);
}

/** Payout facts from a verified Stripe payout event. Keyed by Stripe's id, so retries are safe. */
export interface PayoutFacts {
  id: string;
  amount: number;
  currency: string;
  status: string;
  method: string | null;
  automatic: boolean;
  arrivalDate: Date | null;
  failureCode: string | null;
  balanceTransaction: string | null;
  livemode: boolean;
  created: Date;
}
export async function recordPayout(db: Database, f: PayoutFacts) {
  await withBillingSystem(db, (tx) =>
    tx.execute(sql`select st_record_payout(${JSON.stringify({
      id: f.id,
      amount: f.amount,
      currency: f.currency,
      status: f.status,
      method: f.method,
      automatic: f.automatic,
      arrival_date: f.arrivalDate?.toISOString() ?? null,
      failure_code: f.failureCode,
      balance_transaction: f.balanceTransaction,
      livemode: f.livemode,
      created: f.created.toISOString(),
    })}::jsonb)`),
  );
}

// ---------------------------------------------------------------------------------------------
// Display helpers (pure).

/** Money in minor units of its own currency, signed, with that currency's own decimals. */
export function formatLedgerMoney(amount: number | null | undefined, currency: string | null | undefined, signed = false): string {
  if (amount == null || !currency || !/^[A-Za-z]{3}$/.test(currency)) return '—';
  const s = formatMinor(Math.abs(amount), currency);
  if (amount < 0) return `−${s}`;
  return signed && amount > 0 ? `+${s}` : s;
}
export const formatCredits = (n: number | null | undefined) =>
  n == null || n === 0 ? '—' : `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('en-US')}`;
export const formatMicros = (m: number | null | undefined) =>
  m == null ? '—' : `$${(m / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

export const USD_BASIS_LABEL: Record<UsdEquivalent['basis'], string> = {
  original: 'Paid in USD',
  stripe_settlement: "Stripe's settlement exchange rate",
  fx_rate: 'Approved rate from Global Pricing (estimate)',
  unavailable: 'No exchange rate recorded',
};

/** Escapes a CSV cell and defuses spreadsheet formulas (=, +, -, @, tab, CR at the start). */
export function ledgerCsvCell(v: unknown): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const xmlEsc = (s: string) =>
  s
    // Characters XML 1.0 can't hold.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/**
 * A minimal one-sheet XLSX workbook. Plain decimal numbers become number cells so they can be
 * summed; everything else is an inline string (never a formula), so a cell such as "=1+1" can't
 * run in Excel.
 */
export async function ledgerXlsx(rows: string[][], sheet = 'Ledger'): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip');
  const body = rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = `${colName(ci)}${ri + 1}`;
          if (/^-?\d{1,15}(\.\d{1,6})?$/.test(v)) return `<c r="${ref}"><v>${v}</v></c>`;
          if (!v) return '';
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join('');
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(sheet.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** Major units as a plain decimal (the currency's own decimals), for spreadsheets. */
export function minorToDecimal(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount == null || !currency || !/^[A-Za-z]{3}$/.test(currency)) return '';
  const d = minorUnitDigits(currency);
  return (amount / 10 ** d).toFixed(d);
}
