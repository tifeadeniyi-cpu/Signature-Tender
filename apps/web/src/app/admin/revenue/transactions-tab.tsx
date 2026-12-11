import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  CATEGORY_LABEL,
  REVENUE_CATEGORIES,
  STATUS_LABEL,
  formatRevenue,
  getRevenueTransaction,
  listRevenueTransactions,
  pageOf,
  rate,
  type TxnDetail,
} from '@st/core';
import { db } from '@/lib/db';
import { stripeLiveMode } from '@/lib/stripe';
import { ConfigurableTable } from './configurable-table';
import { CopyButton } from './copy-button';
import {
  Drawer,
  Fields,
  FilterForm,
  NumberField,
  Pager,
  SearchField,
  SelectField,
  Stat,
  fmtDateTime,
} from './ui';
import { StatusBadge } from './overview-tab';
import type { RevTabProps } from './page';

const STATUS_OPTIONS = [
  ['', 'All statuses'],
  ['paid', 'Completed'],
  ['pending', 'Pending'],
  ['failed', 'Failed'],
  ['refunded', 'Refunded (full or partial)'],
  ['partially_refunded', 'Partially refunded'],
  ['disputed', 'Disputed'],
] as const;

/** Stripe dashboard link for a payment, in the mode it was made in. */
export function stripeLink(kind: 'payments' | 'invoices' | 'subscriptions' | 'disputes', id: string, live: boolean) {
  return `https://dashboard.stripe.com/${live ? '' : 'test/'}${kind}/${encodeURIComponent(id)}`;
}

