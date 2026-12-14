import Link from 'next/link';
import { formatRevenue, listRevenueRefunds, pageOf, rate } from '@st/core';
import { db } from '@/lib/db';
import { stripeLiveMode } from '@/lib/stripe';
import { ConfigurableTable } from './configurable-table';
import { FilterForm, Pager, SearchField, SelectField, Stat, fmtDateTime, fmtDay } from './ui';
import { stripeLink } from './transactions-tab';
import type { RevTabProps } from './page';

const REFUND_STATUS: Record<string, string> = {
  requested: 'Requested',
  pending: 'Pending at Stripe',
  requires_action: 'Needs action',
  succeeded: 'Completed',
  failed: 'Failed',
  canceled: 'Cancelled',
};
const ORIGIN: Record<string, string> = {
  admin: 'Staff',
  stripe: 'Stripe dashboard',
  automatic: 'Automatic (duplicate payment)',
};
const DISPUTE_STATUS: Record<string, string> = {
  warning_needs_response: 'Inquiry: needs response',
  warning_under_review: 'Inquiry: under review',
  warning_closed: 'Inquiry closed',
  needs_response: 'Needs response',
  under_review: 'Under review',
  won: 'Won',
  lost: 'Lost',
  prevented: 'Prevented',
  disputed: 'Open',
};

/** Request time, for marking overdue disputes (server render only). */
function currentTime() {
  return Date.now();
}

