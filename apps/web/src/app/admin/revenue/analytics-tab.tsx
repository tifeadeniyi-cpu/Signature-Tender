import {
  CATEGORY_LABEL,
  formatRevenue,
  getRevenueAnalytics,
  pctChange,
  rate,
  type AnalyticsWindow,
  type RevenueCategory,
} from '@st/core';
import { db } from '@/lib/db';
import { Panel } from '@/components/admin/charts';
import { GroupedBars, HBars, MoneyDonut, REV, RevLegend, TrendBars } from '@/components/admin/revenue-charts';
import { bucketLabel } from '../sections';
import { dayParam } from './overview-tab';
import type { RevTabProps } from './page';

const SERVICE_COLOR: Record<RevenueCategory, string> = {
  subscriptions: REV.navy,
  pay_per_document: REV.gold,
  credit_packs: '#7A2A4A',
  signature_studio: REV.green,
  api_usage: REV.blue,
  add_ons: REV.gray,
};
const ACCOUNT_TYPE_LABEL = {
  subscriber: 'Subscribers',
  pay_as_you_go: 'Pay as you go',
  individual: 'Individuals (Signature Studio)',
} as const;

function Metric({ label, value, sub, missing, info }: { label: string; value: string | null; sub?: string; missing?: string; info: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-ivory p-4" title={info}>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-text">{label}</p>
      {value == null ? (
        <>
          <p className="font-display text-xl text-slate-text">Not Available</p>
          {missing ? <p className="text-xs text-slate-text">Needs: {missing}</p> : null}
        </>
      ) : (
        <>
          <p className="font-display text-2xl tabular-nums text-heading">{value}</p>
          {sub ? <p className="text-xs text-slate-text">{sub}</p> : null}
        </>
      )}
      <p className="sr-only">{info}</p>
    </div>
  );
}

const netW = (w: AnalyticsWindow) => w.gross - w.refunds - w.chargebacks;

