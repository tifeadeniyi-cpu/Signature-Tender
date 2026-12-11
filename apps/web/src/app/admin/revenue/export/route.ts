import {
  CATEGORY_LABEL,
  CREDIT_TYPE_LABEL,
  getRevenueAnalytics,
  getRevenueOverview,
  listRevenueCredits,
  listRevenueRefunds,
  listRevenueSubscriptions,
  listRevenueTransactions,
  netOf,
  parseCurrency,
  parseRevenueTab,
  recordAdminExport,
  resolvePeriod,
  revenueCsvCell,
  type Period,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { withBucket } from '../params';

export const dynamic = 'force-dynamic';

/** Detail exports stop here; a larger export should use a narrower date range. */
const MAX_ROWS = 10_000;
const PAGE = 100;

const DETAIL = new Set(['transactions', 'subscriptions', 'credits', 'refunds']);
/** Money as a plain decimal in major units, so spreadsheets can add it up. */
const amt = (cents: number | null | undefined) => (cents == null ? '' : (cents / 100).toFixed(2));
const day = (d: Date) => d.toISOString().slice(0, 10);

async function allPages<T>(load: (page: number) => Promise<{ rows: T[]; total: number }>) {
  const out: T[] = [];
  for (let page = 1; out.length < MAX_ROWS; page++) {
    const r = await load(page);
    out.push(...r.rows);
    if (r.rows.length < PAGE || out.length >= r.total) break;
  }
  return out.slice(0, MAX_ROWS);
}

function header(title: string, p: Period, currency: string): string[][] {
  return [
    [`Signature Tender: ${title}`],
    ['Period (UTC)', `${day(p.from)} to ${day(new Date(p.to.getTime() - 1))}`],
    ['Currency', currency],
    ['Generated', new Date().toISOString()],
    ['Basis', 'Cash collected (not recognized revenue). Amounts in major units.'],
    [],
  ];
}

/**
 * Transactions & Revenue export as CSV. "Excel" is the same CSV with an Excel-friendly name;
 * PDF is the browser's print of the page. Authorized on the server with the viewer's role:
 * record-level tabs need revenue.view, the rest revenue.aggregates. Rows carry opaque references
 * only (no names, emails, card numbers or document titles), every export is written to the
 * audit log, and each cell is escaped against spreadsheet formula injection.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = Object.fromEntries(url.searchParams);
  const tab = parseRevenueTab(q.tab);
  const scope = q.scope === 'trend' ? 'trend' : 'tab';
  const { user } = await requireAdmin(
    DETAIL.has(tab) && scope !== 'trend' ? 'revenue.view' : 'revenue.aggregates',
    `revenue_${tab}_export`,
  );
  const actor = { userId: user.id };
  const p = withBucket(resolvePeriod(q), q.bucket);
  const currency = parseCurrency(q.currency);
  const d = db();
  let name: string = tab;
  let rows: string[][];

  if (scope === 'trend' || tab === 'overview') {
    const o = await getRevenueOverview(d, actor, p, currency);
    const series = [
      ['Interval start', 'Gross', 'Refunds', 'Chargebacks', 'Net', 'Successful payments', 'Refunded payments', 'Failed payments', ...(o.kpi.cmp ? ['Comparison net'] : [])],
      ...o.series.map((s) => [s.start.slice(0, 10), amt(s.gross), amt(s.refunds), amt(s.chargebacks), amt(s.net), String(s.txn), String(s.refunded_txn), String(s.failed_txn), ...(o.kpi.cmp ? [amt(s.cmp_net)] : [])]),
    ];
    if (scope === 'trend') {
      name = 'revenue-trend';
      rows = [...header('Revenue trend', p, o.currency), ...series];
    } else {
      const k = o.kpi.cur;
      const c = o.kpi.cmp;
      const kpi = (label: string, cur: string, cmp?: string) => [label, cur, ...(c ? [cmp ?? ''] : [])];
      rows = [
        ...header('Transactions & Revenue overview', p, o.currency),
        ['Metric', 'Selected period', ...(c ? ['Comparison period'] : [])],
        kpi('Gross collections', amt(k.gross), c && amt(c.gross)),
        kpi('Refunds', amt(k.refunds), c && amt(c.refunds)),
        kpi('Chargebacks (disputes lost)', amt(k.chargebacks), c && amt(c.chargebacks)),
        kpi('Net collections', amt(netOf(k)), c && amt(netOf(c))),
        kpi('Successful payments', String(k.txn), c && String(c.txn)),
        kpi('Failed payments', String(k.failed), c && String(c.failed)),
        kpi('Refunds completed', String(k.refund_count), c && String(c.refund_count)),
        kpi('Disputes opened', String(k.disputes_opened), c && String(c.disputes_opened)),
        kpi('Credits sold', String(k.credits_sold), c && String(c.credits_sold)),
        kpi('Subscriptions started', String(k.subs_started), c && String(c.subs_started)),
        kpi('Subscriptions ended', String(k.subs_ended), c && String(c.subs_ended)),
        ['Active subscriptions now', String(o.active_subs)],
        ['Open disputes now', String(o.open_disputes.count), amt(o.open_disputes.amount)],
        [],
        ['Revenue by service', 'Payments', 'Gross', 'Refunds', 'Chargebacks', 'Net'],
        ...o.services.map((s) => [CATEGORY_LABEL[s.category], String(s.count), amt(s.gross), amt(s.refunds), amt(s.chargebacks), amt(s.net)]),
        [],
        ['Revenue by plan', 'Active subscribers', 'Gross', 'Refunds', 'Net'],
        ...o.plans.map((x) => [x.name, String(x.subscribers), amt(x.gross), amt(x.refunds), amt(x.net)]),
        [],
        ...series,
      ];
    }
  } else if (tab === 'transactions') {
    const f = { q: q.q, status: q.status, category: q.category, currency: q.currency, method: q.method, min: q.min, max: q.max, sort: q.sort };
    const all = await allPages((page) => listRevenueTransactions(d, actor, p, { ...f, page: String(page), size: String(PAGE) }));
    rows = [
      ...header('Transactions', p, currency),
      ['Transaction reference', 'Date/time (UTC)', 'Account reference', 'Organization reference', 'Product', 'Category', 'Gross', 'Fees', 'Refunds', 'Net', 'Currency', 'Status', 'Provider', 'Payment method'],
      ...all.map((r) => [r.ref, r.at, r.account ?? '', r.org ?? '', r.product, CATEGORY_LABEL[r.category], amt(r.gross), r.fee_known ? amt(r.fees) : 'not reported', amt(r.refunds), amt(r.net), r.currency, r.status, r.provider, r.method ?? '']),
    ];
  } else if (tab === 'subscriptions') {
    const all = await allPages((page) => listRevenueSubscriptions(d, actor, p, { q: q.q, status: q.status, plan: q.plan, page: String(page), size: String(PAGE) }));
    rows = [
      ...header('Subscriptions', p, currency),
      ['Subscription reference', 'Organization reference', 'Plan', 'Billing frequency', 'Amount', 'Currency', 'Status', 'Cancels at period end', 'Start date', 'Next renewal', 'Cancellation date'],
      ...all.map((r) => [r.ref, r.org, r.plan ?? '', r.frequency, amt(r.amount), r.currency, r.status, r.cancel_at_period_end ? 'yes' : 'no', r.started_at?.slice(0, 10) ?? '', r.next_renewal?.slice(0, 10) ?? '', r.cancelled_at?.slice(0, 10) ?? '']),
    ];
  } else if (tab === 'credits') {
    const all = await allPages((page) => listRevenueCredits(d, actor, p, { q: q.q, type: q.type, page: String(page), size: String(PAGE) }));
    rows = [
      ...header('Credit ledger', p, currency),
      ['Ledger reference', 'Date/time (UTC)', 'Organization reference', 'Entry type', 'Credit type', 'Quantity', 'Balance after', 'Related transaction', 'Reason', 'Performed by'],
      ...all.map((r) => [r.ref, r.at, r.org, CREDIT_TYPE_LABEL[r.type] ?? r.type, r.bucket, String(r.quantity), String(r.balance_after), r.transaction ?? '', r.reason ?? '', r.by ?? 'System']),
    ];
  } else if (tab === 'refunds') {
    const first = await listRevenueRefunds(d, actor, p, { q: q.q, status: q.status, page: '1', size: String(PAGE) });
    const all = await allPages(async (page) => {
      const r = page === 1 ? first : await listRevenueRefunds(d, actor, p, { q: q.q, status: q.status, page: String(page), size: String(PAGE) });
      return { rows: r.refunds, total: r.refunds_total };
    });
    rows = [
      ...header('Refunds & disputes', p, currency),
      ['Refund reference', 'Original transaction', 'Account', 'Amount', 'Currency', 'Reason', 'Origin', 'Status', 'Requested (UTC)', 'Processed (UTC)'],
      ...all.map((r) => [r.recorded ? r.ref : 'Recorded before tracking', r.transaction, r.account ?? '', amt(r.amount), r.currency, r.reason ?? '', r.origin ?? '', r.status, r.requested_at, r.processed_at ?? '']),
      [],
      ['Dispute ID', 'Transaction', 'Amount', 'Currency', 'Reason', 'Status', 'Outcome', 'Evidence due (UTC)', 'Evidence submitted', 'Opened (UTC)', 'Closed (UTC)'],
      ...first.disputes.map((x) => [x.id, x.transaction, amt(x.amount), x.currency, x.reason ?? '', x.status, x.outcome, x.due_by ?? '', x.evidence_submitted ? 'yes' : 'no', x.opened_at, x.closed_at ?? '']),
    ];
  } else {
    const a = await getRevenueAnalytics(d, actor, p, currency);
    const w = a.m.cur;
    rows = [
      ...header('Revenue analytics', p, a.currency),
      ['Interval start', 'Gross', 'Recurring', 'One-time', 'Refunds', 'Chargebacks', 'Net', 'Successful payments', 'Failed payments', 'Refunds completed', 'Disputes opened'],
      ...a.series.map((s) => [s.start.slice(0, 10), amt(s.gross), amt(s.recurring), amt(s.one_time), amt(s.refunds), amt(s.chargebacks), amt(s.net), String(s.ok), String(s.failed), String(s.refund_count), String(s.disputes_opened)]),
      [],
      ['Revenue by product', 'Gross', 'Net'],
      ...a.services.map((s) => [CATEGORY_LABEL[s.category], amt(s.gross), amt(s.net)]),
      [],
      ['Revenue by plan', 'Subscribers', 'Net'],
      ...a.plans.map((x) => [x.name, String(x.subscribers), amt(x.net)]),
      [],
      ['Revenue by account type', 'Paying accounts', 'Gross', 'Net'],
      ...a.account_types.map((x) => [x.type, String(x.accounts), amt(x.gross), amt(x.net)]),
      [],
      ['Metric', 'Value'],
      ['Monthly recurring revenue', amt(a.mrr)],
      ['Paying accounts', String(w.paying_accounts)],
      ['Paying organizations', String(w.paying_orgs)],
      ['Accounts paying more than once', String(w.repeat_accounts)],
      ['Subscriptions active at start / still active', `${a.subs_start} / ${a.subs_retained}`],
      ['Customer acquisition cost', 'Not available: acquisition spend is not recorded'],
      ['Customer lifetime value', 'Not available: needs long-term retention and cost data'],
    ];
  }

  await recordAdminExport(d, actor, scope === 'trend' ? 'revenue_trend' : `revenue_${tab}`, p);
  const csv = rows.map((r) => r.map(revenueCsvCell).join(',')).join('\r\n');
  const excel = q.format === 'excel';
  const file = `signature-tender-${name}-${day(p.from)}-to-${day(new Date(p.to.getTime() - 1))}${excel ? '-excel' : ''}.csv`;
  return new Response(`﻿${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${file}"`,
      'cache-control': 'no-store',
    },
  });
}
