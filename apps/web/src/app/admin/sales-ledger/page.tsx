import Link from 'next/link';
import { LEDGER_KINDS, formatCreditMoney, reconcileLedger, salesUsageLedger } from '@st/core';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export const metadata = { title: 'Sales & Usage Ledger' };
export const dynamic = 'force-dynamic';

const PAGE = 100;
const label = (k: string) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const day = (d: Date) => d.toISOString().slice(0, 10);

export default async function SalesLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; kind?: string; page?: string }>;
}) {
  const { user } = await requireAdmin('analytics.view', 'sales-ledger');
  const sp = await searchParams;
  const to = sp.to ? new Date(`${sp.to}T23:59:59Z`) : new Date();
  const from = sp.from ? new Date(`${sp.from}T00:00:00Z`) : new Date(to.getTime() - 30 * 86400000);
  const page = Math.max(0, Number(sp.page ?? 0) || 0);
  const kind = (LEDGER_KINDS as readonly string[]).includes(sp.kind ?? '') ? sp.kind! : null;
  let rows;
  try {
    rows = await salesUsageLedger(
      db(),
      { userId: user.id },
      { from, to, kind, limit: PAGE + 1, offset: page * PAGE },
    );
  } catch {
    return <Alert tone="info">Only platform admins can see the ledger.</Alert>;
  }
  const more = rows.length > PAGE;
  rows = rows.slice(0, PAGE);
  const totals = reconcileLedger(rows);
  const qs = (p: number) =>
    `?from=${day(from)}&to=${day(to)}${kind ? `&kind=${kind}` : ''}&page=${p}`;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-slate-text uppercase">
          Billing &amp; Revenue
        </p>
        <h1 className="font-display text-3xl text-heading">Sales &amp; Usage Ledger</h1>
        <p className="text-sm">
          Every payment, refund, credit grant and credit charge, with the pricing version it used.
          Cash received is kept apart from credit usage and promotional credits.
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="flex flex-col gap-1">
          From
          <input
            type="date"
            name="from"
            defaultValue={day(from)}
            className="h-9 rounded-lg border border-border px-2"
          />
        </label>
        <label className="flex flex-col gap-1">
          To
          <input
            type="date"
            name="to"
            defaultValue={day(to)}
            className="h-9 rounded-lg border border-border px-2"
          />
        </label>
        <label className="flex flex-col gap-1">
          Type
          <select
            name="kind"
            defaultValue={kind ?? ''}
            className="h-9 rounded-lg border border-border px-2"
          >
            <option value="">All</option>
            {LEDGER_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
        <button className="h-9 rounded-lg bg-primary px-4 font-semibold text-white">Apply</button>
      </form>

      <div className="grid gap-3 sm:grid-cols-4">
        <Card>
          <p className="text-xs text-slate-text">Cash received (this page)</p>
          <p className="font-display text-2xl">
            {totals.cash.length
              ? totals.cash.map((c) => formatCreditMoney(c.in, c.currency)).join(' · ')
              : '—'}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-slate-text">Refunded / disputed</p>
          <p className="font-display text-2xl">
            {totals.cash.some((c) => c.out)
              ? totals.cash.map((c) => formatCreditMoney(c.out, c.currency)).join(' · ')
              : '—'}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-slate-text">Credits issued (paid / plan)</p>
          <p className="font-display text-2xl">{totals.creditsIssued.toLocaleString('en-US')}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-text">Credits used · promotional issued</p>
          <p className="font-display text-2xl">
            {totals.creditsUsed.toLocaleString('en-US')} ·{' '}
            {totals.promotional.toLocaleString('en-US')}
          </p>
        </Card>
      </div>

      <Card>
        <CardHeader title={`${rows.length} entries`} />
        {rows.length === 0 ? (
          <p className="text-sm">No entries in this period.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="ledger-table">
              <thead className="text-left text-xs text-slate-text">
                <tr>
                  <th className="py-2">When (UTC)</th>
                  <th>Type</th>
                  <th>Customer</th>
                  <th>Workspace</th>
                  <th>Service</th>
                  <th className="text-right">Credits</th>
                  <th className="text-right">Amount</th>
                  <th>Status</th>
                  <th>Transaction</th>
                  <th>Pricing version</th>
                  <th>Ledger ref</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.ledgerRef} className="border-t border-border">
                    <td className="py-1.5 text-xs whitespace-nowrap">
                      {r.occurredAt.toISOString().slice(0, 16).replace('T', ' ')}
                    </td>
                    <td>{label(r.kind)}</td>
                    <td className="text-xs">{r.customer ?? '—'}</td>
                    <td>
                      <Link href={`/admin/workspaces/${r.workspaceId}`} className="underline">
                        {r.workspace || r.workspaceId.slice(0, 8)}
                      </Link>
                    </td>
                    <td className="text-xs">{r.service ?? '—'}</td>
                    <td className="text-right tabular-nums">
                      {r.credits ? r.credits.toLocaleString('en-US') : '—'}
                    </td>
                    <td className="text-right tabular-nums">
                      {r.amountMinor !== null && r.currency
                        ? formatCreditMoney(r.amountMinor, r.currency)
                        : '—'}
                    </td>
                    <td className="text-xs">{r.status ?? '—'}</td>
                    <td className="font-mono text-xs">
                      {r.transactionId ? r.transactionId.slice(0, 14) : '—'}
                    </td>
                    <td className="font-mono text-xs">
                      {r.pricingVersion ? r.pricingVersion.slice(0, 8) : '—'}
                    </td>
                    <td className="font-mono text-xs">{r.ledgerRef.slice(0, 12)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-3 flex gap-3 text-sm">
          {page > 0 ? (
            <Link href={qs(page - 1)} className="underline">
              Previous
            </Link>
          ) : null}
          {more ? (
            <Link href={qs(page + 1)} className="underline">
              Next
            </Link>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
