import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { formatLedgerMoney, formatMicros, getLedgerProfit, resolvePeriod } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { PeriodFilter } from '@/components/admin/period-filter';
import { nf, usd } from '../bits';

export const metadata = { title: 'Profitability' };
export const dynamic = 'force-dynamic';

const th = 'py-2 pr-3 text-left text-xs font-semibold text-slate-text';
const td = 'py-2 pr-3 tabular-nums';

/**
 * Profitability: gross sales, refunds, fees and net cash per currency; contribution per service
 * from founder-entered cost figures, clearly labelled as estimates unless backed by vendor
 * invoices. Payouts and prepaid credit obligations are shown apart from earned revenue.
 */
export default async function ProfitPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user } = await requireAdmin('revenue.view', 'ledger_profit');
  const p = resolvePeriod(sp);
  const r = await getLedgerProfit(db(), { userId: user.id }, p);
  const prepaid = r.prepaid ?? {};
  return (
    <div className="flex flex-col gap-5">
      <Link href="/admin/ledger" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> Sales &amp; Usage Ledger
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Profitability</h1>
          <p className="mt-1 text-sm">Cash basis. Recognized revenue (accrual) is not set up; prepaid credits are tracked as an obligation below.</p>
        </div>
        <PeriodFilter action="/admin/ledger/profitability" range={p.range} compare={p.compare} from={sp.from} to={sp.to} />
      </div>

      <section className="overflow-x-auto rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Sales by original currency</h2>
        <table className="mt-2 w-full min-w-[560px] text-sm">
          <thead><tr><th className={th}>Currency</th><th className={th}>Gross sales</th><th className={th}>Refunds</th><th className={th}>Taxes collected</th><th className={th}>Net sales</th><th className={th}>Gross, USD equivalent</th></tr></thead>
          <tbody className="divide-y divide-border">
            {r.by_currency.length === 0 ? <tr><td className={td} colSpan={6}>No sales in this period.</td></tr> : null}
            {r.by_currency.map((c) => (
              <tr key={c.currency}>
                <td className={td}>{c.currency}</td>
                <td className={td}>{formatLedgerMoney(c.gross, c.currency)}</td>
                <td className={td}>{formatLedgerMoney(-c.refunds, c.currency)}</td>
                <td className={td}>Not collected</td>
                <td className={td}>{formatLedgerMoney(c.net_sales, c.currency)}</td>
                <td className={td}>{usd(c.usd_gross)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {r.usd_missing ? <p className="mt-2 text-xs text-[#9D1737]">{nf(r.usd_missing)} record(s) have no USD rate yet, so USD totals leave them out.</p> : null}
      </section>

      <section className="overflow-x-auto rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Net cash receipts (Stripe settlement)</h2>
        <p className="text-xs text-slate-text">What reached the Stripe balance, in the currency Stripe settled in: settled amount less processing fees less refunds.</p>
        <table className="mt-2 w-full min-w-[520px] text-sm">
          <thead><tr><th className={th}>Settlement currency</th><th className={th}>Settled</th><th className={th}>Processing fees</th><th className={th}>Refunds</th><th className={th}>Net cash receipts</th></tr></thead>
          <tbody className="divide-y divide-border">
            {r.settlement.map((s) => (
              <tr key={s.currency}>
                <td className={td}>{s.currency}</td>
                <td className={td}>{formatLedgerMoney(s.settled, s.currency)}</td>
                <td className={td}>{formatLedgerMoney(-s.fees, s.currency)}{s.unknown ? ` (${s.unknown} not reported)` : ''}</td>
                <td className={td}>{formatLedgerMoney(-s.refunds, s.currency)}</td>
                <td className={td}>{formatLedgerMoney(s.net_cash, s.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-text">
          Paid out to the bank in this period: {r.payouts.length ? r.payouts.map((x) => formatLedgerMoney(x.amount, x.currency)).join(' · ') : 'no payouts recorded'}. Payouts move cash already counted; they are not earnings.
        </p>
      </section>

      <section className="overflow-x-auto rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Contribution by service (USD equivalent)</h2>
        <table className="mt-2 w-full min-w-[720px] text-sm">
          <thead><tr><th className={th}>Service</th><th className={th}>Gross</th><th className={th}>Refunds</th><th className={th}>Payment fees</th><th className={th}>Operations</th><th className={th}>Processing cost</th><th className={th}>Estimated gross contribution</th></tr></thead>
          <tbody className="divide-y divide-border">
            {r.by_service.map((s) => {
              const cost = s.cost_micros == null ? null : Math.round(s.cost_micros / 1e4);
              const contribution = s.usd_gross == null && !s.operations ? null : (s.usd_gross ?? 0) - (s.usd_refunds ?? 0) - (s.usd_fees ?? 0) - (cost ?? 0);
              return (
                <tr key={s.service}>
                  <td className={td}>{s.label}</td>
                  <td className={td}>{usd(s.usd_gross)}</td>
                  <td className={td}>{usd(s.usd_refunds == null ? null : -s.usd_refunds)}</td>
                  <td className={td}>{usd(s.usd_fees == null ? null : -s.usd_fees)}</td>
                  <td className={td}>{nf(s.operations)}</td>
                  <td className={td}>{s.cost_micros == null ? (s.operations ? 'Not tracked yet' : '—') : `${formatMicros(s.cost_micros)} (${s.cost_basis === 'vendor_invoice' ? 'verified' : 'estimate'})`}</td>
                  <td className={td}>{contribution == null ? '—' : `${usd(contribution)}${cost != null && s.cost_basis !== 'vendor_invoice' ? ' (est.)' : ''}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-text">
          Sales of credit packs and subscriptions are listed under their own service; the sends they pay for show as operations under Send for signature. AI processing costs: not tracked yet (no AI tools in the product).{' '}
          <Link href="/admin/ledger/settings" className="underline">Enter unit costs</Link>.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <h2 className="font-display text-xl">By country</h2>
          <ul className="mt-2 divide-y divide-border text-sm">
            {r.by_country.map((c) => (
              <li key={c.country} className="flex justify-between py-1.5"><span>{c.country}</span><span className="tabular-nums">{usd(c.usd_gross)} · {nf(c.payments)} payments</span></li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-text">Billing country the buyer confirmed at checkout; &quot;—&quot; is a purchase made before countries were recorded.</p>
        </section>
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <h2 className="font-display text-xl">Outstanding prepaid credits</h2>
          <p className="text-xs text-slate-text">Credits customers hold now. Purchased credits are paid for but not yet used: an obligation, not current-period revenue.</p>
          <dl className="mt-2 divide-y divide-border text-sm">
            {[['purchased', 'Purchased'], ['allowance', 'Subscription allowance'], ['referral', 'Promotional / referral (no cash value)']].map(([k, l]) => (
              <div key={k} className="flex justify-between py-1.5"><dt>{l}</dt><dd className="tabular-nums">{nf(prepaid[k!] ?? 0)}</dd></div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
