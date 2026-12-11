import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  formatRevenue,
  getRevenueSubscription,
  listRevenueSubscriptions,
  pageOf,
  rate,
  type SubDetail,
} from '@st/core';
import { db } from '@/lib/db';
import { stripeLiveMode } from '@/lib/stripe';
import { ConfigurableTable } from './configurable-table';
import { CopyButton } from './copy-button';
import { Drawer, Fields, FilterForm, Pager, SearchField, SelectField, Stat, fmtDateTime, fmtDay } from './ui';
import { stripeLink } from './transactions-tab';
import type { RevTabProps } from './page';

const SUB_STATUS: Record<string, string> = {
  active: 'Active',
  past_due: 'Past due',
  trialing: 'Trial',
  canceled: 'Cancelled',
  unpaid: 'Unpaid',
  incomplete: 'Incomplete',
  incomplete_expired: 'Expired',
  paused: 'Paused',
};
const EVENT_LABEL: Record<string, string> = {
  started: 'Subscription started',
  plan_changed: 'Plan changed',
  status_changed: 'Status changed',
  cancel_scheduled: 'Cancellation scheduled',
  cancel_withdrawn: 'Cancellation withdrawn',
  ended: 'Subscription ended',
};

export async function SubscriptionsTab({ p, sp, userId, params, href, permissions }: RevTabProps) {
  const actor = { userId };
  const [list, detail] = await Promise.all([
    listRevenueSubscriptions(db(), actor, p, { q: sp.q, status: sp.status, plan: sp.plan, page: sp.page, size: sp.size }),
    sp.sub ? getRevenueSubscription(db(), actor, sp.sub) : Promise.resolve(null),
  ]);
  const { page, size } = pageOf(sp.page, sp.size);
  const k = list.kpi;
  const active = k.active + k.past_due + k.trialing;
  const churn = rate(k.cancelled, k.active_start);
  const renewal = rate(k.renewals_ok, k.renewals_ok + k.renewals_failed);
  const money = (n: number) => formatRevenue(n, 'USD');
  const rowHref = (sid: string) => {
    const q = new URLSearchParams(params);
    q.set('sub', sid);
    q.delete('dtab');
    return `/admin/revenue?${q}`;
  };
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Active Subscriptions" value={String(k.active)} sub={`${k.cancelling} set to cancel at period end`} info="Subscriptions Stripe reports as active now." href={href('subscriptions', { status: 'active' })} />
        <Stat label="Past-Due Subscriptions" value={String(k.past_due)} info="Subscriptions whose latest renewal payment failed; Stripe is retrying." href={href('subscriptions', { status: 'past_due' })} />
        <Stat label="Cancelled Subscriptions" value={String(k.cancelled)} sub="Ended in the period" info="Subscriptions that ended during the selected period." href={href('subscriptions', { status: 'canceled' })} />
        {k.trials_supported ? (
          <Stat label="Trial Subscriptions" value={String(k.trialing)} info="Subscriptions in a free trial." />
        ) : (
          <Stat label="Trial Subscriptions" value="Not offered" info="Signature Tender plans have no free trial, so there is nothing to count." />
        )}
        <Stat label="Monthly Recurring Revenue" value={money(k.mrr)} info="Sum of the monthly plan price of every active or past-due subscription now (normalized recurring contract value). One-off purchases are excluded." />
        <Stat label="Annual Recurring Revenue" value={money(k.mrr * 12)} info="MRR × 12: the yearly value of current subscriptions. Not this month's cash × 12." />
        <Stat label="Subscription Churn Rate" value={churn == null ? '—' : `${churn.toFixed(1)}%`} sub={`${k.cancelled} ended of ${k.active_start} active at start`} info="Subscriptions ended in the period ÷ subscriptions active at the start of the period." />
        <Stat label="Renewal Success Rate" value={renewal == null ? '—' : `${renewal.toFixed(1)}%`} sub={`${k.renewals_ok} paid, ${k.renewals_failed} unpaid`} info="Renewal invoices paid ÷ renewal invoices issued in the period (unpaid counted after one day)." />
      </div>
      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <FilterForm params={params} label="Search and filter subscriptions" drop={['q', 'status', 'plan']}>
          <SearchField value={sp.q} label="Search" placeholder="SUB-…, ORG-…, sub_…" />
          <SelectField
            name="status"
            label="Status"
            value={sp.status}
            options={[['', 'All statuses'], ['active', 'Active'], ['past_due', 'Past due'], ['cancelling', 'Cancelling at period end'], ['canceled', 'Cancelled']]}
          />
          <SelectField name="plan" label="Plan" value={sp.plan} options={[['', 'All plans'], ...list.plans.map((x) => [x.code, x.name] as const)]} />
        </FilterForm>
        <p className="text-xs text-slate-text">
          {active} current subscription{active === 1 ? '' : 's'}. History starts from when subscription changes were first recorded; earlier subscriptions show their current period start as the start date.
        </p>
        <ConfigurableTable
          id="subscriptions"
          caption="Subscriptions"
          empty="No subscriptions match these filters."
          columns={[
            { key: 'ref', label: 'Subscription Reference', mono: true },
            { key: 'org', label: 'Account / Organization', mono: true },
            { key: 'plan', label: 'Plan', wrap: true },
            { key: 'frequency', label: 'Billing Frequency' },
            { key: 'amount', label: 'Amount', numeric: true },
            { key: 'currency', label: 'Currency' },
            { key: 'status', label: 'Status' },
            { key: 'start', label: 'Start Date' },
            { key: 'next', label: 'Next Renewal' },
            { key: 'cancel', label: 'Cancellation Date' },
            { key: 'actions', label: 'Actions' },
          ]}
          rows={list.rows.map((r) => ({
            key: r.sid,
            href: rowHref(r.sid),
            linkKey: 'ref',
            title: r.plan ?? '—',
            subtitle: r.org,
            amount: r.amount == null ? '—' : formatRevenue(r.amount, r.currency),
            status: SUB_STATUS[r.status] ?? r.status,
            cells: {
              ref: r.ref,
              org: r.org,
              plan: r.plan,
              frequency: r.frequency,
              amount: r.amount == null ? '—' : formatRevenue(r.amount, r.currency),
              currency: r.currency,
              status: `${SUB_STATUS[r.status] ?? r.status}${r.cancel_at_period_end ? ' (cancelling)' : ''}`,
              start: `${fmtDay(r.started_at)}${r.backfilled ? '*' : ''}`,
              next: fmtDay(r.next_renewal),
              cancel: fmtDay(r.cancelled_at),
              actions: 'View details',
            },
          }))}
        />
        <Pager params={params} total={list.total} page={page} size={size} label="Subscriptions" />
        <p className="text-[11px] text-slate-text">* Started before subscription history was recorded; date is the earliest our records hold.</p>
      </section>
      {detail ? (
        <SubscriptionDrawer s={detail} params={params} active={sp.dtab ?? 'overview'} expanded={sp.expand === '1'} canManage={permissions.includes('revenue.manage')} />
      ) : sp.sub ? (
        <p role="status" className="rounded-lg bg-ivory p-3 text-sm">
          That subscription was not found. <Link href={href('subscriptions')} className="underline">Back to subscriptions</Link>
        </p>
      ) : null}
    </>
  );
}

