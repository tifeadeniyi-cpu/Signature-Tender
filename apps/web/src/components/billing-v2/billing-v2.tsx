import Link from 'next/link';
import { ArrowDownRight, ArrowUpRight, Info, Receipt, Users } from 'lucide-react';
import {
  formatCreditMoney,
  TXN_TYPE_LABEL,
  USAGE_PERIODS,
  type CreditDashboard,
  type CreditTxn,
  type MemberUsageRow,
  type UsagePeriod,
} from '@st/core';
import { Badge, EmptyState } from '@/components/ui/feedback';
import { buttonClass } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { CHART_COLORS, Donut, Legend, MonthBars, Progress } from './charts';
import { BuyCreditsButton, PurchasePanel, type BuyRate } from './buy-credits';
import { AllocationManager } from './allocation-manager';

const fmt = (n: number) => n.toLocaleString('en-US');
const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
export const day = (d: Date | null | undefined) => (d ? dateFmt.format(d) : '—');
const money = (minor: number | null, currency: string | null) =>
  minor === null ? '—' : formatCreditMoney(minor, currency ?? 'USD');

export const INDIVIDUAL_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'plan', label: 'Subscription & Plan' },
  { id: 'history', label: 'Credit History' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'payment-methods', label: 'Payment Methods' },
  { id: 'settings', label: 'Billing Settings' },
] as const;
export const ORG_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'plan', label: 'Subscription & Plan' },
  { id: 'credits', label: 'Credits & Allocation' },
  { id: 'usage', label: 'Usage & Reports' },
  { id: 'members', label: 'Members' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'payment-methods', label: 'Payment Methods' },
  { id: 'settings', label: 'Billing Settings' },
] as const;
/** What a member without billing access may open. */
export const MEMBER_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'history', label: 'My Credit History' },
] as const;

