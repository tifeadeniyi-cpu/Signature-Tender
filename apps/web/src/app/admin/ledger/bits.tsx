import Link from 'next/link';

export const nf = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-US'));
/** A USD reporting equivalent in US cents. */
export const usd = (cents: number | null | undefined) =>
  cents == null
    ? '—'
    : `${cents < 0 ? '−' : ''}US$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const STATUS: Record<string, string> = {
  paid: 'Paid',
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  disputed: 'Disputed',
  failed: 'Failed',
  pending: 'Pending',
  processing: 'Processing',
  succeeded: 'Refunded',
  requested: 'Refund requested',
  posted: 'Posted',
  sent: 'Sent',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  declined: 'Declined',
  expired: 'Expired',
  awaiting_payment: 'Awaiting payment',
  finalization_failed: 'Finalization failed',
  needs_response: 'Needs response',
  won: 'Won',
  lost: 'Lost',
  in_transit: 'In transit',
  canceled: 'Cancelled',
};
export const statusLabel = (s: string) => STATUS[s] ?? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const TONE: Record<string, string> = {
  paid: 'bg-success-bg text-success',
  completed: 'bg-success-bg text-success',
  posted: 'bg-success-bg text-success',
  sent: 'bg-success-bg text-success',
  failed: 'bg-[#F8E4E9] text-[#9D1737]',
  lost: 'bg-[#F8E4E9] text-[#9D1737]',
  disputed: 'bg-[#F8E4E9] text-[#9D1737]',
  refunded: 'bg-[#F8E4E9] text-[#9D1737]',
  succeeded: 'bg-[#F8E4E9] text-[#9D1737]',
};
export function LedgerStatus({ status }: { status: string }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[status] ?? 'bg-soft-gold text-heading'}`}>
      {statusLabel(status)}
    </span>
  );
}

export function LedgerPager({ base, params, total, page, size, label }: { base: string; params: URLSearchParams; total: number; page: number; size: number; label: string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const link = (n: number, s = size) => {
    const q = new URLSearchParams(params);
    q.delete('entry');
    if (n <= 1) q.delete('page');
    else q.set('page', String(n));
    if (s !== 25) q.set('size', String(s));
    else q.delete('size');
    return `${base}?${q}`;
  };
  return (
    <nav aria-label={`${label} pages`} className="flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
      <span>
        {total === 0 ? 'No results' : `Showing ${(page - 1) * size + 1}–${Math.min(total, page * size)} of ${total.toLocaleString('en-US')}`}
      </span>
      <span className="flex items-center gap-1">
        Rows per page:
        {[25, 50, 100].map((s) => (
          <Link key={s} href={link(1, s)} aria-current={s === size ? 'true' : undefined} className={`rounded px-1.5 py-0.5 ${s === size ? 'bg-gold text-heading' : 'hover:bg-cream'}`}>
            {s}
          </Link>
        ))}
      </span>
      <span className="flex items-center gap-2">
        {page > 1 ? (
          <Link href={link(page - 1)} className="rounded-md border border-border px-2 py-1 hover:bg-cream">
            Previous
          </Link>
        ) : (
          <span className="rounded-md border border-border px-2 py-1 opacity-50">Previous</span>
        )}
        <span>
          Page {Math.min(page, pages)} of {pages}
        </span>
        {page < pages ? (
          <Link href={link(page + 1)} className="rounded-md border border-border px-2 py-1 hover:bg-cream">
            Next
          </Link>
        ) : (
          <span className="rounded-md border border-border px-2 py-1 opacity-50">Next</span>
        )}
      </span>
    </nav>
  );
}