export async function TransactionsTab({ p, sp, userId, params, href, permissions }: RevTabProps) {
  const f = {
    q: sp.q,
    status: sp.status,
    category: sp.category,
    currency: sp.cur,
    method: sp.method,
    min: sp.min,
    max: sp.max,
    sort: sp.sort,
    page: sp.page,
    size: sp.size,
  };
  const actor = { userId };
  const [list, detail] = await Promise.all([
    listRevenueTransactions(db(), actor, p, f),
    sp.txn ? getRevenueTransaction(db(), actor, sp.txn) : Promise.resolve(null),
  ]);
  const { page, size } = pageOf(sp.page, sp.size);
  const k = list.kpi;
  const success = rate(k.paid_any, k.paid_any + k.failed);
  const rowHref = (id: string) => {
    const q = new URLSearchParams(params);
    q.set('txn', id);
    q.delete('dtab');
    return `/admin/revenue?${q}`;
  };
  const filterHref = (status: string) => href('transactions', { status });
  const money = (n: number | null, c: string) => (n == null ? '—' : formatRevenue(n, c));

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat label="Total Transactions" value={k.total.toLocaleString('en-US')} info="Every payment attempt in the period that reached a result (completed, pending, failed, refunded or disputed). Abandoned checkouts are excluded." href={filterHref('')} />
        <Stat label="Successful Transactions" value={k.paid_any.toLocaleString('en-US')} sub={`${k.successful} still fully completed`} info="Payments Stripe confirmed in the period, including ones later refunded or disputed." href={filterHref('paid')} />
        <Stat label="Failed Transactions" value={k.failed.toLocaleString('en-US')} info="Payment attempts that failed (declined card, failed bank payment)." href={filterHref('failed')} />
        <Stat label="Pending Transactions" value={k.pending.toLocaleString('en-US')} info="Payments waiting for Stripe's confirmation, such as a bank transfer in progress." href={filterHref('pending')} />
        <Stat label="Refunded Transactions" value={k.refunded.toLocaleString('en-US')} sub={`${k.disputed} disputed`} info="Payments refunded in full or in part, including automatic refunds of duplicate Signature Studio payments." href={filterHref('refunded')} />
        <Stat label="Payment Success Rate" value={success == null ? '—' : `${success.toFixed(1)}%`} info="Successful ÷ (successful + failed) payment attempts in the period." />
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <FilterForm params={params} label="Search and filter transactions" drop={['q', 'status', 'category', 'cur', 'method', 'min', 'max', 'sort']}>
          <SearchField value={sp.q} label="Search" placeholder="TRX-…, ORG-…, USR-…, pi_…, in_…" />
          <SelectField name="status" label="Status" value={sp.status} options={STATUS_OPTIONS} />
          <SelectField
            name="category"
            label="Product"
            value={sp.category}
            options={[['', 'All products'], ...REVENUE_CATEGORIES.map((c) => [c, CATEGORY_LABEL[c]] as const)]}
          />
          <SelectField name="cur" label="Currency" value={sp.cur} options={[['', 'All'], ...list.currencies.map((c) => [c, c] as const)]} />
          <SelectField
            name="method"
            label="Payment method"
            value={sp.method}
            options={[['', 'All'], ...list.methods.map((m) => [m, m === 'unknown' ? 'Not recorded' : m] as const)]}
          />
          <NumberField name="min" label="Min amount" value={sp.min} />
          <NumberField name="max" label="Max amount" value={sp.max} />
          <SelectField
            name="sort"
            label="Sort"
            value={sp.sort}
            options={[
              ['', 'Newest first'],
              ['oldest', 'Oldest first'],
              ['amount_desc', 'Amount, high to low'],
              ['amount_asc', 'Amount, low to high'],
            ]}
          />
        </FilterForm>
        <p className="text-xs text-slate-text">
          Provider for every transaction: Stripe. Fees show once Stripe reports them; Net = gross − refunds − fees.
        </p>
        <ConfigurableTable
          id="transactions"
          caption="Transactions"
          empty="No transactions match these filters in the selected period."
          columns={[
            { key: 'ref', label: 'Transaction Reference', mono: true },
            { key: 'at', label: 'Date / Time' },
            { key: 'account', label: 'Account Reference', mono: true },
            { key: 'org', label: 'Organization Reference', mono: true },
            { key: 'product', label: 'Product / Service', wrap: true },
            { key: 'gross', label: 'Gross Amount', numeric: true },
            { key: 'fees', label: 'Fees', numeric: true },
            { key: 'refunds', label: 'Refunds', numeric: true },
            { key: 'net', label: 'Net Amount', numeric: true },
            { key: 'currency', label: 'Currency' },
            { key: 'status', label: 'Payment Status' },
            { key: 'provider', label: 'Provider', optional: true },
            { key: 'method', label: 'Method', optional: true },
            { key: 'actions', label: 'Actions' },
          ]}
          rows={list.rows.map((r) => ({
            key: r.id,
            href: rowHref(r.id),
            linkKey: 'ref',
            title: r.product,
            subtitle: `${fmtDateTime(r.at)} · ${r.org ?? r.account ?? '—'}`,
            amount: formatRevenue(r.gross, r.currency),
            status: STATUS_LABEL[r.status] ?? r.status,
            cells: {
              ref: r.ref,
              at: fmtDateTime(r.at),
              account: r.account,
              org: r.org,
              product: r.product,
              gross: formatRevenue(r.gross, r.currency),
              fees: r.fees == null ? 'Not reported' : formatRevenue(r.fees, r.currency),
              refunds: r.refunds ? formatRevenue(r.refunds, r.currency) : '—',
              net: r.fee_known || !r.net ? formatRevenue(r.net, r.currency) : `${formatRevenue(r.net, r.currency)}*`,
              currency: r.currency,
              status: STATUS_LABEL[r.status] ?? r.status,
              provider: r.provider,
              method: r.method,
              actions: 'View details',
            },
          }))}
        />
        <Pager params={params} total={list.total} page={page} size={size} label="Transactions" />
        <p className="text-[11px] text-slate-text">* Net before Stripe fees, which are not reported for this payment yet.</p>
      </section>

      {detail ? (
        <TransactionDrawer
          t={detail}
          params={params}
          active={sp.dtab ?? 'overview'}
          expanded={sp.expand === '1'}
          money={money}
          canManage={permissions.includes('revenue.manage')}
        />
      ) : sp.txn ? (
        <p role="status" className="rounded-lg bg-ivory p-3 text-sm">
          That transaction was not found. <Link href={href('transactions')} className="underline">Back to transactions</Link>
        </p>
      ) : null}
    </>
  );
}

const DTABS = [
  ['overview', 'Overview'],
  ['payment', 'Payment Details'],
  ['related', 'Related Items'],
  ['refunds', 'Refunds & Disputes'],
  ['activity', 'Activity / Audit'],
] as const;

