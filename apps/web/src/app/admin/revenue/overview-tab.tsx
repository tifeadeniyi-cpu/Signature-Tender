import Link from 'next/link';
import {
  ArrowRight,
  BarChart3,
  CalendarCheck,
  CircleCheck,
  Coins,
  CreditCard,
  Info,
  Layers,
  RotateCcw,
  TriangleAlert,
  Wallet,
} from 'lucide-react';
import {
  ACTIVE_CATEGORIES,
  CATEGORY_LABEL,
  STATUS_LABEL,
  formatRevenue,
  getRevenueOverview,
  netOf,
  pctChange,
  rate,
  revenueInsights,
  type RevenueCategory,
} from '@st/core';
import { db } from '@/lib/db';
import { Kpi } from '@/components/admin/kpi';
import { Panel } from '@/components/admin/charts';
import {
  GroupedBars,
  HBars,
  MoneyDonut,
  REV,
  RevLegend,
  TrendBars,
} from '@/components/admin/revenue-charts';
import { Toggle, bucketLabel, fmtTime } from '../sections';
import type { RevTabProps } from './page';

const SERVICE_COLOR: Record<RevenueCategory, string> = {
  subscriptions: REV.navy,
  pay_per_document: REV.gold,
  credit_packs: '#7A2A4A',
  signature_studio: REV.green,
  api_usage: REV.blue,
  add_ons: REV.gray,
};

const TONE = {
  good: { Icon: CircleCheck, cls: 'text-success bg-success-bg', label: 'Favorable' },
  info: { Icon: Info, cls: 'text-heading bg-soft-gold', label: 'Information' },
  bad: { Icon: TriangleAlert, cls: 'text-[#9D1737] bg-[#F8E4E9]', label: 'Adverse' },
} as const;

const STATUS_DOT: Record<string, string> = {
  paid: REV.green,
  pending: REV.gold,
  processing: REV.gold,
  failed: REV.burgundy,
  expired: REV.gray,
  refunded: REV.gray,
  partially_refunded: REV.gray,
  disputed: REV.burgundy,
  duplicate: REV.gray,
};

export const dayParam = (d: Date) => d.toISOString().slice(0, 10);

