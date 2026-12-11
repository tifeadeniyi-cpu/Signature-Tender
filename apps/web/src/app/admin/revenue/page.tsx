import Link from 'next/link';
import { BellRing, Coins, Download, ChevronDown } from 'lucide-react';
import {
  COMPARE_LABEL,
  REVENUE_TABS,
  REVENUE_TAB_LABEL,
  parseCurrency,
  parseRevenueTab,
  resolvePeriod,
  type Period,
  type RevenueTab,
} from '@st/core';
import { requireAdmin } from '@/lib/session';
import { PeriodFilter } from '@/components/admin/period-filter';
import { PrintButton } from '@/components/admin/print-button';
import { filterParams } from '../sections';
import { OverviewTab } from './overview-tab';
import { withBucket } from './params';
import { TransactionsTab } from './transactions-tab';
import { SubscriptionsTab } from './subscriptions-tab';
import { CreditsTab } from './credits-tab';
import { RefundsTab } from './refunds-tab';
import { AnalyticsTab } from './analytics-tab';

export const metadata = { title: 'Transactions & Revenue' };

export type RevSearch = Record<string, string | undefined>;

/** Tabs that show transaction-level records need revenue.view; the rest need aggregates only. */
const DETAIL_TABS: RevenueTab[] = ['transactions', 'subscriptions', 'credits', 'refunds'];
/** Tabs built so far; each later one is added here as it ships. */
const BUILT: RevenueTab[] = [...REVENUE_TABS];

export interface RevTabProps {
  p: Period;
  sp: RevSearch;
  userId: string;
  permissions: string[];
  currency: string;
  /** A link to a tab with the current filters, plus extra parameters. */
  href: (tab: RevenueTab, extra?: Record<string, string>) => string;
  params: URLSearchParams;
  cmp: string | null;
}

export default async function RevenuePage({ searchParams }: { searchParams: Promise<RevSearch> }) {
  const sp = await searchParams;
  let tab = parseRevenueTab(sp.tab);
  if (!BUILT.includes(tab)) tab = 'overview';
  const { user, access } = await requireAdmin(
    DETAIL_TABS.includes(tab) ? 'revenue.view' : 'revenue.aggregates',
    `revenue_${tab}`,
  );
  const p = withBucket(resolvePeriod(sp), sp.bucket);
  const currency = parseCurrency(sp.currency);
  const filters = filterParams(p, sp);
  if (currency !== 'USD') filters.set('currency', currency);
  const href = (t: RevenueTab, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams(filters);
    if (t !== 'overview') q.set('tab', t);
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return `/admin/revenue?${q}`;
  };
  const params = new URLSearchParams(filters);
  if (tab !== 'overview') params.set('tab', tab);
  if (sp.bucket) params.set('bucket', p.bucket);
  if (sp.metric) params.set('metric', sp.metric);
  const props: RevTabProps = {
    p,
    sp,
    userId: user.id,
    permissions: access.permissions,
    currency,
    href,
    params,
    cmp: p.compare === 'none' ? null : COMPARE_LABEL[p.compare],
  };
  const visible = REVENUE_TABS.filter(
    (t) =>
      BUILT.includes(t) &&
      (!DETAIL_TABS.includes(t) || access.permissions.includes('revenue.view')),
  );
  const exportQ = new URLSearchParams(filters);
  exportQ.set('tab', tab);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            className="mt-1 hidden size-12 items-center justify-center rounded-xl bg-cream text-heading sm:flex"
            aria-hidden
          >
            <Coins className="size-7" />
          </span>
          <div>
            <h1 className="font-display text-3xl">Transactions &amp; Revenue</h1>
            <p className="mt-1 text-sm">
              Monitor revenue, transactions, subscriptions, credits, and financial performance
              across Signature Tender.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2 print:hidden">
          <PeriodFilter
            action="/admin/revenue"
            range={p.range}
            compare={p.compare}
            from={sp.from}
            to={sp.to}
            keep={{
              ...(tab === 'overview' ? {} : { tab }),
              ...(currency !== 'USD' ? { currency } : {}),
            }}
          />
          <Link
            href="/admin/revenue/alerts"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-heading hover:bg-cream"
          >
            <BellRing className="size-4" aria-hidden /> Alerts
          </Link>
          <details className="relative">
            <summary className="inline-flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg bg-gold px-4 text-sm font-semibold text-heading hover:bg-soft-gold">
              <Download className="size-4" aria-hidden /> Export report
              <ChevronDown className="size-4" aria-hidden />
            </summary>
            <div className="absolute right-0 z-20 mt-1 flex w-64 flex-col rounded-xl border border-border bg-white p-1 text-sm shadow-lg">
              <a
                href={`/admin/revenue/export?${exportQ}`}
                className="rounded-lg px-3 py-2 hover:bg-cream"
              >
                CSV: {REVENUE_TAB_LABEL[tab]}
              </a>
              <a
                href={`/admin/revenue/export?${exportQ}&format=excel`}
                className="rounded-lg px-3 py-2 hover:bg-cream"
              >
                Excel: {REVENUE_TAB_LABEL[tab]}
                <span className="block text-xs text-slate-text">A CSV file that opens in Excel</span>
              </a>
              <PrintButton className="rounded-lg px-3 py-2 text-left hover:bg-cream">
                PDF: print or save this tab
              </PrintButton>
            </div>
          </details>
        </div>
      </div>

      <nav aria-label="Transactions & Revenue sections" className="-mx-1 overflow-x-auto print:hidden">
        <ul className="flex min-w-max gap-1 rounded-xl border border-border bg-white p-1">
          {visible.map((t) => (
            <li key={t}>
              <Link
                href={href(t)}
                aria-current={t === tab ? 'page' : undefined}
                className={`block whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
                  t === tab ? 'bg-gold text-heading' : 'text-heading hover:bg-cream'
                }`}
              >
                {REVENUE_TAB_LABEL[t]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {tab === 'overview' ? <OverviewTab {...props} /> : null}
      {tab === 'transactions' ? <TransactionsTab {...props} /> : null}
      {tab === 'subscriptions' ? <SubscriptionsTab {...props} /> : null}
      {tab === 'credits' ? <CreditsTab {...props} /> : null}
      {tab === 'refunds' ? <RefundsTab {...props} /> : null}
      {tab === 'analytics' ? <AnalyticsTab {...props} /> : null}
    </div>
  );
}