const DTABS = [
  ['overview', 'Overview'],
  ['billing', 'Billing History'],
  ['plan', 'Plan & Entitlements'],
  ['renewals', 'Renewal Activity'],
  ['audit', 'Audit Trail'],
] as const;

function SubscriptionDrawer({ s, params, active, expanded, canManage }: { s: SubDetail; params: URLSearchParams; active: string; expanded: boolean; canManage: boolean }) {
  const c = s.current;
  const cur = c?.currency ?? 'USD';
  const money = (n: number | null) => (n == null ? '—' : formatRevenue(n, cur));
  let body: ReactNode;
  if (active === 'billing') {
    body = s.billing.length ? (
      <ul className="flex flex-col gap-1 text-xs">
        {s.billing.map((b) => {
          const q = new URLSearchParams(params);
          q.delete('sub');
          q.delete('dtab');
          q.set('tab', 'transactions');
          q.set('txn', b.id);
          return (
            <li key={b.id} className="flex justify-between gap-2 rounded bg-ivory px-2 py-1.5">
              <Link href={`/admin/revenue?${q}`} className="font-mono text-primary underline">{b.ref}</Link>
              <span>{fmtDay(b.at)}</span>
              <span>{formatRevenue(b.amount, b.currency)}{b.refunded ? ` (refunded ${formatRevenue(b.refunded, b.currency)})` : ''}</span>
              <span>{b.status}</span>
            </li>
          );
        })}
      </ul>
    ) : (
      <p className="text-xs text-slate-text">No subscription payments recorded.</p>
    );
  } else if (active === 'plan') {
    body = (
      <div className="flex flex-col gap-3">
        <Fields
          rows={[
            ['Plan', c?.plan ?? c?.plan_code ?? 'Ended'],
            ['Price', c ? `${money(c.monthly_price_cents)} per month` : '—'],
            ['Included requests', c?.included_requests != null ? `${c.included_requests} per billing period` : '—'],
            ['Additional requests', c?.overage_price_cents != null ? `${money(c.overage_price_cents)} each` : '—'],
            ['Allowance left this period', String(s.allowance_balance)],
          ]}
        />
        <p className="text-xs text-slate-text">Entitlements come from the plan&apos;s current settings and the credit ledger.</p>
      </div>
    );
  } else if (active === 'renewals') {
    body = s.invoices.length ? (
      <ul className="flex flex-col gap-1 text-xs">
        {s.invoices.map((i, n) => (
          <li key={n} className="rounded bg-ivory px-2 py-1.5">
            <span className="font-semibold">{i.number ?? 'Invoice'}</span> · {i.reason?.replace(/_/g, ' ') ?? '—'} · {i.status} · paid {formatRevenue(i.paid, i.currency)} of {formatRevenue(i.due, i.currency)}
            <span className="block text-slate-text">
              Issued {fmtDay(i.issued_at)}{i.period_start ? ` · covers ${fmtDay(i.period_start)} to ${fmtDay(i.period_end)}` : ''}
              {i.hosted_url ? (
                <>
                  {' · '}
                  <a href={i.hosted_url} target="_blank" rel="noopener noreferrer" className="underline">invoice</a>
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    ) : (
      <p className="text-xs text-slate-text">No invoices recorded.</p>
    );
  } else if (active === 'audit') {
    body = (
      <ol className="flex flex-col gap-2 border-l-2 border-soft-gold pl-4">
        {s.events.map((e, i) => (
          <li key={`e${i}`}>
            <p className="font-semibold text-heading">{EVENT_LABEL[e.event] ?? e.event}{e.backfilled ? ' (recorded from existing data)' : ''}</p>
            <p className="text-xs text-slate-text">
              {fmtDateTime(e.at)}
              {e.from_plan !== e.to_plan && e.from_plan ? ` · ${e.from_plan} → ${e.to_plan}` : e.to_plan ? ` · ${e.to_plan}` : ''}
              {e.from_status !== e.to_status && e.to_status ? ` · ${e.from_status ?? 'none'} → ${e.to_status}` : ''}
            </p>
          </li>
        ))}
        {s.audit.map((a, i) => (
          <li key={`a${i}`}>
            <p className="font-semibold text-heading">{a.action}</p>
            <p className="text-xs text-slate-text">{fmtDateTime(a.at)}{a.by ? ` · ${a.by}` : ''}</p>
          </li>
        ))}
      </ol>
    );
  } else {
    body = (
      <Fields
        rows={[
          ['Subscription reference', <span key="r" className="font-mono">{s.ref}</span>],
          ['Organization', <span key="o" className="font-mono">{s.org}</span>],
          ['Plan', c?.plan ?? 'Ended'],
          ['Status', c ? `${SUB_STATUS[c.status ?? ''] ?? c.status}${c.cancel_at_period_end ? ', cancels at period end' : ''}` : 'Ended'],
          ['Billing frequency', 'Monthly'],
          ['Current period', c?.period_start ? `${fmtDay(c.period_start)} to ${fmtDay(c.period_end)}` : '—'],
          ['Next renewal', c && !c.cancel_at_period_end ? fmtDay(c.period_end) : '—'],
          ['Stripe subscription', s.sid],
        ]}
      />
    );
  }
  const live = stripeLiveMode();
  return (
    <Drawer
      title={s.ref}
      subtitle={`${c?.plan ?? 'Ended subscription'} · ${s.org}`}
      params={params}
      idKey="sub"
      tabs={DTABS}
      active={DTABS.some(([k]) => k === active) ? active : 'overview'}
      expanded={expanded}
      actions={
        <>
          <CopyButton value={s.ref} label="Copy Reference" />
          <a href={stripeLink('subscriptions', s.sid, live)} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
            View Provider Record
          </a>
          {canManage && c ? (
            <Link href={`/admin/revenue/subscription?sid=${encodeURIComponent(s.sid)}`} className="rounded-lg bg-gold px-3 py-1.5 text-xs font-semibold text-heading hover:bg-soft-gold">
              Manage Subscription
            </Link>
          ) : null}
        </>
      }
    >
      {body}
    </Drawer>
  );
}
