import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { formatMicros, getLedgerSettings } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { fmtDateTime } from '../../revenue/ui';
import { CostForm, ThresholdsForm } from './forms';

export const metadata = { title: 'Ledger costs and alerts' };
export const dynamic = 'force-dynamic';

const SERVICE: Record<string, string> = { signature_request: 'Send for signature', self_signing: 'Sign it yourself', signature_studio: 'Signature Studio', api: 'API' };

/** Service cost figures (append-only history) and the alert thresholds. Changes need revenue.manage. */
export default async function LedgerSettingsPage() {
  const { user } = await requireAdmin('revenue.view', 'ledger_settings');
  const s = await getLedgerSettings(db(), { userId: user.id });
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <Link href="/admin/ledger" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> Sales &amp; Usage Ledger
      </Link>
      <div>
        <h1 className="font-display text-3xl">Costs &amp; alert thresholds</h1>
        <p className="mt-1 text-sm">Changes need the finance-manage permission, a recent sign-in and a reason. Each is kept in the tamper-evident action log.</p>
      </div>

      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Service processing costs</h2>
        <p className="mt-1 text-sm">
          Signature Tender doesn&apos;t receive vendor bills automatically, so processing costs come from figures entered here. Mark a figure as a verified vendor invoice only when it comes from an actual bill; everything else is shown as an estimate.
          A new figure applies from its effective date; earlier operations keep the cost that applied then.
        </p>
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-text">
              <th className="py-2 pr-3">Service</th><th className="py-2 pr-3">Cost</th><th className="py-2 pr-3">Basis</th><th className="py-2 pr-3">From</th><th className="py-2 pr-3">Note</th><th className="py-2 pr-3">By</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {s.costs.length === 0 ? <tr><td colSpan={6} className="py-3">No costs entered yet: processing costs show as &quot;Not tracked yet&quot;.</td></tr> : null}
            {s.costs.map((c, i) => (
              <tr key={i}>
                <td className="py-2 pr-3">{SERVICE[c.service] ?? c.service}</td>
                <td className="py-2 pr-3 tabular-nums">{formatMicros(c.micros)} per {c.unit}</td>
                <td className="py-2 pr-3">{c.basis === 'vendor_invoice' ? 'Vendor invoice' : 'Estimate'}</td>
                <td className="py-2 pr-3">{fmtDateTime(c.effective_from)}</td>
                <td className="py-2 pr-3">{c.note}</td>
                <td className="py-2 pr-3">{c.by ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {s.can_manage ? <div className="mt-4"><CostForm /></div> : <p className="mt-3 text-xs text-slate-text">Your role can view these figures but not change them.</p>}
      </section>

      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl">Alert thresholds</h2>
        <p className="mt-1 text-sm">Checked with every reconciliation (daily at 05:00 UTC and Reconcile now). Alerts appear in the exception queue and Finance alerts, alongside the existing finance alerts.</p>
        <div className="mt-3">
          {s.can_manage ? (
            <ThresholdsForm t={s.thresholds} />
          ) : (
            <pre className="rounded-lg bg-ivory p-3 text-xs">{JSON.stringify(s.thresholds, null, 2)}</pre>
          )}
        </div>
      </section>
    </div>
  );
}
