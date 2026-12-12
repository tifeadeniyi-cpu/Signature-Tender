import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  BookOpenCheck,
  CalendarCheck,
  ChevronDown,
  ChevronRight,
  Download,
  Settings2,
  TrendingUp,
} from 'lucide-react';
import {
  CREDIT_BUCKETS,
  LEDGER_EVENTS,
  LEDGER_FILTER_KEYS,
  LEDGER_NOT_TRACKED,
  LEDGER_SERVICES,
  LEDGER_TABS,
  LEDGER_TAB_LABEL,
  RECON_STATUSES,
  formatCredits,
  formatLedgerMoney,
  formatMicros,
  getDailyClosing,
  getLedgerEntry,
  getLedgerRecon,
  ledgerSavedViews,
  listLedger,
  pageOf,
  parseDay,
  parseLedgerTab,
  resolvePeriod,
  type LedgerList,
  type LedgerRow,
  type LedgerTab,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { PeriodFilter } from '@/components/admin/period-filter';
import { ConfigurableTable, type ColDef, type RowDef } from '../revenue/configurable-table';
import { ReconcileButton } from '../revenue/money-forms';
import { Stat, fmtDateTime, fmtDay } from '../revenue/ui';
import { filterParams } from '../sections';
import { deleteViewAction, saveViewAction } from './actions';
import { EntryModal } from './entry-modal';
import { LedgerPager, LedgerStatus, nf, statusLabel, usd } from './bits';

export const metadata = { title: 'Sales & Usage Ledger' };
export const dynamic = 'force-dynamic';

type Search = Record<string, string | undefined>;

const BASE = '/admin/ledger';

export default async function LedgerPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const tab = parseLedgerTab(sp.tab);
  const { user, access } = await requireAdmin('revenue.view', `ledger_${tab}`);
  const actor = { userId: user.id };
  const p = resolvePeriod(sp);

  // Everything that defines the current view lives in the URL, so it can be saved and exported.
  const params = filterParams(p, sp);
  if (tab !== 'all') params.set('tab', tab);
  for (const k of LEDGER_FILTER_KEYS) if (sp[k]) params.set(k, sp[k]!);
  if (sp.size) params.set('size', sp.size);
  const href = (extra: Record<string, string | null>) => {
    const q = new URLSearchParams(params);
    q.delete('page');
    for (const [k, v] of Object.entries(extra)) {
      if (v == null || v === '') q.delete(k);
      else q.set(k, v);
    }
    return `${BASE}?${q}`;
  };
  const day = parseDay(sp.day);
  const filter = Object.fromEntries(LEDGER_FILTER_KEYS.map((k) => [k, sp[k]]));

  const [list, closing, recon, entry, views] = await Promise.all([
    listLedger(db(), actor, tab, p, { ...filter, page: tab === 'reconciliation' ? '1' : sp.page, size: tab === 'reconciliation' ? '25' : sp.size }),
    getDailyClosing(db(), actor, day),
    tab === 'reconciliation' ? getLedgerRecon(db(), actor, p, { status: sp.recon, page: sp.page, size: sp.size }) : Promise.resolve(null),
    sp.entry ? getLedgerEntry(db(), actor, sp.entry) : Promise.resolve(null),
    ledgerSavedViews(db(), actor),
  ]);
  const { page, size } = pageOf(sp.page, sp.size);
  const exportQ = new URLSearchParams(params);
  exportQ.set('tab', tab);
  const entryHref = (id: string) => {
    const q = new URLSearchParams(params);
    if (sp.page) q.set('page', sp.page);
    q.set('entry', id);
    return `${BASE}?${q}`;
  };
  const closeEntry = (() => {
    const q = new URLSearchParams(params);
    if (sp.page) q.set('page', sp.page);
    return `${BASE}?${q}`;
  })();

  return (
    <div className="flex flex-col gap-6">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-text">
        Founder Admin / Billing &amp; Revenue
      </p>
      <div className="-mt-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="mt-1 hidden size-12 items-center justify-center rounded-xl bg-cream text-heading sm:flex" aria-hidden>
            <BookOpenCheck className="size-7" />
          </span>
          <div>
            <h1 className="font-display text-3xl">Sales &amp; Usage Ledger</h1>
            <p className="mt-1 text-sm">
              Track incoming sales, credit purchases, service usage, rewards, refunds, and reconciliation, line by line.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2 print:hidden">
          <PeriodFilter
            action={BASE}
            range={p.range}
            compare={p.compare}
            from={sp.from}
            to={sp.to}
            keep={Object.fromEntries([...params.entries()].filter(([k]) => !['range', 'compare', 'from', 'to'].includes(k)))}
          />
          <details className="relative">
            <summary className="inline-flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-heading hover:bg-cream">
              <Download className="size-4" aria-hidden /> Export <ChevronDown className="size-4" aria-hidden />
            </summary>
            <div className="absolute right-0 z-20 mt-1 flex w-64 flex-col rounded-xl border border-border bg-white p-1 text-sm shadow-lg">
              <a href={`${BASE}/export?${exportQ}`} className="rounded-lg px-3 py-2 hover:bg-cream">
                CSV: {LEDGER_TAB_LABEL[tab]}
              </a>
              <a href={`${BASE}/export?${exportQ}&format=excel`} className="rounded-lg px-3 py-2 hover:bg-cream">
                Excel (XLSX): {LEDGER_TAB_LABEL[tab]}
              </a>
              <span className="px-3 py-1 text-xs text-slate-text">Exports follow the filters shown and are logged.</span>
            </div>
          </details>
          <ReconcileButton />
        </div>
      </div>

      <nav aria-label="Ledger reports" className="flex flex-wrap gap-2 text-sm print:hidden">
        <Link href={`${BASE}/closing?day=${day}`} className="inline-flex items-center gap-1 rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-heading hover:bg-cream">
          <CalendarCheck className="size-4" aria-hidden /> Daily closing
        </Link>
        <Link href={`${BASE}/profitability?${filterParams(p, sp)}`} className="inline-flex items-center gap-1 rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-heading hover:bg-cream">
          <TrendingUp className="size-4" aria-hidden /> Profitability
        </Link>
        <Link href={`${BASE}/settings`} className="inline-flex items-center gap-1 rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-heading hover:bg-cream">
          <Settings2 className="size-4" aria-hidden /> Costs &amp; alert thresholds
        </Link>
        <Link href="/admin/revenue/alerts" className="inline-flex items-center gap-1 rounded-lg border border-border bg-white px-3 py-1.5 font-semibold text-heading hover:bg-cream">
          Finance alerts
        </Link>
      </nav>

      <Kpis list={list} />

      <ClosingBand closing={closing} day={day} />

      <nav aria-label="Ledger sections" className="-mx-1 overflow-x-auto print:hidden">
        <ul className="flex min-w-max gap-2 p-1">
          {LEDGER_TABS.map((t) => (
            <li key={t}>
              <Link
                href={href({ tab: t === 'all' ? null : t })}
                aria-current={t === tab ? 'page' : undefined}
                className={`block whitespace-nowrap rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors ${
                  t === tab ? 'border-gold bg-gold text-heading shadow-card' : 'border-border bg-white text-heading hover:bg-cream'
                }`}
              >
                {LEDGER_TAB_LABEL[t]} ({nf(list.counts[t] ?? 0)})
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <section className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-4 shadow-card">
        {tab === 'reconciliation' && recon ? (
          <ReconTab recon={recon} sp={sp} params={params} href={href} entryHref={entryHref} page={page} size={size} />
        ) : (
          <>
            <Filters tab={tab} sp={sp} params={params} list={list} />
            <SavedViews views={views} params={params} />
            <LedgerTable tab={tab} rows={list.rows} entryHref={entryHref} />
            <LedgerPager base={BASE} params={params} total={list.total} page={page} size={size} label={LEDGER_TAB_LABEL[tab]} />
            <NotTracked tab={tab} />
          </>
        )}
      </section>

      {sp.entry ? <EntryModal entry={entry} close={closeEntry} canManage={access.permissions.includes('revenue.manage')} userId={user.id} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function Kpis({ list }: { list: LedgerList }) {
  const k = list.kpi;
  const multi = k.by_currency.length > 1;
  const byCur = (pick: (c: LedgerList['kpi']['by_currency'][number]) => number) =>
    k.by_currency.length ? k.by_currency.map((c) => formatLedgerMoney(pick(c), c.currency)).join(' · ') : 'No sales';
  const usdNote = k.usd.missing_rates ? ` · ${k.usd.missing_rates} without a USD rate` : '';
  const one = k.by_currency[0];
  const value = (usdCents: number, pick: (c: LedgerList['kpi']['by_currency'][number]) => number) =>
    multi ? usd(usdCents) : one ? formatLedgerMoney(pick(one), one.currency) : '$0.00';
  const outstanding = k.outstanding ?? {};
  const cost = k.service_cost;
  return (
    <div className="flex flex-col gap-3">
      <h2 className="sr-only">Cash</h2>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-text">Cash</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat
          label="Gross Sales"
          value={value(k.usd.gross, (c) => c.gross)}
          sub={multi ? `USD equivalent · ${byCur((c) => c.gross)}${usdNote}` : 'Before refunds and fees'}
          info="Completed payments in the period, before refunds and fees, by payment date. Failed and pending payments are excluded. Promotional credits are never cash. With several currencies, the headline is a USD reporting equivalent and each currency is listed."
        />
        <Stat
          label="Net Sales"
          value={value(k.usd.gross - k.usd.refunds, (c) => c.gross - c.refunds)}
          sub={multi ? `USD equivalent · ${byCur((c) => c.gross - c.refunds)}` : 'After refunds, before costs'}
          info="Gross sales less refunds Stripe completed and chargebacks lost in the period. Stripe fees and service costs are not deducted."
        />
        <Stat label="Collected Payments" value={nf(k.successful)} sub="Completed purchases" info="Purchases Stripe confirmed through a verified webhook in the period." />
        <Stat
          label="Refunds"
          value={value(k.usd.refunds, (c) => c.refunds)}
          sub={multi ? `USD equivalent · ${byCur((c) => c.refunds)}` : 'Completed refunds and lost chargebacks'}
          info="Refunds Stripe completed, and disputes lost, in the period, by refund date."
        />
        <Stat
          label="Payment Processing Fees"
          value={k.fees.length ? k.fees.map((f) => formatLedgerMoney(f.fees, f.currency)).join(' · ') : '—'}
          sub={k.fees_missing ? `${k.fees_missing} payment(s) without a reported fee yet` : 'Stripe fees, in the currency Stripe settled in'}
          info="Stripe's processing fees from each charge's balance transaction. Fees are charged in the settlement currency, so they are shown in it rather than converted."
        />
        <Stat
          label="Est. Service Processing Costs"
          value={cost?.micros != null ? formatMicros(cost.micros) : 'Not tracked yet'}
          sub={cost?.micros != null ? (cost.verified ? 'Verified vendor invoices' : `Estimate · ${nf(cost.priced_ops)} ${cost.priced_ops === 1 ? 'operation' : 'operations'} priced`) : 'Add unit costs in Costs & alert thresholds'}
          info="Processing cost of the services executed in the period, from the unit costs entered in settings. Estimates are labelled as estimates; only figures marked as vendor invoices count as verified."
          href="/admin/ledger/settings"
        />
      </div>
      <h2 className="sr-only">Credits</h2>
      <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-slate-text">Credits and transactions</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat label="Credits Sold" value={nf(k.credits_sold)} sub={`+${nf(k.credits_granted_plan)} subscription credits granted`} info="Credits granted for paid credit purchases in the period. Subscription allowances are shown separately." />
        <Stat label="Credits Redeemed" value={nf(k.credits_redeemed)} sub={k.credits_expired ? `${nf(k.credits_expired)} expired` : 'Net of credits returned'} info="Credits spent on services in the period, less credits returned when a request was cancelled under the cancellation policy." />
        <Stat
          label="Outstanding Credit Balances"
          value={nf(Object.values(outstanding).reduce((a, b) => a + b, 0))}
          sub={CREDIT_BUCKETS.map(([b, l]) => `${l.split(' ')[0]} ${nf(outstanding[b] ?? 0)}`).join(' · ')}
          info="Credits customers hold right now (not limited to the period). Purchased credits are a prepaid obligation, tracked apart from current-period revenue."
        />
        <Stat label="Promotional Credits Issued" value={nf(k.credits_promotional)} sub="Promotional and referral, no cash value" info="Promotional and referral credits granted in the period. They are never counted as sales." />
        <Stat label="Successful Transactions" value={nf(k.successful)} sub={k.pending ? `${nf(k.pending)} pending` : 'Completed payments'} info="Completed payments in the period. Pending payments are not counted until Stripe confirms them." />
        <Stat label="Failed Transactions" value={nf(k.failed)} sub="Never counted as sales" info="Payment attempts Stripe reported as failed in the period." />
      </div>
    </div>
  );
}

function ClosingBand({ closing: c, day }: { closing: Awaited<ReturnType<typeof getDailyClosing>>; day: string }) {
  const received = c.received.length ? c.received.map((r) => formatLedgerMoney(r.gross, r.currency)).join(' · ') : formatLedgerMoney(0, 'USD');
  const refunds = c.refunds.length ? c.refunds.map((r) => formatLedgerMoney(r.amount, r.currency)).join(' · ') : formatLedgerMoney(0, 'USD');
  const cell = (label: string, v: ReactNode) => (
    <div className="flex flex-col gap-1 border-border px-3 py-2 sm:border-l first:sm:border-l-0">
      <span className="text-xs text-slate-text">{label}</span>
      <span className="font-display text-xl text-heading tabular-nums">{v}</span>
    </div>
  );
  return (
    <section aria-labelledby="closing-title" className="rounded-2xl border border-soft-gold bg-ivory p-4 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="closing-title" className="flex items-center gap-2 font-display text-xl">
          <CalendarCheck className="size-5 text-gold" aria-hidden /> Daily Financial Closing — {fmtDay(`${day}T00:00:00Z`)}
          <span className={`rounded-full px-2 py-0.5 font-sans text-xs font-semibold ${c.closed ? 'bg-success-bg text-success' : 'bg-soft-gold text-heading'}`}>
            {c.closed ? 'Closed' : 'Open (day in progress)'}
          </span>
        </h2>
        <Link href={`/admin/ledger/closing?day=${day}`} className="inline-flex items-center gap-1 text-sm font-semibold text-primary underline">
          View daily summary <ChevronRight className="size-4" aria-hidden />
        </Link>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-y-2 rounded-xl bg-white/70 sm:grid-cols-3 lg:grid-cols-6">
        {cell('Payments received', received)}
        {cell('Credits sold', nf(c.credits_sold))}
        {cell('Credits used', nf(c.credits_used))}
        {cell('Services executed', nf(c.services))}
        {cell('Refunds', refunds)}
        {cell(
          'Reconciliation',
          c.open_exceptions ? (
            <Link href="/admin/ledger?tab=reconciliation&recon=exception" className="text-[#9D1737] underline">
              {nf(c.open_exceptions)} open
            </Link>
          ) : (
            <span className="text-success">✓ No exceptions</span>
          ),
        )}
      </div>
      <p className="mt-2 text-xs text-slate-text">Day boundaries in UTC (the reporting time zone until a business time zone is set).</p>
    </section>
  );
}

const sel = 'h-9 rounded-lg border border-border bg-white px-2 text-sm text-heading';
function Select({ name, label, value, options }: { name: string; label: string; value?: string; options: readonly (readonly [string, string])[] }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
      {label}
      <select name={name} defaultValue={value ?? ''} className={sel}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
function Text({ name, label, value, placeholder, width = 'w-36' }: { name: string; label: string; value?: string; placeholder?: string; width?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
      {label}
      <input name={name} defaultValue={value ?? ''} placeholder={placeholder} maxLength={120} className={`${sel} ${width}`} />
    </label>
  );
}

function Filters({ tab, sp, params, list }: { tab: LedgerTab; sp: Search; params: URLSearchParams; list: LedgerList }) {
  const events =
    tab === 'sales' ? LEDGER_EVENTS.sales : tab === 'credits' ? LEDGER_EVENTS.credits : tab === 'usage' ? LEDGER_EVENTS.usage : [...LEDGER_EVENTS.sales, ...LEDGER_EVENTS.credits, ...LEDGER_EVENTS.usage];
  const keep = [...params.entries()].filter(([k]) => !(LEDGER_FILTER_KEYS as readonly string[]).includes(k));
  const anyMore = ['country', 'status', 'provider', 'method', 'customer', 'doc', 'credit', 'ref'].some((k) => sp[k]);
  return (
    <form method="get" action={BASE} className="flex flex-col gap-2 print:hidden" aria-label="Ledger filters">
      {keep.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="flex flex-wrap items-end gap-2">
        <Text name="q" label="Search" value={sp.q} placeholder="Transaction ID, customer, email, service or document…" width="w-72" />
        <Select name="event" label="Event type" value={sp.event} options={[['', 'All events'], ...events]} />
        <Select name="service" label="Service" value={sp.service} options={[['', 'All services'], ...LEDGER_SERVICES]} />
        <Select name="currency" label="Currency" value={sp.currency} options={[['', 'All currencies'], ...list.facets.currencies.map((c) => [c, c] as const)]} />
        <Select name="org" label="Organization" value={sp.org} options={[['', 'All organizations'], ...list.facets.orgs.map((o) => [o.id, o.name] as const)]} />
        <Select name="sort" label="Sort" value={sp.sort} options={[['', 'Newest first'], ['oldest', 'Oldest first'], ['amount', 'Largest amount'], ['credits', 'Largest credit change']]} />
        <button type="submit" className="h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:opacity-90">
          Apply
        </button>
        <Link href={`${BASE}${tab === 'all' ? '' : `?tab=${tab}`}`} className="h-9 rounded-lg px-3 py-2 text-sm font-semibold text-primary hover:underline">
          Clear
        </Link>
      </div>
      <details open={anyMore}>
        <summary className="cursor-pointer text-sm font-semibold text-heading">More filters</summary>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Select name="country" label="Country" value={sp.country} options={[['', 'All countries'], ...list.facets.countries.map((c) => [c, c] as const)]} />
          <Select name="status" label="Transaction status" value={sp.status} options={[['', 'All statuses'], ['paid', 'Paid'], ['partially_refunded', 'Partially refunded'], ['refunded', 'Refunded'], ['disputed', 'Disputed'], ['failed', 'Failed'], ['pending', 'Pending'], ['succeeded', 'Refund completed'], ['posted', 'Credit posted'], ['sent', 'Request sent'], ['completed', 'Request completed'], ['cancelled', 'Request cancelled']]} />
          <Select name="provider" label="Payment provider" value={sp.provider} options={[['', 'All'], ['stripe', 'Stripe'], ['internal', 'Internal (credits)']]} />
          <Select name="method" label="Payment type" value={sp.method} options={[['', 'All'], ...list.facets.methods.map((m) => [m, m] as const)]} />
          <Select name="credit" label="Credit type" value={sp.credit} options={[['', 'All credit types'], ...CREDIT_BUCKETS]} />
          <Text name="ref" label="Transaction / reference ID" value={sp.ref} placeholder="TRX-…, LED-…, REQ-…" />
          <Text name="doc" label="Document reference" value={sp.doc} placeholder="DOC-…" />
          <Text name="customer" label="Customer ID" value={sp.customer} placeholder="User id" />
        </div>
      </details>
    </form>
  );
}

function SavedViews({ views, params }: { views: Awaited<ReturnType<typeof ledgerSavedViews>>; params: URLSearchParams }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm print:hidden">
      <span className="text-xs font-semibold text-slate-text">Saved views:</span>
      {views.length === 0 ? <span className="text-xs text-slate-text">none yet</span> : null}
      {views.map((v) => (
        <span key={v.id} className="inline-flex items-center gap-1 rounded-full border border-border bg-ivory px-2 py-0.5">
          <Link href={`${BASE}?${new URLSearchParams(v.params)}`} className="font-semibold text-primary hover:underline">
            {v.name}
          </Link>
          <form action={deleteViewAction}>
            <input type="hidden" name="id" value={v.id} />
            <button type="submit" aria-label={`Delete saved view ${v.name}`} className="px-1 text-slate-text hover:text-heading">
              ×
            </button>
          </form>
        </span>
      ))}
      <form action={saveViewAction} className="ml-auto flex items-center gap-1">
        <input type="hidden" name="params" value={params.toString()} />
        <input name="name" required maxLength={60} placeholder="Name this view" aria-label="Saved view name" className="h-8 w-40 rounded-lg border border-border px-2 text-xs" />
        <button type="submit" className="h-8 rounded-lg border border-border px-2 text-xs font-semibold text-heading hover:bg-cream">
          Save view
        </button>
      </form>
    </div>
  );
}

const ALL_COLS: ColDef[] = [
  { key: 'txn', label: 'Transaction ID', mono: true },
  { key: 'at', label: 'Date & Time' },
  { key: 'event', label: 'Event' },
  { key: 'customer', label: 'Customer' },
  { key: 'email', label: 'Customer Email', optional: true },
  { key: 'org', label: 'Organization' },
  { key: 'service', label: 'Service' },
  { key: 'method', label: 'Payment Method', optional: true },
  { key: 'currency', label: 'Original Currency', optional: true },
  { key: 'gross', label: 'Amount', numeric: true },
  { key: 'tax', label: 'Tax', numeric: true, optional: true },
  { key: 'refund', label: 'Refund Amount', numeric: true, optional: true },
  { key: 'fee', label: 'Payment Fee', numeric: true, optional: true },
  { key: 'net', label: 'Net Payment', numeric: true, optional: true },
  { key: 'usd', label: 'USD Equivalent', numeric: true, optional: true },
  { key: 'credits', label: 'Credits (Δ)', numeric: true },
  { key: 'status', label: 'Status' },
  { key: 'source', label: 'Source Record', optional: true, mono: true },
  { key: 'reference', label: 'Reference ID', mono: true, optional: true },
];
const USAGE_COLS: ColDef[] = [
  { key: 'txn', label: 'Operation ID', mono: true },
  { key: 'at', label: 'Started' },
  { key: 'customer', label: 'Customer' },
  { key: 'org', label: 'Organization' },
  { key: 'service', label: 'Service' },
  { key: 'doc', label: 'Document', mono: true },
  { key: 'funding', label: 'Paid with' },
  { key: 'credits', label: 'Credits Charged', numeric: true },
  { key: 'status', label: 'Status' },
  { key: 'reference', label: 'Reference ID', mono: true },
];
const CREDIT_COLS: ColDef[] = [
  { key: 'txn', label: 'Ledger Entry ID', mono: true },
  { key: 'at', label: 'Timestamp' },
  { key: 'org', label: 'Account / Wallet' },
  { key: 'event', label: 'Credit Category' },
  { key: 'bucket', label: 'Credit Type' },
  { key: 'credits', label: 'Credit Delta', numeric: true },
  { key: 'before', label: 'Before', numeric: true },
  { key: 'after', label: 'After', numeric: true },
  { key: 'actor', label: 'Actor' },
  { key: 'note', label: 'Reason', wrap: true },
  { key: 'reference', label: 'Source Event ID', mono: true },
  { key: 'idempotency', label: 'Idempotency Key', mono: true, optional: true },
];
const FUNDING: Record<string, string> = { credit: 'Credit', paid: 'Paid per request', complimentary: 'Complimentary', unpaid: 'Awaiting payment' };
const BUCKET: Record<string, string> = Object.fromEntries(CREDIT_BUCKETS);

function amountOf(r: LedgerRow) {
  if (r.kind === 'sale') return r.gross ? formatLedgerMoney(r.gross, r.currency, true) : r.event === 'payment_failure' ? 'Failed' : '—';
  if (r.kind === 'refund' || r.kind === 'dispute') return r.refund ? formatLedgerMoney(-r.refund, r.currency) : '—';
  return '—';
}

function LedgerTable({ tab, rows, entryHref }: { tab: LedgerTab; rows: LedgerRow[]; entryHref: (id: string) => string }) {
  const cols = tab === 'usage' ? USAGE_COLS : tab === 'credits' ? CREDIT_COLS : ALL_COLS;
  const defs: RowDef[] = rows.map((r) => ({
    key: r.id,
    href: entryHref(r.id),
    linkKey: 'txn',
    title: `${r.event_label} · ${r.customer ?? r.org ?? ''}`,
    subtitle: fmtDateTime(r.at),
    amount: r.kind === 'credit' || r.kind === 'usage' ? formatCredits(r.credits) : amountOf(r),
    status: r.status,
    cells: {
      txn: r.txn,
      at: fmtDateTime(r.at),
      event: r.event_label,
      customer: r.customer,
      email: r.email,
      org: r.org,
      service: r.service ? r.service_label : '—',
      method: r.method,
      currency: r.currency,
      gross: amountOf(r),
      tax: r.kind === 'sale' && r.gross ? 'Not collected' : '—',
      refund: r.refund ? formatLedgerMoney(r.refund, r.currency) : '—',
      fee: r.fee != null ? formatLedgerMoney(r.fee, r.fee_currency) : r.kind === 'sale' && r.gross && !r.fee_known ? 'Not reported yet' : '—',
      net: r.net != null ? formatLedgerMoney(r.net, r.currency) : '—',
      usd: r.usd != null ? usd(r.usd) : '—',
      credits: formatCredits(r.credits),
      before: r.before != null ? nf(r.before) : '—',
      after: r.after != null ? nf(r.after) : '—',
      status: statusLabel(r.status),
      source: r.source,
      reference: r.reference,
      doc: r.doc,
      funding: r.funding ? (FUNDING[r.funding] ?? r.funding) : '—',
      bucket: r.bucket ? (BUCKET[r.bucket] ?? r.bucket) : '—',
      actor: r.actor ?? 'System',
      note: r.note,
      idempotency: r.idempotency,
    },
  }));
  return <ConfigurableTable id={`ledger-${tab}`} caption={LEDGER_TAB_LABEL[tab]} columns={cols} rows={defs} empty="No ledger records match these filters in this period." />;
}

function NotTracked({ tab }: { tab: LedgerTab }) {
  const items =
    tab === 'usage' ? LEDGER_NOT_TRACKED.services : tab === 'credits' ? LEDGER_NOT_TRACKED.credits : tab === 'sales' ? LEDGER_NOT_TRACKED.events : [...LEDGER_NOT_TRACKED.events, ...LEDGER_NOT_TRACKED.services];
  return (
    <p className="rounded-lg bg-ivory px-3 py-2 text-xs text-slate-text">
      Not tracked yet (the product doesn&apos;t record these today): {items.join(', ')}. They appear here once those features record usage.
      Tax is shown as &quot;Not collected&quot; because Stripe Tax is off.
    </p>
  );
}

function ReconTab({
  recon,
  sp,
  params,
  href,
  entryHref,
  page,
  size,
}: {
  recon: NonNullable<Awaited<ReturnType<typeof getLedgerRecon>>>;
  sp: Search;
  params: URLSearchParams;
  href: (extra: Record<string, string | null>) => string;
  entryHref: (id: string) => string;
  page: number;
  size: number;
}) {
  const LABEL = { matched: 'Matched', pending: 'Pending', exception: 'Exception', resolved: 'Resolved' } as const;
  const TONE = { matched: 'bg-success-bg text-success', pending: 'bg-soft-gold text-heading', exception: 'bg-[#F8E4E9] text-[#9D1737]', resolved: 'bg-ivory text-heading' } as const;
  const run = recon.last_run;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {RECON_STATUSES.map((s) => (
          <Link key={s} href={href({ recon: sp.recon === s ? null : s })} className={`rounded-xl border p-3 ${sp.recon === s ? 'border-gold' : 'border-border'}`}>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[s]}`}>{LABEL[s]}</span>
            <p className="mt-1 font-display text-2xl tabular-nums">{nf(recon.summary[s] ?? 0)}</p>
          </Link>
        ))}
      </div>
      <p className="text-xs text-slate-text">
        Each purchase in the period is matched against its Stripe charge (amount and currency), and credit packs against the credits granted.
        Last run: {run?.at ? `${fmtDateTime(run.at)}, ${nf(run.checked)} checked, ${nf(run.exceptions)} exceptions` : 'never'}. The check also runs daily at 05:00 UTC.
      </p>

      <section aria-labelledby="queue-title" className="flex flex-col gap-2">
        <h3 id="queue-title" className="font-display text-lg">Exception queue ({recon.queue.length})</h3>
        {recon.queue.length === 0 ? (
          <p className="rounded-lg bg-success-bg px-3 py-2 text-sm text-success">No open exceptions.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {recon.queue.map((q) => (
              <li key={q.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${q.severity === 'critical' ? TONE.exception : q.severity === 'warning' ? TONE.pending : TONE.resolved}`}>{q.severity}</span>
                  <span className="font-semibold">{q.title}</span>
                  {q.detail ? <span className="block text-xs text-slate-text">{q.detail}</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs">
                  {q.sale ? (
                    <Link href={entryHref(q.sale)} scroll={false} className="text-primary underline">
                      Open record
                    </Link>
                  ) : null}
                  <Link href="/admin/revenue/alerts" className="text-primary underline">
                    Resolve
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-slate-text">Resolving needs a note and is recorded in the audit trail (Finance alerts).</p>
      </section>

      <section aria-labelledby="match-title" className="flex flex-col gap-2">
        <h3 id="match-title" className="font-display text-lg">Purchases and their match</h3>
        <ConfigurableTable
          id="ledger-recon"
          caption="Reconciliation by purchase"
          columns={[
            { key: 'txn', label: 'Transaction ID', mono: true },
            { key: 'at', label: 'Date' },
            { key: 'product', label: 'Purchase', wrap: true },
            { key: 'amount', label: 'Order', numeric: true },
            { key: 'charged', label: 'Stripe charged', numeric: true },
            { key: 'credits', label: 'Credits bought / granted', numeric: true },
            { key: 'recon', label: 'Status' },
            { key: 'why', label: 'Why', wrap: true },
          ]}
          rows={recon.rows.map((r) => ({
            key: r.id,
            href: entryHref(r.id),
            linkKey: 'txn',
            title: r.product,
            subtitle: fmtDateTime(r.at),
            amount: formatLedgerMoney(r.amount, r.currency),
            status: LABEL[r.recon],
            cells: {
              txn: r.txn,
              at: fmtDateTime(r.at),
              product: r.product,
              amount: formatLedgerMoney(r.amount, r.currency),
              charged: r.charged == null ? '—' : formatLedgerMoney(r.charged, r.currency),
              credits: r.credits_bought == null ? '—' : `${nf(r.credits_bought)} / ${nf(r.credits_granted ?? 0)}`,
              recon: LABEL[r.recon],
              why: r.why,
            },
          }))}
          empty="No purchases in this period."
        />
        <LedgerPager base={BASE} params={params} total={recon.total} page={page} size={size} label="Reconciliation" />
      </section>

      <section aria-labelledby="payout-title" className="grid gap-3 lg:grid-cols-2">
        <div>
          <h3 id="payout-title" className="font-display text-lg">Stripe payouts</h3>
          <p className="text-xs text-slate-text">Money moved from Stripe to the bank. A payout is not revenue: it is cash already counted when it was paid.</p>
          {recon.payouts.length === 0 ? (
            <p className="mt-2 rounded-lg bg-ivory px-3 py-4 text-sm">No payouts recorded yet. They arrive from Stripe payout events and the daily reconciliation.</p>
          ) : (
            <ul className="mt-2 divide-y divide-border rounded-xl border border-border text-sm">
              {recon.payouts.map((p) => (
                <li key={p.id} className="flex justify-between gap-2 px-3 py-2">
                  <span className="font-mono text-xs">{p.id}</span>
                  <span>{p.arrival ? fmtDay(p.arrival) : '—'}</span>
                  <span className="tabular-nums">{formatLedgerMoney(p.amount, p.currency)}</span>
                  <LedgerStatus status={p.status} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="font-display text-lg">Net settled by Stripe in the period</h3>
          <p className="text-xs text-slate-text">After Stripe fees, in the settlement currency, for comparison with payouts.</p>
          <ul className="mt-2 divide-y divide-border rounded-xl border border-border text-sm">
            {recon.net_settled.length === 0 ? <li className="px-3 py-4">No settled charges recorded in this period.</li> : null}
            {recon.net_settled.map((n) => (
              <li key={n.currency} className="flex justify-between px-3 py-2">
                <span>{n.currency}</span>
                <span className="tabular-nums">{formatLedgerMoney(n.net, n.currency)}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
