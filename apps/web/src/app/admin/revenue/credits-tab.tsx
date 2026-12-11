import Link from 'next/link';
import { CREDIT_TYPES, CREDIT_TYPE_LABEL, formatRevenue, listRevenueCredits, pageOf } from '@st/core';
import { db } from '@/lib/db';
import { ConfigurableTable } from './configurable-table';
import { FilterForm, Pager, SearchField, SelectField, Stat, fmtDateTime } from './ui';
import type { RevTabProps } from './page';

const BUCKET_LABEL: Record<string, string> = {
  purchased: 'Purchased',
  allowance: 'Plan allowance',
  referral: 'Referral',
  api: 'API',
  promotional: 'Promotional',
};

/**
 * The credit ledger is append-only: every row here is a ledger entry and the balance is the sum
 * of entries. Credits bought are revenue once, when paid; spending them later is not revenue again.
 */
export async function CreditsTab({ p, sp, userId, params, href, permissions }: RevTabProps) {
  const list = await listRevenueCredits(db(), { userId }, p, { q: sp.q, type: sp.type, page: sp.page, size: sp.size });
  const { page, size } = pageOf(sp.page, sp.size);
  const k = list.kpi;
  const n = (v: number) => v.toLocaleString('en-US');
  const issued = k.purchased + k.allowance + k.promotional + k.referral + k.admin_granted;
  const canManage = permissions.includes('revenue.manage');
  const txnHref = (id: string) => {
    const q = new URLSearchParams(params);
    q.set('tab', 'transactions');
    q.set('txn', id);
    q.delete('type');
    q.delete('q');
    return `/admin/revenue?${q}`;
  };
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Credits Purchased" value={n(k.purchased)} info="Credits added by paid credit packs and pay-per-document purchases in the period." href={href('credits', { type: 'purchase' })} />
        <Stat label="Credits Redeemed" value={n(k.redeemed)} sub={issued ? `${((k.redeemed / issued) * 100).toFixed(1)}% of credits issued` : undefined} info="Credits spent on sending requests in the period (net of credits returned when a send was cancelled)." href={href('credits', { type: 'redemption' })} />
        <Stat label="Outstanding Balance" value={n(k.outstanding)} sub={Object.entries(k.outstanding_by_bucket).filter(([, v]) => v).map(([b, v]) => `${BUCKET_LABEL[b] ?? b} ${n(v)}`).join(' · ') || undefined} info="Credits held by all workspaces right now, from the ledger total." />
        <Stat
          label="Unused Paid Credit Value"
          value={k.liability_cents == null ? 'Not available' : formatRevenue(k.liability_cents, 'USD')}
          sub={k.cents_per_credit == null ? 'No paid credit purchases to price from' : `${n(k.outstanding_by_bucket.purchased ?? 0)} purchased credits × ${formatRevenue(k.cents_per_credit, 'USD')} average paid`}
          info="Purchased credits not yet used, valued at the average price actually paid per purchased credit. An estimate for planning, not an accounting liability figure. Plan allowance and referral credits were not paid for, so they are excluded."
        />
        <Stat label="Plan Allowance Issued" value={n(k.allowance)} info="Credits granted by subscription renewals in the period." href={href('credits', { type: 'plan_allowance' })} />
        <Stat label="Promotional & Referral" value={n(k.promotional + k.referral)} sub={`${n(k.promotional)} promotional · ${n(k.referral)} referral`} info="Free credits from promotions and referral rewards in the period. No cash was received for these." />
        <Stat label="Administrative Adjustments" value={`+${n(k.admin_granted)} / −${n(k.admin_deducted)}`} info="Credits granted or removed by staff in the period. Each has a reason and an audit record." href={href('credits', { type: 'admin_grant' })} />
        <Stat label="Expired & Reversed" value={n(k.expired + k.refunded)} sub={`${n(k.expired)} expired · ${n(k.refunded)} reversed after refunds or disputes`} info="Credits that left balances because they expired or because the payment that bought them was refunded or disputed." />
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <FilterForm params={params} label="Search and filter the credit ledger" drop={['q', 'type']}>
            <SearchField value={sp.q} label="Search" placeholder="LED-…, ORG-…, TRX-…" />
            <SelectField name="type" label="Entry type" value={sp.type} options={[['', 'All entry types'], ...CREDIT_TYPES.map((t) => [t, CREDIT_TYPE_LABEL[t] ?? t] as const)]} />
          </FilterForm>
          {canManage ? (
            <Link href="/admin/revenue/credit-adjustment" className="h-9 rounded-lg bg-gold px-4 py-2 text-sm font-semibold text-heading hover:bg-soft-gold print:hidden">
              Adjust credits
            </Link>
          ) : null}
        </div>
        <p className="text-xs text-slate-text">
          Ledger entries are never edited or deleted. A correction is a new entry that points back to the one it corrects.
        </p>
        <ConfigurableTable
          id="credits"
          caption="Credit ledger"
          empty="No ledger entries match these filters."
          columns={[
            { key: 'ref', label: 'Ledger Reference', mono: true },
            { key: 'at', label: 'Date' },
            { key: 'org', label: 'Account / Organization', mono: true },
            { key: 'type', label: 'Entry Type' },
            { key: 'bucket', label: 'Credit Type', optional: true },
            { key: 'qty', label: 'Quantity', numeric: true },
            { key: 'balance', label: 'Balance After', numeric: true },
            { key: 'txn', label: 'Related Transaction', mono: true },
            { key: 'reason', label: 'Reason', wrap: true },
            { key: 'by', label: 'Performed By' },
            { key: 'status', label: 'Status', optional: true },
          ]}
          rows={list.rows.map((r) => ({
            key: r.ref,
            href: r.payment_id ? txnHref(r.payment_id) : undefined,
            linkKey: r.payment_id ? 'txn' : undefined,
            title: CREDIT_TYPE_LABEL[r.type] ?? r.type,
            subtitle: `${r.org} · ${fmtDateTime(r.at)}`,
            amount: `${r.quantity > 0 ? '+' : ''}${n(r.quantity)}`,
            status: r.status,
            cells: {
              ref: r.ref,
              at: fmtDateTime(r.at),
              org: r.org,
              type: CREDIT_TYPE_LABEL[r.type] ?? r.type,
              bucket: BUCKET_LABEL[r.bucket] ?? r.bucket,
              qty: `${r.quantity > 0 ? '+' : ''}${n(r.quantity)}`,
              balance: n(r.balance_after),
              txn: r.transaction ?? '—',
              reason: r.reason ?? '—',
              by: r.by ?? 'System',
              status: r.status,
            },
          }))}
        />
        <Pager params={params} total={list.total} page={page} size={size} label="Credit ledger" />
      </section>
    </>
  );
}