export async function AnalyticsTab({ p, userId, currency, href, permissions, cmp }: RevTabProps) {
  const a = await getRevenueAnalytics(db(), { userId }, p, currency);
  const cur = a.m.cur;
  const prev = a.m.cmp;
  const money = (n: number) => formatRevenue(n, a.currency);
  const compact = (n: number) => formatRevenue(n, a.currency, true);
  const canDetail = permissions.includes('revenue.view');
  const labels = a.series.map((s) => bucketLabel(s.start, p.bucket));
  const intervalHref = (i: number, extra: Record<string, string> = {}) => {
    if (!canDetail) return undefined;
    const s = a.series[i]!;
    const next = a.series[i + 1] ? new Date(a.series[i + 1]!.start) : p.to;
    return href('transactions', {
      range: 'custom',
      from: dayParam(new Date(s.start)),
      to: dayParam(new Date(next.getTime() - 86_400_000)),
      ...extra,
    });
  };
  const net = netW(cur);
  const growth = prev ? pctChange(net, netW(prev)) : null;
  const successRate = rate(cur.paid_count, cur.paid_count + cur.failed);
  const arpa = cur.paying_accounts ? Math.round(net / cur.paying_accounts) : null;
  const arpo = cur.paying_orgs ? Math.round(cur.org_gross / cur.paying_orgs) : null;
  const repeatRate = rate(cur.repeat_accounts, cur.paying_accounts);
  const retention = rate(a.subs_retained, a.subs_start);
  const feeRate = cur.fee_count && cur.fee_count === cur.paid_count_cur ? rate(cur.fees, cur.gross) : null;
  const studioRepeat = rate(a.studio_repeat_buyers, a.studio_buyers);
  const packsPerBuyer = cur.pack_buyers ? cur.pack_purchases / cur.pack_buyers : null;
  const services = a.services.filter((s) => s.gross !== 0 || s.net !== 0);
  const servicesNet = services.reduce((n, s) => n + s.net, 0);
  const planTotal = a.plans.reduce((n, x) => n + Math.max(x.net, 0), 0);
  const typeTotal = a.account_types.reduce((n, x) => n + Math.max(x.net, 0), 0);

  return (
    <>
      <p className="-mt-3 text-xs text-slate-text">
        Cash collected in {a.currency}, in UTC. Accounting revenue recognition is not set up, so these are collections, not recognized revenue.
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title="Revenue Growth"
          info="Net collections (gross minus refunds and chargebacks) per interval. Click a bar for its transactions."
          action={growth != null ? <span className={`text-sm font-semibold ${growth >= 0 ? 'text-success' : 'text-[#9D1737]'}`}>{growth >= 0 ? '+' : ''}{growth.toFixed(1)}% vs {cmp?.toLowerCase()}</span> : undefined}
        >
          <TrendBars
            caption="Net collections per interval"
            labels={labels}
            values={a.series.map((s) => s.net)}
            format={compact}
            tooltip={(i) => {
              const s = a.series[i]!;
              return [labels[i]!, `Gross: ${money(s.gross)}`, `Refunds: ${money(s.refunds)}`, `Chargebacks: ${money(s.chargebacks)}`, `Net: ${money(s.net)}`];
            }}
            href={canDetail ? (i) => intervalHref(i)! : undefined}
            tableHead={['Interval', 'Gross', 'Refunds', 'Chargebacks', 'Net']}
            tableRows={a.series.map((s, i) => [labels[i], money(s.gross), money(s.refunds), money(s.chargebacks), money(s.net)])}
          />
        </Panel>

        <Panel title="Revenue by Product" info="Net collections by product. A credit pack counts once, when bought.">
          <MoneyDonut
            caption="Net collections by product"
            center={compact(servicesNet)}
            centerLabel="Total net collections"
            format={money}
            segments={services.map((s) => ({
              label: CATEGORY_LABEL[s.category],
              value: s.net,
              color: SERVICE_COLOR[s.category],
              href: canDetail ? href('transactions', { category: s.category }) : undefined,
              detail: `gross ${money(s.gross)}`,
            }))}
          />
        </Panel>

        <Panel
          title="Recurring vs One-Time Revenue"
          info="Gross collections per interval from subscriptions (recurring) and from everything else (one-time: pay-per-document, credit packs, API credits, Signature Studio)."
          action={<RevLegend items={[{ label: 'Recurring', color: REV.navy }, { label: 'One-time', color: REV.gold }]} />}
        >
          <GroupedBars
            caption="Recurring and one-time gross collections per interval"
            labels={labels}
            format={compact}
            series={[
              { name: 'Recurring', color: REV.navy, values: a.series.map((s) => s.recurring), ...(canDetail ? { href: (i: number) => intervalHref(i, { category: 'subscriptions' })! } : {}) },
              { name: 'One-time', color: REV.gold, values: a.series.map((s) => s.one_time) },
            ]}
          />
        </Panel>

        <Panel title="Revenue by Plan" info="Net collections from each subscription plan in the period, with current subscriber counts.">
          <HBars
            empty="No subscription revenue in this period."
            color={REV.navy}
            rows={a.plans.map((x) => ({
              label: x.name,
              share: planTotal ? (Math.max(x.net, 0) / planTotal) * 100 : 0,
              value: money(x.net),
              extra: `${x.subscribers} subscriber${x.subscribers === 1 ? '' : 's'}`,
              href: canDetail ? href('subscriptions', { plan: x.code }) : undefined,
            }))}
          />
        </Panel>

        <Panel title="Revenue by Account Type" info="Subscribers are workspaces that had started a subscription by the time of the payment. Individuals are Signature Studio buyers, who pay as people rather than workspaces.">
          <HBars
            empty="No collections in this period."
            color={REV.gold}
            rows={a.account_types.map((x) => ({
              label: ACCOUNT_TYPE_LABEL[x.type],
              share: typeTotal ? (Math.max(x.net, 0) / typeTotal) * 100 : 0,
              value: money(x.net),
              extra: `${x.accounts} paying account${x.accounts === 1 ? '' : 's'}`,
            }))}
          />
        </Panel>

        <Panel
          title="Payment Success Rate"
          info="Successful payments ÷ (successful + failed attempts) per interval."
          action={<RevLegend items={[{ label: 'Successful', color: REV.green }, { label: 'Failed', color: REV.burgundy }]} />}
        >
          <p className="font-display text-3xl tabular-nums text-heading">{successRate == null ? '—' : `${successRate.toFixed(1)}%`}</p>
          <GroupedBars
            caption="Successful and failed payment attempts per interval"
            labels={labels}
            series={[
              { name: 'Successful', color: REV.green, values: a.series.map((s) => s.ok), ...(canDetail ? { href: (i: number) => intervalHref(i, { status: 'paid' })! } : {}) },
              { name: 'Failed', color: REV.burgundy, values: a.series.map((s) => s.failed), ...(canDetail ? { href: (i: number) => intervalHref(i, { status: 'failed' })! } : {}) },
            ]}
          />
        </Panel>

        <Panel
          title="Refund & Chargeback Trend"
          info="Money returned through refunds and lost to chargebacks per interval."
          action={<RevLegend items={[{ label: 'Refunds', color: REV.gold }, { label: 'Chargebacks', color: REV.burgundy }]} />}
          className="xl:col-span-2"
        >
          <GroupedBars
            caption="Refunds and chargebacks per interval"
            labels={labels}
            format={compact}
            series={[
              { name: 'Refunds', color: REV.gold, values: a.series.map((s) => s.refunds) },
              { name: 'Chargebacks', color: REV.burgundy, values: a.series.map((s) => s.chargebacks) },
            ]}
          />
        </Panel>
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-heading">Customer economics</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Metric label="Average Revenue per Account" value={arpa == null ? null : money(arpa)} sub={`${cur.paying_accounts} paying accounts`} missing="at least one paying account in the period" info="Net collections ÷ accounts (workspaces or individual buyers) that paid in the period." />
          <Metric label="Average Revenue per Organization" value={arpo == null ? null : money(arpo)} sub={`${cur.paying_orgs} paying organizations`} missing="at least one paying organization" info="Gross collections from workspaces ÷ workspaces that paid in the period." />
          <Metric label="Monthly Recurring Revenue" value={money(a.mrr)} info="Monthly price of every active or past-due subscription now." />
          <Metric label="Subscription Retention" value={retention == null ? null : `${retention.toFixed(1)}%`} sub={`${a.subs_retained} of ${a.subs_start} kept`} missing="subscriptions active at the start of the period" info="Subscriptions active at the start of the period that are still active at the end." />
          <Metric label="Repeat Purchase Rate" value={repeatRate == null ? null : `${repeatRate.toFixed(1)}%`} sub={`${cur.repeat_accounts} accounts paid more than once`} missing="paying accounts" info="Accounts with two or more payments in the period ÷ paying accounts." />
          <Metric label="Credit Packs per Buyer" value={packsPerBuyer == null ? null : packsPerBuyer.toFixed(2)} sub={`${cur.pack_purchases} packs, ${cur.pack_buyers} buyers`} missing="credit pack purchases" info="Credit pack purchases ÷ accounts that bought a pack in the period." />
          <Metric label="Signature Studio Repeat Buyers" value={studioRepeat == null ? null : `${studioRepeat.toFixed(1)}%`} sub={`${a.studio_repeat_buyers} of ${a.studio_buyers} buyers`} missing="Signature Studio buyers" info="Signature Studio buyers with more than one purchase, all time." />
          <Metric label="Payment Processing Cost" value={feeRate == null ? null : `${feeRate.toFixed(2)}%`} sub={feeRate == null ? undefined : `${money(cur.fees)} in Stripe fees`} missing={`Stripe fees for every payment (recorded for ${cur.fee_count} of ${cur.paid_count_cur})`} info="Stripe fees ÷ gross collections. Shown only when the fee is recorded for every payment in the period." />
          <Metric label="Customer Acquisition Cost" value={null} missing="marketing and sales spend, which is not recorded in Signature Tender" info="CAC needs actual acquisition spending. It is never estimated." />
          <Metric label="Customer Lifetime Value" value={null} missing="at least 12 months of retention history and gross margin (cost of service)" info="LTV needs churn measured over a long period and cost data. It is never estimated." />
          <Metric label="Gross Margin" value={null} missing="hosting, email and storage costs, which are not recorded in Signature Tender" info="Margin needs cost data. Only payment processing fees are known." />
          <Metric label="Recognized Revenue" value={null} missing="revenue recognition rules from your accountant" info="Subscriptions and unused credits would be recognized over time; that is not set up." />
        </div>
      </section>
    </>
  );
}