export async function OverviewTab({ p, userId, permissions, currency, href, params, cmp, sp }: RevTabProps) {
  const o = await getRevenueOverview(db(), { userId }, p, currency);
  const k = o.kpi.cur;
  const c = o.kpi.cmp;
  const money = (n: number) => formatRevenue(n, o.currency);
  const compact = (n: number) => formatRevenue(n, o.currency, true);
  const net = netOf(k);
  const canDetail = permissions.includes('revenue.view');
  const metric = sp.metric === 'gross' || sp.metric === 'txn' ? sp.metric : 'net';
  const insights = revenueInsights(o, cmp ?? 'previous period');

  // Click-through for one chart interval: the transactions in that interval.
  const intervalHref = (i: number, extra: Record<string, string> = {}) => {
    const s = o.series[i]!;
    const start = new Date(s.start);
    const next = o.series[i + 1] ? new Date(o.series[i + 1]!.start) : p.to;
    const last = new Date(next.getTime() - 86_400_000);
    return canDetail
      ? href('transactions', { range: 'custom', from: dayParam(start), to: dayParam(last), ...extra })
      : href('analytics');
  };
  const labels = o.series.map((s) => bucketLabel(s.start, p.bucket));
  const trendValues = o.series.map((s) => (metric === 'txn' ? s.txn : metric === 'gross' ? s.gross : s.net));
  const trendCmp = c
    ? o.series.map((s) => (metric === 'txn' ? s.cmp_txn : metric === 'gross' ? s.cmp_gross : s.cmp_net))
    : null;
  const services = o.services.filter(
    (s) => ACTIVE_CATEGORIES.includes(s.category) || s.gross !== 0 || s.net !== 0,
  );
  const servicesNet = services.reduce((n, s) => n + s.net, 0);
  const subTotal = o.plans.reduce((n, x) => n + x.subscribers, 0);
  const subNet = o.plans.reduce((n, x) => n + x.net, 0);
  const subGrowth = pctChange(o.active_subs, o.active_subs_start);
  const cr = o.credits;
  const issued = cr.purchased + cr.allowance + cr.promotional + cr.referral + cr.admin_granted;
  const utilization = rate(cr.redeemed, issued);
  const outstanding = Object.values(cr.outstanding).reduce((n, v) => n + v, 0);
  const exportBase = new URLSearchParams(params);
  exportBase.set('tab', 'overview');

  return (
    <>
      <div className="-mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-text">
        <p>
          Calculated from payment records at {fmtTime(o.freshness.generated_at)} UTC. Periods are in
          UTC.{' '}
          {o.freshness.last_stripe_event
            ? `Last Stripe event received ${fmtTime(o.freshness.last_stripe_event)} UTC.`
            : 'No Stripe events received yet.'}
          {o.freshness.unprocessed_events > 0
            ? ` ${o.freshness.unprocessed_events} Stripe event(s) are waiting to be processed, so recent figures may be incomplete.`
            : ''}
        </p>
        {o.currencies.length > 1 ? (
          <Toggle
            label="Currency"
            base="/admin/revenue"
            params={params}
            name="currency"
            value={o.currency}
            options={['USD', ...o.currencies.filter((x) => x !== 'USD')].map((x) => [x, x] as const)}
          />
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Kpi
          label="Net Collected Revenue"
          value={money(net)}
          icon={<Coins className="size-5" />}
          change={c ? pctChange(net, netOf(c)) : null}
          compareLabel={cmp}
          sub={`Gross ${compact(k.gross)} − refunds ${compact(k.refunds)} − chargebacks ${compact(k.chargebacks)}`}
          info="Gross collected minus refunds completed and chargebacks lost in the period. Stripe processing fees are not deducted. Cash collected, not accounting revenue (recognition rules are not set up)."
          href={href('analytics')}
        />
        <Kpi
          label="Gross Collected Revenue"
          value={money(k.gross)}
          icon={<BarChart3 className="size-5" />}
          change={c ? pctChange(k.gross, c.gross) : null}
          compareLabel={cmp}
          info="Every paid customer payment in the period (credit packs, pay-per-document sends, subscription invoices, Signature Studio), before refunds, dated by payment."
          href={canDetail ? href('transactions') : href('analytics')}
        />
        <Kpi
          label="Total Transactions"
          value={k.txn.toLocaleString('en-US')}
          icon={<CreditCard className="size-5" />}
          change={c ? pctChange(k.txn, c.txn) : null}
          compareLabel={cmp}
          info="Paid payments in the period, all currencies, counted once per Stripe payment so webhook retries are never counted twice. Failed attempts are excluded."
          href={canDetail ? href('transactions') : href('analytics')}
        />
        <Kpi
          label="Active Subscriptions"
          value={o.active_subs.toLocaleString('en-US')}
          icon={<CalendarCheck className="size-5" />}
          change={subGrowth}
          compareLabel="Start of period"
          info="Subscriptions active or past due in Stripe right now, compared with the number active at the start of the selected period."
          href={canDetail ? href('subscriptions') : href('analytics')}
        />
        <Kpi
          label="Credits Sold"
          value={k.credits_sold.toLocaleString('en-US')}
          icon={<Layers className="size-5" />}
          change={c ? pctChange(k.credits_sold, c.credits_sold) : null}
          compareLabel={cmp}
          sub="Credits, not money"
          info="Document credits bought in credit packs during the period. A quantity of credits. Plan allowances, promotional and referral credits are not counted as sold."
          href={canDetail ? href('credits') : href('analytics')}
        />
        <Kpi
          label="Refunds / Disputes"
          value={money(k.refunds)}
          icon={<RotateCcw className="size-5" />}
          change={c ? pctChange(k.refunds, c.refunds) : null}
          compareLabel={cmp}
          goodWhenUp={false}
          sub={`${k.refund_count} refund${k.refund_count === 1 ? '' : 's'} · open disputes ${money(o.open_disputes.amount)} (${o.open_disputes.count}) · chargebacks ${money(k.chargebacks)} (${k.chargeback_count})`}
          info="Refunded amount: refunds Stripe completed in the period. Open dispute exposure: amount in disputes not yet decided (all time). Chargebacks: disputes lost in the period. Shown separately, never added together."
          href={canDetail ? href('refunds') : href('analytics')}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Panel
          title="Revenue Trend"
          info="Vertical bars per interval. Hover a bar for gross collections, refunds, chargebacks, net and transaction count; click it to see those transactions. The dashed outline is the comparison period."
          action={
            <div className="flex flex-wrap gap-2 print:hidden">
              <Toggle
                label="Measure"
                base="/admin/revenue"
                params={params}
                name="metric"
                value={metric}
                options={[
                  ['net', 'Net Collected'],
                  ['gross', 'Gross Collected'],
                  ['txn', 'Transactions'],
                ]}
              />
              <Toggle
                label="Interval"
                base="/admin/revenue"
                params={params}
                name="bucket"
                value={p.bucket}
                options={[
                  ['day', 'Daily'],
                  ['week', 'Weekly'],
                  ['month', 'Monthly'],
                ]}
              />
            </div>
          }
          className="xl:col-span-1"
        >
          <TrendBars
            caption={`Revenue trend: ${metric === 'txn' ? 'transactions' : metric === 'gross' ? 'gross collected' : 'net collected'} per ${p.bucket}`}
            labels={labels}
            values={trendValues}
            compare={trendCmp}
            format={metric === 'txn' ? (n) => Math.round(n).toLocaleString('en-US') : compact}
            tooltip={(i) => {
              const s = o.series[i]!;
              return [
                labels[i]!,
                `Gross collections: ${money(s.gross)}`,
                `Refunds: ${money(s.refunds)}`,
                `Chargebacks: ${money(s.chargebacks)}`,
                `Net collections: ${money(s.net)}`,
                `Transactions: ${s.txn}`,
                ...(c && s.cmp_net != null ? [`Comparison net: ${money(s.cmp_net)}`] : []),
              ];
            }}
            href={(i) => intervalHref(i)}
            tableHead={['Interval', 'Gross', 'Refunds', 'Chargebacks', 'Net', 'Transactions']}
            tableRows={o.series.map((s, i) => [
              labels[i],
              money(s.gross),
              money(s.refunds),
              money(s.chargebacks),
              money(s.net),
              s.txn,
            ])}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
            {c ? (
              <RevLegend
                items={[
                  { label: 'Selected period', color: REV.gold },
                  { label: cmp ?? 'Comparison', color: REV.royal, outline: true },
                ]}
              />
            ) : (
              <span />
            )}
            <a
              href={`/admin/revenue/export?${exportBase}&scope=trend`}
              className="text-xs font-semibold text-primary hover:underline"
            >
              Export chart data
            </a>
          </div>
        </Panel>

        <Panel
          title="Revenue by Service"
          info="Net collections by the product each payment bought. A credit pack counts once, when bought; spending its credits later is not counted again. Click a service to see its transactions."
        >
          <MoneyDonut
            caption="Revenue by service, net collected"
            center={compact(servicesNet)}
            centerLabel="Total net collections"
            format={money}
            segments={services.map((s) => ({
              label: CATEGORY_LABEL[s.category],
              value: s.net,
              color: SERVICE_COLOR[s.category],
              href: canDetail ? href('transactions', { category: s.category }) : undefined,
              detail: `${s.count} payments · gross ${money(s.gross)} · refunds ${money(s.refunds)} · chargebacks ${money(s.chargebacks)}`,
            }))}
          />
        </Panel>

        <Panel
          title="Key Insights"
          info="Calculated with fixed rules from the figures on this page. An insight appears only when there is enough data to compare."
        >
          {insights.length === 0 ? (
            <p className="rounded-lg bg-ivory px-3 py-8 text-center text-sm">
              Nothing notable: no metric moved enough against {cmp ? cmp.toLowerCase() : 'a comparison period'} to report.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {insights.map((i) => {
                const t = TONE[i.tone];
                return (
                  <li key={i.id}>
                    <Link
                      href={href(i.tab, i.filter)}
                      className="flex gap-3 rounded-xl bg-ivory p-3 transition-colors hover:bg-cream"
                    >
                      <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${t.cls}`}>
                        <t.Icon className="size-4" aria-hidden />
                        <span className="sr-only">{t.label}</span>
                      </span>
                      <span className="min-w-0 text-sm">
                        <span className="block font-semibold text-heading">{i.title}</span>
                        <span className="block text-xs">{i.detail}</span>
                        <span className="block text-[11px] text-slate-text">
                          {i.metric} · {i.change}
                          {i.severity !== 'low' ? ` · ${i.severity} severity` : ''}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Panel
          title="Transaction Volume"
          info="Counts per interval: successful payments, refunds completed and failed payment attempts. Counts only; money is on the Revenue Trend. Click a bar to see those transactions."
          action={
            <RevLegend
              items={[
                { label: 'Successful', color: REV.navy },
                { label: 'Refunded', color: REV.gold },
                { label: 'Failed', color: REV.burgundy },
              ]}
            />
          }
        >
          <GroupedBars
            caption="Transaction volume per interval"
            labels={labels}
            series={[
              { name: 'Successful', color: REV.navy, values: o.series.map((s) => s.txn), href: (i) => intervalHref(i, { status: 'paid' }) },
              { name: 'Refunded', color: REV.gold, values: o.series.map((s) => s.refunded_txn), href: (i) => intervalHref(i, { status: 'refunded' }) },
              { name: 'Failed', color: REV.burgundy, values: o.series.map((s) => s.failed_txn), href: (i) => intervalHref(i, { status: 'failed' }) },
            ]}
          />
          {c ? (
            <p className="text-xs text-slate-text">
              {k.txn} successful, {k.refund_count} refunded, {k.failed} failed vs. {c.txn}, {c.refund_count}, {c.failed} in the{' '}
              {cmp?.toLowerCase()}.
            </p>
          ) : null}
        </Panel>

        <Panel title="Subscriptions Overview" info="Subscriptions active in Stripe now, by plan. Click a plan to see its subscriptions.">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="shrink-0">
              <p className="font-display text-4xl text-heading tabular-nums">{o.active_subs}</p>
              <p className="text-xs">Active Subscriptions</p>
              {subGrowth != null ? (
                <p className={`text-sm font-semibold ${subGrowth >= 0 ? 'text-success' : 'text-[#9D1737]'}`}>
                  {subGrowth >= 0 ? '↑ +' : '↓ '}
                  {subGrowth.toFixed(1)}% <span className="text-xs font-normal text-slate-text">since start of period</span>
                </p>
              ) : (
                <p className="text-xs text-slate-text">
                  {o.active_subs_start} at start of period
                </p>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <HBars
                empty="No configured paid plans."
                rows={o.plans.map((x) => ({
                  label: x.name,
                  share: subTotal ? (x.subscribers / subTotal) * 100 : 0,
                  value: x.subscribers.toLocaleString('en-US'),
                  href: canDetail ? href('subscriptions', { plan: x.code }) : undefined,
                  detail: `${x.subscribers} active subscriber${x.subscribers === 1 ? '' : 's'}`,
                }))}
              />
            </div>
          </div>
        </Panel>

        <Panel
          title="Credits Overview"
          info="Credits Sold: bought in packs this period. Credits Used: spent on sends (reserved minus returned) this period. Credits Remaining: current balance across all accounts. Utilization: credits used ÷ credits issued this period (purchased, plan allowance, promotional, referral and admin grants) × 100."
        >
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-xl bg-ivory p-3 text-center">
              <p className="font-display text-3xl text-heading tabular-nums">{k.credits_sold.toLocaleString('en-US')}</p>
              <p className="text-xs">Credits Sold</p>
              {c ? (
                <p className="text-xs text-slate-text">vs. {c.credits_sold.toLocaleString('en-US')} before</p>
              ) : null}
            </div>
            <dl className="flex flex-col justify-center gap-2 text-sm">
              <div className="flex justify-between gap-2">
                <dt>Credits Used</dt>
                <dd className="font-semibold tabular-nums text-heading">{cr.redeemed.toLocaleString('en-US')}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>Credits Remaining</dt>
                <dd className="font-semibold tabular-nums text-heading">{outstanding.toLocaleString('en-US')}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>Utilization Rate</dt>
                <dd className="font-semibold tabular-nums text-heading">
                  {utilization == null ? '—' : `${utilization.toFixed(1)}%`}
                </dd>
              </div>
            </dl>
          </div>
          <p className="text-[11px] text-slate-text">
            Issued this period: {cr.purchased} purchased, {cr.allowance} plan allowance, {cr.promotional} promotional,{' '}
            {cr.referral} referral, {cr.admin_granted} admin. Expired {cr.expired}, reversed by refunds {cr.reversed}.
            Remaining: {cr.outstanding.purchased ?? 0} purchased (paid for), {cr.outstanding.allowance ?? 0} allowance,{' '}
            {cr.outstanding.referral ?? 0} referral (no cash value).
          </p>
          {canDetail ? (
            <Link href={href('credits')} className="text-xs font-semibold text-primary hover:underline">
              Open the credit ledger
            </Link>
          ) : null}
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        {canDetail ? (
          <Panel
            title="Recent Transactions"
            className="xl:col-span-2"
            action={
              <Link href={href('transactions')} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
                View All Transactions <ArrowRight className="size-4" aria-hidden />
              </Link>
            }
          >
            {o.recent && o.recent.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <caption className="sr-only">Recent transactions</caption>
                    <thead className="text-xs text-slate-text">
                      <tr>
                        <th scope="col" className="py-2 pr-3 font-semibold">Transaction Ref</th>
                        <th scope="col" className="py-2 pr-3 font-semibold">Date</th>
                        <th scope="col" className="py-2 pr-3 font-semibold">Account</th>
                        <th scope="col" className="py-2 pr-3 font-semibold">Product / Service</th>
                        <th scope="col" className="py-2 pr-3 text-right font-semibold">Amount</th>
                        <th scope="col" className="py-2 pr-3 font-semibold">Status</th>
                        <th scope="col" className="py-2 font-semibold">Provider</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {o.recent.map((t) => (
                        <tr key={t.id}>
                          <td className="py-2 pr-3">
                            <Link href={href('transactions', { txn: t.id })} className="whitespace-nowrap font-mono text-xs text-primary underline">
                              {t.ref}
                            </Link>
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(t.at)}</td>
                          <td className="py-2 pr-3 whitespace-nowrap font-mono text-xs">{t.account ?? '—'}</td>
                          <td className="py-2 pr-3">{t.product}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatRevenue(t.amount, t.currency)}</td>
                          <td className="py-2 pr-3">
                            <StatusBadge status={t.status} />
                          </td>
                          <td className="py-2">{t.provider}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="flex flex-col divide-y divide-border md:hidden">
                  {o.recent.map((t) => (
                    <li key={t.id} className="py-2">
                      <Link href={href('transactions', { txn: t.id })} className="flex justify-between gap-2 text-sm">
                        <span className="min-w-0">
                          <span className="block font-mono text-xs text-primary underline">{t.ref}</span>
                          <span className="block truncate">{t.product}</span>
                          <span className="block text-xs text-slate-text">
                            {fmtDate(t.at)} · {t.account ?? '—'}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block tabular-nums">{formatRevenue(t.amount, t.currency)}</span>
                          <StatusBadge status={t.status} />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="rounded-lg bg-ivory px-3 py-8 text-center text-sm">No transactions recorded yet.</p>
            )}
          </Panel>
        ) : null}

        <Panel
          title="Revenue by Plan (Subscriptions)"
          info="Net subscription collections in the period by plan (invoices paid minus refunds), sorted by revenue. One-off purchases by accounts on any plan are counted under their own product, never here."
          className={canDetail ? '' : 'xl:col-span-3'}
        >
          <HBars
            color={REV.navy}
            empty="No configured paid plans."
            rows={[...o.plans]
              .sort((a, b) => b.net - a.net || b.subscribers - a.subscribers)
              .map((x) => ({
                label: x.name,
                share: subNet > 0 ? (Math.max(0, x.net) / subNet) * 100 : 0,
                value: money(x.net),
                extra: `${x.subscribers} subscriber${x.subscribers === 1 ? '' : 's'}`,
                href: canDetail ? href('subscriptions', { plan: x.code }) : href('analytics', { plan: x.code }),
                detail: `Gross ${money(x.gross)}, refunds ${money(x.refunds)}`,
              }))}
          />
          {subNet === 0 ? (
            <p className="text-xs text-slate-text">No subscription payments in this period.</p>
          ) : null}
        </Panel>
      </div>

      {o.fees.charges_with_fee > 0 ? (
        <p className="text-xs text-slate-text">
          Stripe processing fees recorded for {o.fees.charges_with_fee} payment(s) in this period: {money(o.fees.fees)}.
          Fees are not deducted from the figures above; see Revenue Analytics for net payouts.
        </p>
      ) : null}
    </>
  );
}

export const fmtDate = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
      <span className="size-2 rounded-full" style={{ background: STATUS_DOT[status] ?? REV.gray }} aria-hidden />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}
