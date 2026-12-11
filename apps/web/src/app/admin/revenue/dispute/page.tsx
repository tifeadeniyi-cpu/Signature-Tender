import Link from 'next/link';
import { formatRevenue, getAdminDispute } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { stripeLiveMode } from '@/lib/stripe';
import { MoneyPage } from '../money-page';
import { DisputeForm } from '../money-forms';
import { Fields, fmtDateTime } from '../ui';
import { stripeLink } from '../transactions-tab';

export const metadata = { title: 'Handle a dispute' };
export const dynamic = 'force-dynamic';

/**
 * Dispute handling: owner and evidence status here; the evidence itself is uploaded in Stripe,
 * so no agreement contents or signatures pass through this page.
 */
export default async function DisputePage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { user } = await requireAdmin('revenue.manage', 'revenue_dispute');
  const id = (await searchParams).id ?? '';
  const d = await getAdminDispute(db(), user.id, id);
  if (!d)
    return (
      <p className="rounded-lg bg-ivory p-4 text-sm">
        Dispute not found. <Link href="/admin/revenue?tab=refunds" className="underline">Back to refunds and disputes</Link>
      </p>
    );
  const live = stripeLiveMode();
  return (
    <MoneyPage
      title={`Dispute ${d.id}`}
      intro="Record who owns this dispute and whether evidence was submitted. Upload evidence in Stripe; never attach agreement contents or signatures that the customer has not agreed to share."
      back={{ href: '/admin/revenue?tab=refunds', label: 'Back to refunds and disputes' }}
      next={`/admin/revenue/dispute?id=${d.id}`}
      needsFresh={false}
    >
      {() => (
        <>
          <Fields
            rows={[
              ['Transaction', d.ref && d.sale_id ? <Link key="t" href={`/admin/revenue?tab=transactions&txn=${d.sale_id}`} className="font-mono underline">{d.ref}</Link> : '—'],
              ['Amount', formatRevenue(d.amount, d.currency)],
              ['Reason', d.reason?.replace(/_/g, ' ') ?? '—'],
              ['Status', d.status.replace(/_/g, ' ')],
              ['Evidence due', d.due_by ? fmtDateTime(d.due_by) : '—'],
              ['Evidence submitted', d.evidence_submitted ? 'Yes' : 'No'],
              ['Owner', d.assignee ?? 'Unassigned'],
              ['Opened', fmtDateTime(d.opened_at)],
            ]}
          />
          <a href={stripeLink('disputes', d.id, live)} target="_blank" rel="noopener noreferrer" className="self-start rounded-lg border border-border px-3 py-2 text-sm font-semibold text-heading hover:bg-cream">
            Open in Stripe to submit evidence
          </a>
          <DisputeForm id={d.id} assignedToMe={d.assigned_to_me} evidence={d.evidence_submitted} />
        </>
      )}
    </MoneyPage>
  );
}
