import Link from 'next/link';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatLedgerMoney, getDailyClosing, parseDay } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { PrintButton } from '@/components/admin/print-button';
import { fmtDateTime, fmtDay } from '../../revenue/ui';
import { nf, usd } from '../bits';

export const metadata = { title: 'Daily financial closing' };
export const dynamic = 'force-dynamic';

const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The daily closing summary: how much money came in, credits sold and used, what customers
 * bought, and what still needs reconciling. For daily monitoring and month-end checks.
 */
export default async function ClosingPage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const { user } = await requireAdmin('revenue.view', 'ledger_closing');
  const day = parseDay((await searchParams).day);
  const c = await getDailyClosing(db(), { userId: user.id }, day);
  const today = new Date().toISOString().slice(0, 10);
  const range = `range=custom&from=${day}&to=${day}`;
  const row = (label: string, value: string, href?: string) => (
    <div className="flex items-center justify-between gap-3 py-2">
      <dt className="text-slate-text">{label}</dt>
      <dd className="text-right font-semibold tabular-nums text-heading">
        {href ? (
          <Link href={href} className="underline">
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
    </div>
  );
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Link href="/admin/ledger" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline print:hidden">
        <ArrowLeft className="size-4" aria-hidden /> Sales &amp; Usage Ledger
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Daily Financial Closing</h1>
          <p className="mt-1 text-sm">
            {fmtDay(`${day}T00:00:00Z`)} (UTC) ·{' '}
            <span className={c.closed ? 'text-success' : 'text-heading'}>{c.closed ? 'Closed' : 'Day in progress'}</span>
          </p>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          <Link href={`?day=${shift(day, -1)}`} className="rounded-lg border border-border p-2 hover:bg-cream" aria-label="Previous day">
            <ChevronLeft className="size-4" aria-hidden />
          </Link>
          <form method="get">
            <label className="sr-only" htmlFor="day">Day</label>
            <input id="day" type="date" name="day" defaultValue={day} max={today} className="h-9 rounded-lg border border-border px-2 text-sm" />
            <button type="submit" className="ml-1 h-9 rounded-lg bg-primary px-3 text-sm font-semibold text-white">Go</button>
          </form>
          {day < today ? (
            <Link href={`?day=${shift(day, 1)}`} className="rounded-lg border border-border p-2 hover:bg-cream" aria-label="Next day">
              <ChevronRight className="size-4" aria-hidden />
            </Link>
          ) : null}
          <PrintButton className="h-9 rounded-lg border border-border px-3 text-sm font-semibold">Print / PDF</PrintButton>
        </div>
      </div>

      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Money in</h2>
        <dl className="divide-y divide-border text-sm">
          {c.received.length === 0 ? row('Payments received', formatLedgerMoney(0, 'USD')) : null}
          {c.received.map((r) => row(`Payments received in ${r.currency} (${nf(r.count)})`, formatLedgerMoney(r.gross, r.currency), `/admin/ledger?tab=sales&${range}&currency=${r.currency}`))}
          {c.received.length > 1 ? row('All currencies, USD equivalent', usd(c.usd_received)) : null}
          {c.refunds.map((r) => row(`Refunds and chargebacks in ${r.currency} (${nf(r.count)})`, formatLedgerMoney(-r.amount, r.currency), `/admin/ledger?tab=sales&${range}&event=refund`))}
          {row('Completed payments', nf(c.payments))}
          {row('Failed payments (not sales)', nf(c.failed), `/admin/ledger?tab=sales&${range}&event=payment_failure`)}
          {row('Pending payments (not yet sales)', nf(c.pending_payments), `/admin/ledger?tab=sales&${range}&event=payment_pending`)}
        </dl>
      </section>

      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Credits and services</h2>
        <dl className="divide-y divide-border text-sm">
          {row('Credits sold', nf(c.credits_sold), `/admin/ledger?tab=credits&${range}&event=credit_purchase`)}
          {row('Credits used (net of returns)', nf(c.credits_used), `/admin/ledger?tab=credits&${range}&event=credit_redemption`)}
          {row('Promotional and referral credits issued', nf(c.credits_promotional))}
          {row('Services executed', nf(c.services), `/admin/ledger?tab=usage&${range}`)}
          {c.by_service.map((s) => row(`· ${s.service}`, nf(s.count)))}
        </dl>
      </section>

      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Still to reconcile</h2>
        <dl className="divide-y divide-border text-sm">
          {row('Open exceptions (all days)', nf(c.open_exceptions), '/admin/ledger?tab=reconciliation&recon=exception')}
          {row('Raised on this day', nf(c.open_exceptions_today))}
          {row('Last reconciliation', c.last_reconciliation ? `${fmtDateTime(c.last_reconciliation.at)} · ${nf(c.last_reconciliation.exceptions)} found` : 'Not run yet')}
        </dl>
      </section>
      <p className="text-xs text-slate-text">
        Cash is shown in each original currency and never added across currencies. Payouts to the bank are not revenue and appear under Reconciliation.
      </p>
    </div>
  );
}
