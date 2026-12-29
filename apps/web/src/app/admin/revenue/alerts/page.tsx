import Link from 'next/link';
import { ArrowLeft, ShieldCheck, ShieldAlert } from 'lucide-react';
import { formatRevenue, listRevenueAlerts } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { AlertActions, ReconcileButton } from '../money-forms';
import { fmtDateTime } from '../ui';

export const metadata = { title: 'Finance alerts' };
export const dynamic = 'force-dynamic';

const SEVERITY = {
  critical: 'bg-[#F8E4E9] text-[#9D1737]',
  warning: 'bg-soft-gold text-heading',
  info: 'bg-ivory text-heading',
} as const;
const KIND: Record<string, string> = {
  flagged: 'Flagged for review',
  reconciliation: 'Reconciliation',
  refund_failed: 'Refund',
  dispute_due: 'Dispute deadline',
  payment_failures: 'Failed payments',
  webhook_backlog: 'Stripe notifications',
  chain_broken: 'Log integrity',
  threshold: 'Alert threshold',
};

/** Finance alerts, the reconciliation status, and the tamper-evident log of staff money actions. */
export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { user } = await requireAdmin('revenue.view', 'revenue_alerts');
  const status = (await searchParams).status;
  const a = await listRevenueAlerts(db(), user.id, status);
  const run = a.last_run;
  const chain = run?.details?.chain;
  const view = status === 'closed' || status === 'all' ? status : 'open';
  return (
    <div className="flex flex-col gap-5">
      <Link href="/admin/revenue" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> Transactions &amp; Revenue
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Finance alerts</h1>
          <p className="mt-1 text-sm">
            Exceptions found by the daily reconciliation, refunds Stripe did not complete, dispute deadlines, and transactions staff flagged.
          </p>
        </div>
        <ReconcileButton />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <h2 className="text-sm font-semibold text-heading">Open alerts</h2>
          <p className="font-display text-3xl tabular-nums">{a.counts.open}</p>
          <p className="text-xs text-slate-text">{a.counts.critical} critical</p>
        </section>
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <h2 className="text-sm font-semibold text-heading">Last reconciliation</h2>
          {run ? (
            <>
              <p className="text-sm">{fmtDateTime(run.finished_at ?? run.started_at)}</p>
              <p className="text-xs text-slate-text">
                {run.checked} records checked{run.details?.stripe_checked ? ` (incl. ${run.details.stripe_checked} Stripe charges)` : ''}, {run.exceptions} exception
                {run.exceptions === 1 ? '' : 's'} · {run.by ? `run by ${run.by}` : 'daily job'}
              </p>
              {run.details?.stripe_error ? <p className="text-xs text-[#9D1737]">{run.details.stripe_error}</p> : null}
            </>
          ) : (
            <p className="text-sm">Not run yet. It runs daily at 05:00 UTC, or use the button.</p>
          )}
        </section>
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <h2 className="text-sm font-semibold text-heading">Staff action log</h2>
          {chain ? (
            chain.intact ? (
              <p className="flex items-center gap-2 text-sm text-success">
                <ShieldCheck className="size-4" aria-hidden /> Intact at last check
              </p>
            ) : (
              <p className="flex items-center gap-2 text-sm text-[#9D1737]">
                <ShieldAlert className="size-4" aria-hidden /> Broken at entry {chain.broken_at}
              </p>
            )
          ) : (
            <p className="text-sm">Checked at each reconciliation.</p>
          )}
          <p className="text-xs text-slate-text">Each entry is sealed with the previous one&apos;s fingerprint, so a changed or deleted entry is detected.</p>
        </section>
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <nav aria-label="Alert status" className="flex gap-1">
          {(['open', 'closed', 'all'] as const).map((s) => (
            <Link
              key={s}
              href={`/admin/revenue/alerts${s === 'open' ? '' : `?status=${s}`}`}
              aria-current={view === s ? 'page' : undefined}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${view === s ? 'bg-gold text-heading' : 'text-heading hover:bg-cream'}`}
            >
              {s === 'open' ? 'Open' : s === 'closed' ? 'Resolved & dismissed' : 'All'}
            </Link>
          ))}
        </nav>
        {a.alerts.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {a.alerts.map((x) => (
              <li key={x.id} className="flex flex-col gap-2 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-heading">
                      <span className={`mr-2 rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${SEVERITY[x.severity]}`}>{x.severity}</span>
                      {x.title}
                    </p>
                    {x.detail ? <p className="text-sm">{x.detail}</p> : null}
                    <p className="text-xs text-slate-text">
                      {KIND[x.kind] ?? x.kind} · raised {fmtDateTime(x.created_at)}
                      {x.created_by ? ` by ${x.created_by}` : ''} · {x.status}
                      {x.assignee ? ` · owner ${x.assignee}` : ''}
                      {x.note ? ` · note: ${x.note}` : ''}
                    </p>
                  </div>
                  {x.sale_id ? (
                    <Link href={`/admin/revenue?tab=transactions&txn=${x.sale_id}`} className="shrink-0 font-mono text-xs text-primary underline">
                      {x.ref}
                    </Link>
                  ) : null}
                </div>
                <AlertActions id={x.id} status={x.status} mine={!!x.mine} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg bg-ivory px-3 py-6 text-center text-sm">No {view === 'open' ? 'open ' : ''}alerts.</p>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-heading">Recent staff money actions</h2>
        {a.actions.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-xs text-slate-text">
                <tr>
                  {['#', 'When (UTC)', 'Action', 'Reference', 'Amount', 'By', 'Reason', 'Fingerprint'].map((h) => (
                    <th key={h} scope="col" className="py-2 pr-3 font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {a.actions.map((r) => (
                  <tr key={r.seq}>
                    <td className="py-2 pr-3 tabular-nums">{r.seq}</td>
                    <td className="whitespace-nowrap py-2 pr-3">{fmtDateTime(r.at)}</td>
                    <td className="py-2 pr-3">{r.action.replace(/_/g, ' ')}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{r.ref ?? '—'}</td>
                    <td className="py-2 pr-3 tabular-nums">{r.amount != null ? formatRevenue(r.amount, r.currency ?? 'USD') : '—'}</td>
                    <td className="py-2 pr-3">{r.by ?? '—'}</td>
                    <td className="py-2 pr-3">{r.reason}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{r.hash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm">No staff money actions yet.</p>
        )}
      </section>
    </div>
  );
}