export function BillingTabs({
  tabs,
  active,
}: {
  tabs: readonly { id: string; label: string }[];
  active: string;
}) {
  return (
    <nav aria-label="Billing sections" className="mb-6 overflow-x-auto">
      <ul className="flex min-w-max gap-1 border-b border-border">
        {tabs.map((t) => (
          <li key={t.id}>
            <Link
              href={`/app/billing?tab=${t.id}`}
              aria-current={active === t.id ? 'page' : undefined}
              className={cn(
                '-mb-px block border-b-2 px-3 py-2.5 text-sm font-semibold',
                active === t.id
                  ? 'border-gold text-heading'
                  : 'border-transparent text-slate-text hover:text-heading',
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function buyRate(d: CreditDashboard): BuyRate {
  return {
    currency: d.rate.currency,
    per100Minor: d.rate.per100Minor,
    minCredits: d.rate.minCredits,
    maxCredits: d.rate.maxCredits,
    allowCustom: d.rate.allowCustom,
    headline: d.rate.headline,
    options: d.rate.options,
    reviewAboveCredits: d.rate.reviewAboveCredits ?? null,
    taxAtCheckout: d.rate.taxAtCheckout,
  };
}

function CardShell({
  title,
  children,
  action,
  className,
  id,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn('rounded-2xl border border-border bg-white p-5 shadow-card', className)}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="font-display text-xl text-heading">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Shared cards

function BalanceCard({
  d,
  org,
  purchase,
}: {
  d: CreditDashboard;
  org: boolean;
  purchase: React.ReactNode;
}) {
  const p = d.balance.pools;
  return (
    <section
      aria-labelledby="balance-title"
      className="relative overflow-hidden rounded-2xl bg-navy p-6 text-white shadow-card"
    >
      <h2
        id="balance-title"
        className="text-sm font-semibold uppercase tracking-wide text-soft-gold"
      >
        {org ? 'Organization Credit Balance' : 'Your Credit Balance'}
      </h2>
      {org ? <p className="mt-1 text-sm text-white/80">{d.workspace.name}</p> : null}
      <p className="mt-3 font-display text-5xl" data-testid="credit-balance">
        {fmt(d.balance.available)} <span className="text-2xl text-white/80">Credits</span>
      </p>
      <p className="mt-2 text-sm text-white/80">
        Available for eligible document signing and document tools.
        {d.balance.reserved ? ` ${fmt(d.balance.reserved)} held for operations in progress.` : ''}
      </p>
      {org ? (
        <p className="mt-2 text-sm">
          {d.plan.name}{' '}
          <span className="ml-1 rounded-full bg-white/15 px-2 py-0.5 text-xs">
            {d.plan.subscribed
              ? d.plan.status === 'active'
                ? 'Active'
                : d.plan.status
              : 'No subscription'}
          </span>
          {d.plan.renewsAt ? (
            <span className="ml-2 text-white/70">Renews {day(d.plan.renewsAt)}</span>
          ) : null}
        </p>
      ) : null}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-soft-gold">Balance breakdown</summary>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-white/90">
          <dt>Purchased Document Credits</dt>
          <dd className="text-right tabular-nums">{fmt(p.purchased)}</dd>
          <dt>Monthly Subscription Allowance</dt>
          <dd className="text-right tabular-nums">{fmt(p.subscription)}</dd>
          <dt>Promotional Credits</dt>
          <dd className="text-right tabular-nums">{fmt(p.promotional)}</dd>
          {p.legacy ? (
            <>
              <dt>Legacy Document Credits</dt>
              <dd className="text-right tabular-nums">{fmt(p.legacy)}</dd>
            </>
          ) : null}
          {org && d.allocation ? (
            <>
              <dt>Allocated to members (remaining limits)</dt>
              <dd className="text-right tabular-nums">{fmt(d.allocation.assigned)}</dd>
              <dt>Unallocated</dt>
              <dd className="text-right tabular-nums">{fmt(d.allocation.unallocated)}</dd>
            </>
          ) : null}
          <dt>Reserved (in progress)</dt>
          <dd className="text-right tabular-nums">{fmt(d.balance.reserved)}</dd>
          <dt className="font-semibold">Total available</dt>
          <dd className="text-right font-semibold tabular-nums">{fmt(d.balance.available)}</dd>
        </dl>
        <p className="mt-2 text-xs text-white/70">
          Signing credits are a separate balance ({fmt(d.balance.signingCredits)}): each pays for
          one whole signing request and is unchanged by Document Credits. Credits are not cash and
          cannot be withdrawn or transferred.
        </p>
      </details>
      <div className="mt-4 flex flex-wrap gap-2">
        {purchase}
        <Link
          href={`/app/billing?tab=${org ? (d.access.finance ? 'transactions' : 'history') : 'history'}`}
          className={buttonClass(
            'secondary',
            'md',
            'border-white/40 bg-transparent text-white hover:bg-white/10',
          )}
        >
          View History
        </Link>
        {org && d.access.finance ? (
          <Link
            href="/app/billing?tab=plan"
            className={buttonClass(
              'secondary',
              'md',
              'border-white/40 bg-transparent text-white hover:bg-white/10',
            )}
          >
            Manage Plan
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function RateCard({ d }: { d: CreditDashboard }) {
  return (
    <CardShell title="Credit Conversion Rate" id="rate-title">
      <p className="font-display text-3xl text-blue-800">
        {d.rate.headline} {d.rate.currency !== 'USD' ? '' : 'USD'}
      </p>
      <p className="mt-1 text-sm">
        Each credit has a {formatCreditMoney(1, 'USD')} USD reference purchase value.
      </p>
      <ul className="mt-3 flex flex-col gap-1 text-sm">
        {d.rate.examples.slice(1).map((e) => (
          <li key={e.credits} className="flex justify-between border-t border-border pt-1">
            <span>{fmt(e.credits)} Credits</span>
            <span className="font-semibold tabular-nums">
              {money(e.amountMinor, d.rate.currency)}
            </span>
          </li>
        ))}
      </ul>
      <details className="mt-3 text-xs text-slate-text">
        <summary className="flex cursor-pointer items-center gap-1 font-semibold text-heading">
          <Info className="size-3.5" aria-hidden /> About credits
        </summary>
        <ul className="mt-2 list-disc pl-4">
          <li>Credits pay for supported document services; requirements vary by service.</li>
          <li>Credits are not cash, a deposit, or a withdrawable balance.</li>
          <li>Every package has the same unit price; there are no volume discounts.</li>
          <li>
            Local currency prices follow the approved market schedule and may differ slightly from a
            live exchange rate.
          </li>
        </ul>
      </details>
      {d.localUnavailable ? (
        <p className="mt-2 text-xs text-slate-text">
          Prices in your billing country&apos;s currency are not approved yet, so credits are
          charged in USD.
        </p>
      ) : null}
    </CardShell>
  );
}

function PlanCard({ d }: { d: CreditDashboard }) {
  const p = d.plan;
  return (
    <CardShell
      title="Your Plan"
      id="plan-title"
      action={
        d.access.finance ? (
          <Link
            href="/app/billing?tab=plan"
            className="text-sm font-semibold text-primary underline"
          >
            {p.subscribed ? 'Manage Plan' : 'Explore Plans'}
          </Link>
        ) : null
      }
    >
      <p className="font-display text-2xl text-heading">{p.name}</p>
      {p.subscribed ? (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-text">Status</dt>
          <dd>
            <Badge tone={p.status === 'active' ? 'success' : 'warning'}>{p.status ?? '—'}</Badge>
          </dd>
          <dt className="text-slate-text">Price</dt>
          <dd>
            {money(p.amountMinor, p.currency)} / {p.interval === 'Monthly' ? 'month' : p.interval}
          </dd>
          <dt className="text-slate-text">Next renewal</dt>
          <dd>{p.cancelAtPeriodEnd ? `Ends ${day(p.renewsAt)}` : day(p.renewsAt)}</dd>
          <dt className="text-slate-text">Included monthly credits</dt>
          <dd>{p.includedCredits ? fmt(p.includedCredits) : 'None set'}</dd>
          {d.allowance ? (
            <>
              <dt className="text-slate-text">Allowance left</dt>
              <dd>
                {fmt(d.allowance.remaining)} of {fmt(d.allowance.granted)}
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="mt-1 text-sm">No active subscription. Buy credits as you need them.</p>
      )}
    </CardShell>
  );
}

function periodLinks(active: UsagePeriod, tab: string) {
  return (
    <nav aria-label="Usage period" className="flex flex-wrap gap-1">
      {USAGE_PERIODS.filter((p) => p.key !== 'custom').map((p) => (
        <Link
          key={p.key}
          href={`/app/billing?tab=${tab}&period=${p.key}`}
          aria-current={active === p.key ? 'true' : undefined}
          className={cn(
            'rounded-full px-2.5 py-1 text-xs font-semibold',
            active === p.key
              ? 'bg-navy text-white'
              : 'bg-slate-100 text-slate-text hover:bg-slate-200',
          )}
        >
          {p.label}
        </Link>
      ))}
    </nav>
  );
}

function UsageDonutCard({ d, tab }: { d: CreditDashboard; tab: string }) {
  const u = d.usage.donut;
  return (
    <CardShell title="Credit Usage" id="usage-title" action={periodLinks(d.usage.period, tab)}>
      <p className="mb-2 text-xs text-slate-text">{u.label}</p>
      <div className="flex flex-wrap items-center gap-6">
        <Donut
          label="Credit usage"
          center={`${u.pct}%`}
          sub="used"
          segments={[
            { label: 'Credits used', value: u.used, color: CHART_COLORS[0]! },
            { label: 'Credits remaining', value: u.remaining, color: '#cbd5e1' },
          ]}
        />
        <Legend
          items={[
            { label: 'Credits used', value: fmt(u.used), color: CHART_COLORS[0]! },
            { label: 'Credits remaining', value: fmt(u.remaining), color: '#cbd5e1' },
            {
              label: u.pool === 'subscription' ? 'Billing period allowance' : 'Used + remaining',
              value: fmt(u.total),
              color: 'transparent',
            },
          ]}
        />
      </div>
    </CardShell>
  );
}

function ActivityCard({ d, tab }: { d: CreditDashboard; tab: string }) {
  const cats = d.usage.byCategory;
  return (
    <CardShell title="Usage by Activity" id="activity-title">
      {cats.length === 0 ? (
        <p className="text-sm text-slate-text">No credit usage recorded for this period.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-6">
          <Donut
            label="Credits used by activity"
            center={fmt(d.usage.used)}
            sub="credits"
            segments={cats.map((c, i) => ({
              label: c.label,
              value: c.credits,
              color: CHART_COLORS[i % 5]!,
            }))}
          />
          <Legend
            items={cats.map((c, i) => ({
              label: `${c.label} (${c.pct}%)`,
              value: fmt(c.credits),
              color: CHART_COLORS[i % 5]!,
              href: `/app/billing?tab=${tab === 'overview' ? (d.kind === 'organization' && d.access.finance ? 'transactions' : 'history') : tab}&type=credit_usage`,
            }))}
          />
        </div>
      )}
    </CardShell>
  );
}

// ---------------------------------------------------------------------------------------------
// Transactions

const STATUS_TONE: Record<string, 'neutral' | 'info' | 'success' | 'warning' | 'error'> = {
  completed: 'success',
  paid: 'success',
  processing: 'info',
  failed: 'error',
  expired: 'neutral',
  refunded: 'warning',
  partially_refunded: 'warning',
  disputed: 'error',
};
const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed',
  paid: 'Paid',
  processing: 'Processing',
  failed: 'Failed',
  expired: 'Abandoned',
  refunded: 'Refunded',
  partially_refunded: 'Partly refunded',
  disputed: 'Disputed',
};

export function TransactionsTable({
  rows,
  showMember,
  empty = 'No transactions yet.',
}: {
  rows: CreditTxn[];
  showMember: boolean;
  empty?: string;
}) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-text">{empty}</p>;
  const credits = (t: CreditTxn) =>
    t.credits === null ? '—' : `${t.credits > 0 ? '+' : ''}${fmt(t.credits)}`;
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Credit transactions</caption>
          <thead className="text-xs uppercase tracking-wide text-slate-text">
            <tr>
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Type</th>
              <th className="py-2 pr-3">Description</th>
              {showMember ? <th className="py-2 pr-3">Member</th> : null}
              <th className="py-2 pr-3 text-right">Credits</th>
              <th className="py-2 pr-3 text-right">Amount</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={`${t.type}-${t.id}`} className="border-t border-border">
                <td className="py-2.5 pr-3 whitespace-nowrap">{day(t.at)}</td>
                <td className="py-2.5 pr-3">{TXN_TYPE_LABEL[t.type]}</td>
                <td className="py-2.5 pr-3">{t.description}</td>
                {showMember ? <td className="py-2.5 pr-3">{t.memberName ?? '—'}</td> : null}
                <td
                  className={cn(
                    'py-2.5 pr-3 text-right tabular-nums',
                    t.credits !== null && t.credits > 0 ? 'text-success' : '',
                  )}
                >
                  {credits(t)}
                </td>
                <td className="py-2.5 pr-3 text-right tabular-nums">
                  {money(t.amountMinor, t.currency)}
                </td>
                <td className="py-2.5 pr-3">
                  <Badge tone={STATUS_TONE[t.status] ?? 'neutral'}>
                    {STATUS_LABEL[t.status] ?? t.status}
                  </Badge>
                </td>
                <td className="py-2.5">
                  <TxnActions t={t} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((t) => (
          <li key={`${t.type}-${t.id}`} className="rounded-xl border border-border p-3 text-sm">
            <div className="flex justify-between gap-2">
              <span className="font-semibold text-heading">{TXN_TYPE_LABEL[t.type]}</span>
              <span className="tabular-nums">{credits(t)}</span>
            </div>
            <p className="text-slate-text">
              {t.description}
              {showMember && t.memberName ? ` · ${t.memberName}` : ''}
            </p>
            <div className="mt-1 flex justify-between text-xs text-slate-text">
              <span>{day(t.at)}</span>
              <span>
                {money(t.amountMinor, t.currency)} · {STATUS_LABEL[t.status] ?? t.status}
              </span>
            </div>
            <TxnActions t={t} />
          </li>
        ))}
      </ul>
    </>
  );
}

function TxnActions({ t }: { t: CreditTxn }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold text-primary">View</summary>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-slate-text">
        <dt>Reference</dt>
        <dd className="break-all font-mono">{t.ref}</dd>
        {t.pool ? (
          <>
            <dt>Credit pool</dt>
            <dd>{t.pool}</dd>
          </>
        ) : null}
        {t.service ? (
          <>
            <dt>Service</dt>
            <dd>{t.service}</dd>
          </>
        ) : null}
      </dl>
      {t.receiptUrl ? (
        <a
          href={t.receiptUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-block text-primary underline"
        >
          View receipt
        </a>
      ) : null}
      {t.referenceType === 'document' && t.referenceId ? (
        <Link href={`/app/documents/${t.referenceId}`} className="ml-2 text-primary underline">
          Open document
        </Link>
      ) : null}
    </details>
  );
}

// ---------------------------------------------------------------------------------------------
// Overviews

export function IndividualOverview({
  d,
  canBuy,
  buyDisabledReason,
}: {
  d: CreditDashboard;
  canBuy: boolean;
  buyDisabledReason?: string;
}) {
  const rate = buyRate(d);
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <BalanceCard
        d={d}
        org={false}
        purchase={
          <BuyCreditsButton
            rate={rate}
            custom={false}
            accountName={d.workspace.name}
            available={d.balance.available}
            variant="gold"
            disabled={!canBuy}
          />
        }
      />
      <RateCard d={d} />
      <PlanCard d={d} />
      <UsageDonutCard d={d} tab="overview" />
      <ActivityCard d={d} tab="overview" />
      <PurchasePanel
        title="Purchase Credits"
        description="Add reusable Document Credits to your account anytime."
        rate={rate}
        custom={false}
        disabled={!canBuy}
        disabledReason={buyDisabledReason}
        accountName={d.workspace.name}
        available={d.balance.available}
      />
      <CardShell
        title="Recent Transactions"
        id="recent-title"
        className="lg:col-span-3"
        action={
          <Link
            href="/app/billing?tab=history"
            className="text-sm font-semibold text-primary underline"
          >
            View all
          </Link>
        }
      >
        <TransactionsTable rows={d.recent} showMember={false} />
      </CardShell>
    </div>
  );
}

function Delta({ cur, prev }: { cur: number; prev: number | undefined }) {
  if (prev === undefined || prev === 0) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const up = pct >= 0;
  return (
    <span
      className={cn('inline-flex items-center text-xs', up ? 'text-success' : 'text-slate-text')}
    >
      {up ? (
        <ArrowUpRight className="size-3" aria-hidden />
      ) : (
        <ArrowDownRight className="size-3" aria-hidden />
      )}
      {Math.abs(pct)}% vs last month
    </span>
  );
}

export function OrganizationOverview({
  d,
  canBuy,
  buyDisabledReason,
}: {
  d: CreditDashboard;
  canBuy: boolean;
  buyDisabledReason?: string;
}) {
  const rate = buyRate(d);
  const g = d.glance;
  const finance = d.access.finance;
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <BalanceCard
        d={d}
        org
        purchase={
          d.access.manage ? (
            <BuyCreditsButton
              rate={rate}
              custom
              accountName={d.workspace.name}
              available={d.balance.available}
              variant="gold"
              disabled={!canBuy}
            />
          ) : null
        }
      />
      <RateCard d={d} />
      {g ? (
        <CardShell title="This Month at a Glance" id="glance-title">
          <ul className="flex flex-col gap-3">
            {[
              {
                label: 'Documents Sent',
                v: g.documentsSent,
                p: g.previous?.documentsSent,
                href: '/app/documents?status=sent',
              },
              {
                label: 'Completed Signings',
                v: g.completed,
                p: g.previous?.completed,
                href: '/app/documents?status=completed',
              },
              {
                label: 'Credits Used',
                v: g.creditsUsed,
                p: g.previous?.creditsUsed,
                href: '/app/billing?tab=usage',
              },
            ].map((m) => (
              <li key={m.label}>
                <Link
                  href={m.href}
                  className="flex items-baseline justify-between gap-2 rounded hover:underline"
                >
                  <span className="text-sm text-slate-text">{m.label}</span>
                  <span className="flex flex-col items-end">
                    <span className="font-display text-2xl text-heading">{fmt(m.v)}</span>
                    <Delta cur={m.v} prev={m.p} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </CardShell>
      ) : (
        <PlanCard d={d} />
      )}
      <CardShell
        title="Credit Usage & Trends"
        id="trends-title"
        className="lg:col-span-2"
        action={
          finance ? (
            <Link
              href="/app/billing?tab=usage"
              className="text-sm font-semibold text-primary underline"
            >
              Reports
            </Link>
          ) : null
        }
      >
        <div className="grid items-center gap-4 md:grid-cols-[2fr_1fr]">
          <MonthBars data={d.trend} label="Credits used per month" />
          <div className="flex flex-col items-center gap-2">
            {d.allowance ? (
              <>
                <Donut
                  label="Billing period allowance utilization"
                  center={`${d.usage.donut.pct}%`}
                  sub="of allowance"
                  size={128}
                  segments={[
                    { label: 'Used', value: d.allowance.used, color: CHART_COLORS[0]! },
                    { label: 'Remaining', value: d.allowance.remaining, color: '#cbd5e1' },
                  ]}
                />
                <p className="text-center text-xs text-slate-text">
                  {fmt(d.allowance.used)} of {fmt(d.allowance.granted)} allowance credits used.
                  Resets {day(d.allowance.periodEnd)}.
                </p>
              </>
            ) : (
              <p className="text-center text-xs text-slate-text">
                No monthly allowance this period. Purchased credits carry forward and are tracked in
                the balance.
              </p>
            )}
          </div>
        </div>
      </CardShell>
      {d.allocation ? (
        <CardShell
          title="Team Credit Allocation"
          id="alloc-title"
          action={
            <AllocationManager
              canManage={d.access.manage}
              mode={d.allocation.mode}
              summary={{
                available: d.balance.available,
                assigned: d.allocation.assigned,
                unallocated: d.allocation.unallocated,
                usedThisPeriod: d.allocation.usedThisPeriod,
              }}
              members={d.allocation.members.map(memberForManager)}
            />
          }
        >
          <p className="mb-3 text-sm">
            Allocate and monitor Document Credits for your team members.
          </p>
          <ul className="flex flex-col gap-3">
            {d.allocation.members.slice(0, 5).map((m) => (
              <AllocRow key={m.userId} m={m} />
            ))}
          </ul>
        </CardShell>
      ) : (
        <ActivityCard d={d} tab="overview" />
      )}
      <CardShell
        title="Recent Transactions"
        id="recent-title"
        className="lg:col-span-2"
        action={
          <Link
            href={`/app/billing?tab=${finance ? 'transactions' : 'history'}`}
            className="text-sm font-semibold text-primary underline"
          >
            View all
          </Link>
        }
      >
        <TransactionsTable rows={d.recent} showMember={finance} />
      </CardShell>
      {d.access.manage ? (
        <PurchasePanel
          title="Purchase Additional Credits"
          description="Add more Document Credits to your organization for signing requests and supported document tools."
          rate={rate}
          custom
          disabled={!canBuy}
          disabledReason={buyDisabledReason}
          accountName={d.workspace.name}
          available={d.balance.available}
        />
      ) : (
        <CardShell title="Need more credits?" id="ask-title">
          <p className="text-sm">
            Only billing administrators can buy organization credits. Ask an owner, admin or billing
            administrator.
          </p>
        </CardShell>
      )}
    </div>
  );
}

export function memberForManager(m: MemberUsageRow) {
  return {
    userId: m.userId,
    name: m.name,
    role: m.role,
    allocType: m.allocType,
    isDefault: m.isDefault,
    limit: m.limit,
    used: m.used,
    remaining: m.remaining,
  };
}

function initials(name: string) {
  return name
    .replace(/\(.*\)/, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('');
}

function AllocRow({ m }: { m: MemberUsageRow }) {
  return (
    <li className="flex items-center gap-3">
      <span
        className="grid size-9 shrink-0 place-items-center rounded-full bg-soft-gold text-xs font-bold text-navy"
        aria-hidden
      >
        {initials(m.name)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex justify-between gap-2 text-sm">
          <span className="truncate font-semibold text-heading">{m.name}</span>
          <span className="shrink-0 tabular-nums text-slate-text">
            {m.limit !== null ? `${fmt(m.used)} / ${fmt(m.limit)}` : `${fmt(m.used)} used`}
          </span>
        </div>
        {m.pct !== null ? (
          <Progress pct={m.pct} label={`${m.name}: ${m.pct}% of allocation used`} />
        ) : (
          <p className="text-xs text-slate-text">
            {m.allocType === 'none' ? 'No spending access' : 'Shared organization pool'}
          </p>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------
// Other tabs

export function CreditsAllocationTab({ d }: { d: CreditDashboard }) {
  const a = d.allocation!;
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ['Available balance', d.balance.available],
          ['Allocated (remaining limits)', a.assigned],
          ['Unallocated', a.unallocated],
          ['Used this period', a.usedThisPeriod],
        ].map(([k, v]) => (
          <div
            key={k as string}
            className="rounded-2xl border border-border bg-white p-4 shadow-card"
          >
            <p className="text-xs text-slate-text">{k}</p>
            <p className="font-display text-2xl text-heading">{fmt(v as number)}</p>
          </div>
        ))}
      </div>
      <CardShell
        title="Team Credit Allocation"
        id="alloc-full"
        action={
          <AllocationManager
            canManage={d.access.manage}
            mode={a.mode}
            summary={{
              available: d.balance.available,
              assigned: a.assigned,
              unallocated: a.unallocated,
              usedThisPeriod: a.usedThisPeriod,
            }}
            members={a.members.map(memberForManager)}
          />
        }
      >
        <MembersTable members={a.members} />
      </CardShell>
    </div>
  );
}

const ALLOC_LABEL = {
  fixed: 'Fixed',
  monthly: 'Monthly',
  shared: 'Shared pool',
  none: 'No access',
};

export function MembersTable({
  members,
  detailed = false,
}: {
  members: MemberUsageRow[];
  detailed?: boolean;
}) {
  if (!members.length)
    return (
      <EmptyState icon={<Users className="size-6" />} title="No members yet">
        Invite your team in Team &amp; Settings.
      </EmptyState>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-text">
          <tr>
            <th className="py-2 pr-3">Member</th>
            <th className="py-2 pr-3">Role</th>
            {detailed ? <th className="py-2 pr-3">Status</th> : null}
            <th className="py-2 pr-3">Allocation</th>
            <th className="py-2 pr-3 text-right">Used</th>
            <th className="py-2 pr-3 text-right">Remaining</th>
            <th className="py-2 pr-3">Utilization</th>
            {detailed ? <th className="py-2 pr-3 text-right">Operations</th> : null}
            {detailed ? <th className="py-2 pr-3">Last activity</th> : null}
            {detailed ? <th className="py-2">Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.userId} className="border-t border-border">
              <td className="py-2.5 pr-3">
                <p className="font-semibold text-heading">{m.name}</p>
                <p className="text-xs text-slate-text">{m.email}</p>
              </td>
              <td className="py-2.5 pr-3">{m.role}</td>
              {detailed ? <td className="py-2.5 pr-3 capitalize">{m.status}</td> : null}
              <td className="py-2.5 pr-3">
                {ALLOC_LABEL[m.allocType]}
                {m.limit !== null ? ` · ${fmt(m.limit)}` : ''}
              </td>
              <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(m.used)}</td>
              <td className="py-2.5 pr-3 text-right tabular-nums">
                {m.remaining === null ? '—' : fmt(m.remaining)}
              </td>
              <td className="w-40 py-2.5 pr-3">
                {m.pct !== null ? (
                  <div className="flex items-center gap-2">
                    <Progress pct={m.pct} label={`${m.name}: ${m.pct}% used`} />
                    <span className="text-xs tabular-nums">{m.pct}%</span>
                  </div>
                ) : (
                  '—'
                )}
              </td>
              {detailed ? (
                <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(m.operations)}</td>
              ) : null}
              {detailed ? <td className="py-2.5 pr-3">{day(m.lastActivity)}</td> : null}
              {detailed ? (
                <td className="py-2.5">
                  <Link
                    href={`/app/billing?tab=members&member=${encodeURIComponent(m.userId)}`}
                    className="text-primary underline"
                  >
                    View usage
                  </Link>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function UsageReportsTab({ d }: { d: CreditDashboard }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <CardShell title="Credits Used per Month" id="rep-trend" className="lg:col-span-2">
        <MonthBars data={d.trend} label="Credits used per month, last 12 months" />
      </CardShell>
      <UsageDonutCard d={d} tab="usage" />
      <ActivityCard d={d} tab="usage" />
      <CardShell title="Summary" id="rep-sum" className="lg:col-span-2">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-slate-text">Credits used in period</dt>
            <dd className="font-display text-2xl">{fmt(d.usage.used)}</dd>
          </div>
          <div>
            <dt className="text-slate-text">Available now</dt>
            <dd className="font-display text-2xl">{fmt(d.balance.available)}</dd>
          </div>
          <div>
            <dt className="text-slate-text">Allocated to members</dt>
            <dd className="font-display text-2xl">{fmt(d.allocation?.assigned ?? 0)}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-slate-text">
          Reports show usage by service and member. They never include document titles, contents,
          signers or signatures.
        </p>
      </CardShell>
    </div>
  );
}

export function TxnFilterForm({
  tab,
  values,
  members,
}: {
  tab: string;
  values: Record<string, string | undefined>;
  members?: { userId: string; name: string }[];
}) {
  const types = Object.entries(TXN_TYPE_LABEL).filter(
    ([k]) => members || k !== 'allocation_adjustment',
  );
  return (
    <form method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm">
      <input type="hidden" name="tab" value={tab} />
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-text">Type</span>
        <select
          name="type"
          defaultValue={values.type ?? ''}
          className="rounded-md border border-border px-2 py-1.5"
        >
          <option value="">All types</option>
          {types.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-text">Credit pool</span>
        <select
          name="pool"
          defaultValue={values.pool ?? ''}
          className="rounded-md border border-border px-2 py-1.5"
        >
          <option value="">All pools</option>
          <option value="purchased">Purchased</option>
          <option value="subscription">Subscription allowance</option>
          <option value="promotional">Promotional</option>
        </select>
      </label>
      {members ? (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-text">Member</span>
          <select
            name="member"
            defaultValue={values.member ?? ''}
            className="rounded-md border border-border px-2 py-1.5"
          >
            <option value="">All members</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-text">From</span>
        <input
          type="date"
          name="from"
          defaultValue={values.from ?? ''}
          className="rounded-md border border-border px-2 py-1"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-text">To</span>
        <input
          type="date"
          name="to"
          defaultValue={values.to ?? ''}
          className="rounded-md border border-border px-2 py-1"
        />
      </label>
      <button type="submit" className={buttonClass('secondary', 'sm')}>
        Apply
      </button>
      <Link href={`/app/billing?tab=${tab}`} className="py-1.5 text-primary underline">
        Reset
      </Link>
    </form>
  );
}

export function Pager({
  tab,
  page,
  total,
  pageSize,
  query,
}: {
  tab: string;
  page: number;
  total: number;
  pageSize: number;
  query: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const href = (p: number) => `/app/billing?tab=${tab}${query}&page=${p}`;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm">
      <span className="text-slate-text">
        Page {page} of {pages} · {fmt(total)} entries
      </span>
      <span className="flex gap-2">
        {page > 1 ? (
          <Link href={href(page - 1)} className={buttonClass('secondary', 'sm')}>
            Previous
          </Link>
        ) : null}
        {page < pages ? (
          <Link href={href(page + 1)} className={buttonClass('secondary', 'sm')}>
            Next
          </Link>
        ) : null}
      </span>
    </nav>
  );
}

export function InvoicesTable({
  invoices,
}: {
  invoices: {
    id: string;
    number: string | null;
    status: string;
    description: string | null;
    amountDueCents: number;
    amountPaidCents: number;
    currency: string;
    hostedUrl: string | null;
    pdfUrl: string | null;
    periodStart: Date | null;
    periodEnd: Date | null;
    issuedAt: Date;
  }[];
}) {
  if (!invoices.length)
    return (
      <EmptyState icon={<Receipt className="size-6" />} title="No invoices available yet.">
        Invoices appear here once Stripe issues them. Spending credits never creates an invoice.
      </EmptyState>
    );
  const tone = (s: string) =>
    s === 'paid'
      ? 'success'
      : s === 'open'
        ? 'info'
        : s === 'void'
          ? 'neutral'
          : s === 'uncollectible'
            ? 'error'
            : 'neutral';
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-text">
          <tr>
            <th className="py-2 pr-3">Invoice</th>
            <th className="py-2 pr-3">Billing period</th>
            <th className="py-2 pr-3">Date</th>
            <th className="py-2 pr-3">Description</th>
            <th className="py-2 pr-3">Currency</th>
            <th className="py-2 pr-3 text-right">Amount</th>
            <th className="py-2 pr-3">Status</th>
            <th className="py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((i) => (
            <tr key={i.id} className="border-t border-border">
              <td className="py-2.5 pr-3 font-mono text-xs">{i.number ?? '—'}</td>
              <td className="py-2.5 pr-3">
                {i.periodStart ? `${day(i.periodStart)} – ${day(i.periodEnd)}` : '—'}
              </td>
              <td className="py-2.5 pr-3">{day(i.issuedAt)}</td>
              <td className="py-2.5 pr-3">{i.description ?? '—'}</td>
              <td className="py-2.5 pr-3">{i.currency.toUpperCase()}</td>
              <td className="py-2.5 pr-3 text-right tabular-nums">
                {formatCreditMoney(
                  i.status === 'paid' ? i.amountPaidCents : i.amountDueCents,
                  i.currency,
                )}
              </td>
              <td className="py-2.5 pr-3">
                <Badge tone={tone(i.status) as 'success'}>
                  {i.status[0]!.toUpperCase() + i.status.slice(1)}
                </Badge>
              </td>
              <td className="py-2.5">
                {i.hostedUrl ? (
                  <a
                    href={i.hostedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline"
                  >
                    View invoice
                  </a>
                ) : null}
                {i.pdfUrl ? (
                  <a
                    href={i.pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 text-primary underline"
                  >
                    Download PDF
                  </a>
                ) : null}
                {!i.hostedUrl && !i.pdfUrl ? (
                  <span className="text-xs text-slate-text">Not available</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
