import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { REFUND_REASONS, formatRevenue, getRefundContext, refundBlockers, refundableCents } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { stripeLiveMode } from '@/lib/stripe';
import { MoneyPage } from '../money-page';
import { RefundForm } from '../money-forms';
import { Fields, fmtDateTime } from '../ui';

export const metadata = { title: 'Refund a transaction' };
export const dynamic = 'force-dynamic';

/**
 * Staff refund (spec 11): eligibility, full or partial amount, reason, impact preview, fresh
 * sign-in, then Stripe. The refund shows as completed only when Stripe confirms it.
 */
export default async function RefundPage({ searchParams }: { searchParams: Promise<{ txn?: string }> }) {
  const { user } = await requireAdmin('revenue.manage', 'revenue_refund');
  const txn = (await searchParams).txn ?? '';
  const c = await getRefundContext(db(), user.id, txn);
  const back = { href: c ? `/admin/revenue?tab=transactions&txn=${c.id}` : '/admin/revenue?tab=transactions', label: 'Back to the transaction' };
  if (!c)
    return (
      <p className="rounded-lg bg-ivory p-4 text-sm">
        Transaction not found. <Link href="/admin/revenue?tab=transactions" className="underline">Back to transactions</Link>
      </p>
    );
  const blockers = refundBlockers(c);
  const max = refundableCents(c);
  const live = c.livemode ?? stripeLiveMode();
  return (
    <MoneyPage
      title={`Refund ${c.ref}`}
      intro="Refunds go back to the customer's original payment method through Stripe. Only the founder and finance staff can do this, and every refund is written to the tamper-evident finance log."
      back={back}
      next={`/admin/revenue/refund?txn=${c.id}`}
      live={live}
    >
      {(fresh) => (
        <>
          <Fields
            rows={[
              ['Transaction', <span key="r" className="font-mono">{c.ref}</span>],
              ['Product', c.product],
              ['Account', <span key="a" className="font-mono">{c.account ?? '—'}</span>],
              ['Paid', `${formatRevenue(c.amount, c.currency)} on ${fmtDateTime(c.occurred_at)}`],
              ['Already refunded', formatRevenue(c.refunded, c.currency)],
              ...(c.pending ? ([['Waiting for Stripe', formatRevenue(c.pending, c.currency)]] as [string, string][]) : []),
              ['Can still be refunded', formatRevenue(max, c.currency)],
              ...(c.credits ? ([['Credits bought', `${c.credits} (${c.credits_reversed} already taken back; organization holds ${c.purchased_balance ?? 0})`]] as [string, string][]) : []),
            ]}
          />
          {blockers.length ? (
            <div role="alert" className="rounded-lg bg-[#F8E4E9] px-4 py-3 text-sm text-[#9D1737]">
              <p className="font-semibold">This transaction cannot be refunded here.</p>
              <ul className="mt-1 list-disc pl-5">
                {blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          ) : (
            <RefundForm
              saleId={c.id}
              refKey={randomUUID()}
              currency={c.currency}
              maxCents={max}
              amountCents={c.amount}
              refundedCents={c.refunded}
              credits={c.credits}
              creditsReversed={c.credits_reversed}
              purchasedBalance={c.purchased_balance}
              studioActive={!!c.entitlement_active}
              reasons={Object.entries(REFUND_REASONS).map(([k, v]) => [k, v.label])}
              disabled={!fresh}
            />
          )}
          {c.refunds.length ? (
            <div>
              <h2 className="text-sm font-semibold text-heading">Refunds on this transaction</h2>
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {c.refunds.map((r, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 rounded bg-ivory px-3 py-2">
                    <span>
                      {formatRevenue(r.amount, c.currency)} · {r.origin === 'admin' ? 'staff' : r.origin === 'automatic' ? 'automatic' : 'Stripe dashboard'} · requested {fmtDateTime(r.requested_at)}
                    </span>
                    <span className={r.status === 'succeeded' ? 'font-semibold text-success' : r.status === 'failed' || r.status === 'canceled' ? 'font-semibold text-[#9D1737]' : 'font-semibold'}>
                      {r.status === 'succeeded' ? `Completed (confirmed by Stripe${r.processed_at ? `, ${fmtDateTime(r.processed_at)}` : ''})` : r.status === 'failed' ? `Failed${r.failure ? `: ${r.failure}` : ''}` : r.status === 'requested' ? 'Waiting for Stripe' : r.status.replace(/_/g, ' ')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {c.history.length ? (
            <div>
              <h2 className="text-sm font-semibold text-heading">Earlier staff actions on this transaction</h2>
              <ul className="mt-1 flex flex-col gap-1 text-xs">
                {c.history.map((h, i) => (
                  <li key={i} className="rounded bg-ivory px-2 py-1">
                    {fmtDateTime(h.at)} · {h.action.replace(/_/g, ' ')}
                    {h.amount != null ? ` · ${formatRevenue(h.amount, c.currency)}` : ''} · {h.by ?? 'Staff'}: {h.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </MoneyPage>
  );
}