export async function RefundsTab({ p, sp, userId, params, href, permissions }: RevTabProps) {
  const list = await listRevenueRefunds(db(), { userId }, p, { q: sp.q, status: sp.status, page: sp.page, size: sp.size });
  const { page, size } = pageOf(sp.page, sp.size);
  const k = list.kpi;
  const usd = (n: number) => formatRevenue(n, 'USD');
  const refundRate = rate(k.refunds, k.paid_count);
  const disputeRate = rate(k.disputes_opened, k.paid_count);
  const winRate = rate(k.won, k.won + k.lost);
  const live = stripeLiveMode();
  const canManage = permissions.includes('revenue.manage');
  const txnHref = (id: string) => {
    const q = new URLSearchParams(params);
    q.set('tab', 'transactions');
    q.set('txn', id);
    q.delete('status');
    q.delete('q');
    return `/admin/revenue?${q}`;
  };
  const now = currentTime();
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Refunds Issued" value={String(k.refunds)} sub={`${usd(k.refunded_amount)} returned`} info="Refunds Stripe confirmed as completed in the period." href={href('refunds', { status: 'succeeded' })} />
        <Stat label="Refunds Pending" value={String(k.refunds_pending)} info="Refunds requested but not yet confirmed by Stripe. They are not counted as completed until Stripe says so." href={href('refunds', { status: 'pending' })} />
        <Stat label="Refund Rate" value={refundRate == null ? '—' : `${refundRate.toFixed(1)}%`} sub={`${k.refunds} of ${k.paid_count} payments`} info="Completed refunds ÷ successful payments in the period." />
        <Stat label="Open Disputes" value={String(k.open_disputes)} sub={`${usd(k.disputed_amount)} at risk`} info="Chargebacks and inquiries that have not been decided yet, whenever they were opened." href={href('refunds', { status: 'open' })} />
        <Stat label="Disputes Opened" value={String(k.disputes_opened)} info="New chargebacks and inquiries opened in the period." />
        <Stat label="Dispute Rate" value={disputeRate == null ? '—' : `${disputeRate.toFixed(2)}%`} info="Disputes opened ÷ successful payments in the period. Card networks start warning around 0.75%." />
        <Stat label="Disputes Won" value={String(k.won)} sub={winRate == null ? undefined : `${winRate.toFixed(0)}% win rate`} info="Disputes decided in Signature Tender's favour in the period. The money is returned by the bank." href={href('refunds', { status: 'won' })} />
        <Stat label="Disputes Lost" value={String(k.lost)} info="Disputes decided for the cardholder in the period. The money stays with the cardholder." href={href('refunds', { status: 'lost' })} />
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-heading">Refunds</h2>
        <FilterForm params={params} label="Search and filter refunds and disputes" drop={['q', 'status']}>
          <SearchField value={sp.q} label="Search" placeholder="TRX-…, ORG-…, re_…, dp_…" />
          <SelectField
            name="status"
            label="Status"
            value={sp.status}
            options={[
              ['', 'All'],
              ['pending', 'Refunds pending'],
              ['succeeded', 'Refunds completed'],
              ['failed', 'Refunds failed'],
              ['open', 'Disputes open'],
              ['won', 'Disputes won'],
              ['lost', 'Disputes lost'],
            ]}
          />
        </FilterForm>
        <p className="text-xs text-slate-text">
          Refunds start from a transaction&apos;s details panel ({canManage ? 'Initiate Refund' : 'needs finance management permission'}). A refund is marked completed only after Stripe confirms it.
        </p>
        <ConfigurableTable
          id="refunds"
          caption="Refunds"
          empty="No refunds match these filters."
          columns={[
            { key: 'ref', label: 'Refund Reference', mono: true },
            { key: 'txn', label: 'Original Transaction', mono: true },
            { key: 'account', label: 'Account', mono: true },
            { key: 'amount', label: 'Refund Amount', numeric: true },
            { key: 'reason', label: 'Reason', wrap: true },
            { key: 'by', label: 'Requested By' },
            { key: 'status', label: 'Status' },
            { key: 'requested', label: 'Requested' },
            { key: 'processed', label: 'Processed' },
            { key: 'origin', label: 'Origin', optional: true },
          ]}
          rows={list.refunds.map((r) => ({
            key: r.ref,
            href: txnHref(r.sale_id),
            linkKey: 'txn',
            title: formatRevenue(r.amount, r.currency),
            subtitle: `${r.transaction} · ${fmtDay(r.requested_at)}`,
            amount: formatRevenue(r.amount, r.currency),
            status: REFUND_STATUS[r.status] ?? r.status,
            cells: {
              ref: r.recorded ? r.ref : 'Recorded before tracking',
              txn: r.transaction,
              account: r.account ?? '—',
              amount: formatRevenue(r.amount, r.currency),
              reason: r.reason ?? '—',
              by: r.by ?? (r.origin ? ORIGIN[r.origin] ?? r.origin : '—'),
              status: REFUND_STATUS[r.status] ?? r.status,
              requested: fmtDateTime(r.requested_at),
              processed: r.processed_at ? fmtDateTime(r.processed_at) : '—',
              origin: r.origin ? ORIGIN[r.origin] ?? r.origin : 'Recorded before detailed tracking',
            },
          }))}
        />
        <Pager params={params} total={list.refunds_total} page={page} size={size} label="Refunds" />
      </section>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-heading">Disputes</h2>
        <p className="text-xs text-slate-text">
          Disputes open now plus any opened or closed in the period. Evidence is submitted in Stripe; deadlines are shown in UTC.
        </p>
        <ConfigurableTable
          id="disputes"
          caption="Disputes"
          empty="No disputes in this period."
          columns={[
            { key: 'id', label: 'Dispute ID', mono: true },
            { key: 'txn', label: 'Transaction', mono: true },
            { key: 'amount', label: 'Amount', numeric: true },
            { key: 'reason', label: 'Reason', wrap: true },
            { key: 'due', label: 'Evidence Due' },
            { key: 'status', label: 'Status' },
            { key: 'evidence', label: 'Evidence' },
            { key: 'owner', label: 'Assigned To' },
            { key: 'opened', label: 'Opened' },
          ]}
          rows={list.disputes.map((d) => {
            const overdue = d.outcome === 'open' && d.due_by && new Date(d.due_by).getTime() < now;
            return {
              key: d.id,
              href: txnHref(d.sale_id),
              linkKey: 'txn',
              title: formatRevenue(d.amount, d.currency),
              subtitle: `${d.transaction} · ${d.reason?.replace(/_/g, ' ') ?? 'dispute'}`,
              amount: formatRevenue(d.amount, d.currency),
              status: DISPUTE_STATUS[d.status] ?? d.status,
              cells: {
                id: /^(dp|du)_/.test(d.id) ? d.id : 'Not recorded',
                txn: d.transaction,
                amount: formatRevenue(d.amount, d.currency),
                reason: d.reason?.replace(/_/g, ' ') ?? '—',
                due: d.due_by ? `${fmtDateTime(d.due_by)}${overdue ? ' (passed)' : ''}` : '—',
                status: DISPUTE_STATUS[d.status] ?? d.status,
                evidence: d.evidence_submitted ? 'Submitted' : d.outcome === 'open' ? 'Not submitted' : '—',
                owner: d.owner ?? 'Unassigned',
                opened: fmtDay(d.opened_at),
              },
            };
          })}
        />
        {list.disputes.some((d) => /^(dp|du)_/.test(d.id)) ? (
          <p className="text-xs text-slate-text">
            Open disputes:{' '}
            {list.disputes
              .filter((d) => /^(dp|du)_/.test(d.id) && d.outcome === 'open')
              .map((d, i) => (
                <span key={d.id}>
                  {i ? ' · ' : ''}
                  {canManage ? (
                    <Link href={`/admin/revenue/dispute?id=${d.id}`} className="font-mono underline">
                      {d.id}
                    </Link>
                  ) : (
                    <span className="font-mono">{d.id}</span>
                  )}{' '}
                  (
                  <a href={stripeLink('disputes', d.id, live)} target="_blank" rel="noopener noreferrer" className="underline">
                    Stripe
                  </a>
                  )
                </span>
              ))}
          </p>
        ) : null}
        <Link href={href('transactions', { status: 'disputed' })} className="text-xs font-semibold text-primary hover:underline">
          See disputed transactions
        </Link>
      </section>
    </>
  );
}