function TransactionDrawer({
  t,
  params,
  active,
  expanded,
  money,
  canManage,
}: {
  t: TxnDetail;
  params: URLSearchParams;
  active: string;
  expanded: boolean;
  money: (n: number | null, c: string) => string;
  canManage: boolean;
}) {
  const live = t.charges.some((c) => c.livemode) || stripeLiveMode();
  const charge = t.charges.findLast((c) => c.status === 'succeeded') ?? t.charges.at(-1) ?? null;
  const receipt = charge?.receipt_url ?? t.invoice_record?.hosted_url ?? null;
  const providerRecord = t.payment_intent
    ? stripeLink('payments', t.payment_intent, live)
    : t.invoice
      ? stripeLink('invoices', t.invoice, live)
      : null;
  const refundable = t.paid && t.amount - t.refunded > 0 && t.status !== 'disputed';
  let body: ReactNode;
  if (active === 'payment') {
    body = (
      <div className="flex flex-col gap-4">
        <Fields
          rows={[
            ['Payment provider', t.provider],
            ['Provider transaction reference', t.payment_intent ?? t.invoice ?? '—'],
            ['Checkout session', t.checkout_session ?? '—'],
            ['Payment method type', charge?.method ?? 'Not reported yet'],
            ['Card', charge?.brand ? `${charge.brand.toUpperCase()}${charge.last4 ? ` ending ${charge.last4}` : ''}` : '—'],
            ['Processing fee', charge?.fee != null ? money(charge.fee, charge.settlement_currency ?? t.currency) : 'Not reported yet'],
            ['Net after fee', charge?.net != null ? money(charge.net, charge.settlement_currency ?? t.currency) : '—'],
            ['Settlement status', charge?.available_on ? (new Date(charge.available_on) <= new Date() ? 'Available' : `Pending until ${fmtDateTime(charge.available_on)}`) : 'Not reported yet'],
            ['Provider balance reference', charge?.balance_transaction ?? '—'],
          ]}
        />
        <p className="text-xs text-slate-text">Full card numbers and security codes are never stored or shown. Stripe holds the card.</p>
        {t.charges.length > 1 ? (
          <div>
            <h3 className="mb-1 font-semibold text-heading">All charge attempts</h3>
            <ul className="flex flex-col gap-1 text-xs">
              {t.charges.map((c) => (
                <li key={c.id} className="flex justify-between gap-2 rounded bg-ivory px-2 py-1">
                  <span className="font-mono">{c.id}</span>
                  <span>{c.status}{c.failure ? ` (${c.failure})` : ''}</span>
                  <span>{money(c.amount, c.currency)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  } else if (active === 'related') {
    const r = t.related;
    body = (
      <div className="flex flex-col gap-3">
        <Fields
          rows={[
            ['Subscription reference', r.subscription ?? '—'],
            ['Plan', r.plan ?? '—'],
            ['Credit ledger references', r.credit_ledger.length ? r.credit_ledger.map((l) => `${l.ref} (${l.quantity > 0 ? '+' : ''}${l.quantity} ${l.type.replace('_', ' ')})`).join(', ') : '—'],
            ['Signature Studio purchase reference', r.studio_purchase ?? '—'],
            ['Signature Studio design reference', r.studio_design ?? '—'],
            ['Design access', r.entitlement ? (r.entitlement === 'active' ? 'Active (repeat downloads allowed)' : 'Revoked') : '—'],
            ['Invoice reference', r.invoice ?? '—'],
            ['Document purchase reference', r.document_purchase ?? '—'],
          ]}
        />
        <p className="text-xs text-slate-text">
          Operational references only. Documents, recipients and signature artwork are not available from the admin.
        </p>
      </div>
    );
  } else if (active === 'refunds') {
    body = (
      <div className="flex flex-col gap-4">
        <div>
          <h3 className="mb-1 font-semibold text-heading">Refunds</h3>
          {t.refunds.length ? (
            <ul className="flex flex-col gap-2">
              {t.refunds.map((r) => (
                <li key={r.ref} className="rounded-lg bg-ivory p-2 text-xs">
                  <span className="font-mono">{r.ref}</span> · {money(r.amount, r.currency)} · {r.status}
                  {r.reason ? ` · ${r.reason}` : ''} · {r.origin === 'admin' ? `by ${r.by ?? 'staff'}` : r.origin === 'automatic' ? 'automatic (duplicate payment)' : 'from Stripe'}
                  <span className="block text-slate-text">Requested {fmtDateTime(r.requested_at)}{r.processed_at ? ` · processed ${fmtDateTime(r.processed_at)}` : ''}</span>
                </li>
              ))}
            </ul>
          ) : t.refunded > 0 ? (
            <p className="text-xs">{money(t.refunded, t.currency)} refunded before refund records were kept; details are in Stripe.</p>
          ) : (
            <p className="text-xs text-slate-text">No refunds.</p>
          )}
        </div>
        <div>
          <h3 className="mb-1 font-semibold text-heading">Disputes</h3>
          {t.disputes.length ? (
            <ul className="flex flex-col gap-2">
              {t.disputes.map((d) => (
                <li key={d.id} className="rounded-lg bg-ivory p-2 text-xs">
                  <span className="font-mono">{d.id}</span> · {money(d.amount, d.currency)} · {d.status.replace(/_/g, ' ')}
                  {d.reason ? ` · ${d.reason.replace(/_/g, ' ')}` : ''}
                  <span className="block text-slate-text">
                    Opened {fmtDateTime(d.opened_at)}{d.due_by ? ` · evidence due ${fmtDateTime(d.due_by)}` : ''}{d.closed_at ? ` · closed ${fmtDateTime(d.closed_at)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : t.status === 'disputed' ? (
            <p className="text-xs">Disputed before dispute records were kept; details are in Stripe.</p>
          ) : (
            <p className="text-xs text-slate-text">No disputes.</p>
          )}
        </div>
      </div>
    );
  } else if (active === 'activity') {
    body = t.activity.length ? (
      <ol className="flex flex-col gap-2 border-l-2 border-soft-gold pl-4">
        {t.activity.map((a, i) => (
          <li key={i}>
            <p className="font-semibold text-heading">{a.event}</p>
            <p className="text-xs text-slate-text">
              {fmtDateTime(a.at)}{a.detail ? ` · ${a.detail}` : ''}
            </p>
          </li>
        ))}
      </ol>
    ) : (
      <p className="text-xs text-slate-text">No recorded events.</p>
    );
  } else {
    body = (
      <Fields
        rows={[
          ['Transaction reference', <span key="r" className="font-mono">{t.ref}</span>],
          ['Transaction type', t.type],
          ['Product', t.product],
          ['Amount', money(t.amount, t.currency)],
          ['Refunded', t.refunded ? money(t.refunded, t.currency) : '—'],
          ['Currency', t.currency],
          ['Created', fmtDateTime(t.created_at)],
          ['Settled', charge?.available_on ? fmtDateTime(charge.available_on) : t.paid_at ? `Paid ${fmtDateTime(t.paid_at)}` : '—'],
          ['Current status', <StatusBadge key="s" status={t.status} />],
          ['Account', <span key="a" className="font-mono">{t.org ?? t.account ?? '—'}</span>],
        ]}
      />
    );
  }
  return (
    <Drawer
      title={t.ref}
      subtitle={`${t.product} · ${money(t.amount, t.currency)}`}
      params={params}
      idKey="txn"
      tabs={DTABS}
      active={DTABS.some(([k]) => k === active) ? active : 'overview'}
      expanded={expanded}
      actions={
        <>
          {receipt ? (
            <a href={receipt} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
              View Receipt
            </a>
          ) : null}
          <CopyButton value={t.ref} label="Copy Transaction Reference" />
          {providerRecord ? (
            <a href={providerRecord} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
              View Provider Record
            </a>
          ) : null}
          {canManage && refundable ? (
            <Link href={`/admin/revenue/refund?txn=${t.id}`} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white" style={{ background: '#9D1737' }}>
              Initiate Refund
            </Link>
          ) : null}
          {canManage ? (
            <Link href={`/admin/revenue/flag?txn=${t.id}`} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
              Flag for Review
            </Link>
          ) : null}
        </>
      }
    >
      {body}
    </Drawer>
  );
}
