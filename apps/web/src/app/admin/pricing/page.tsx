import Link from 'next/link';
import { formatMinor, getPricingWorkbook, listPricingHistory } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { PriceWorkbook, type WorkbookRowView } from './workbook';
import { UploadWorkbook } from './upload';

export const metadata = { title: 'Global Pricing' };
export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  pending_verification: 'Pending verification',
  pricing_approved: 'Pricing approved',
  checkout_enabled: 'Checkout enabled',
  restricted: 'Restricted',
  disabled: 'Disabled',
};

const ACTION_LABEL: Record<string, string> = {
  'pricing.draft_created': 'Draft created',
  'pricing.draft_updated': 'Draft changed',
  'pricing.draft_discarded': 'Draft discarded',
  'pricing.submitted': 'Submitted',
  'pricing.approved': 'Approved',
  'pricing.approval_refused': 'Approval refused',
  'pricing.published': 'Released',
  'pricing.scheduled': 'Scheduled',
  'pricing.archived': 'Withdrawn',
  'pricing.import': 'Workbook imported',
  'market.status_changed': 'Market status changed',
};

const when = (d: Date) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(d) + ' UTC';

export default async function AdminPricingPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { user } = await requireAdmin('settings.manage', 'pricing');
  const actor = { userId: user.id };
  const tab = (await searchParams).tab === 'history' ? 'history' : 'workbook';
  const tabs = [
    ['workbook', 'Price workbook'],
    ['history', 'Pricing history'],
  ] as const;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl text-heading">Global Pricing</h1>
        <p className="text-sm">
          Edit any price, then release it. Changes are drafts until released, and released prices
          apply to new purchases only. Current subscribers keep the price they signed up at.
        </p>
      </div>
      <nav aria-label="Pricing sections" className="flex gap-2 border-b border-border">
        {tabs.map(([t, label]) => (
          <Link
            key={t}
            href={t === 'workbook' ? '/admin/pricing' : `/admin/pricing?tab=${t}`}
            aria-current={t === tab ? 'page' : undefined}
            className={
              t === tab
                ? 'border-b-2 border-primary px-3 py-2 text-sm font-semibold text-heading'
                : 'px-3 py-2 text-sm hover:text-heading'
            }
          >
            {label}
          </Link>
        ))}
      </nav>
      {tab === 'workbook' ? <WorkbookTab actor={actor} /> : <HistoryTab actor={actor} />}
    </div>
  );
}

async function WorkbookTab({ actor }: { actor: { userId: string } }) {
  const wb = await getPricingWorkbook(db(), actor);
  const fmt = (n: number | null | undefined, c: string) => (n == null ? null : formatMinor(n, c));
  const rows: WorkbookRowView[] = wb.rows.map((r) => ({
    countryCode: r.countryCode,
    name: r.name,
    currency: r.currency,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    readiness: r.readiness,
    cells: Object.fromEntries(
      wb.products.map((p) => {
        const c = r.cells[p.code];
        return [
          p.code,
          {
            active: fmt(c?.active?.unitAmount, r.currency),
            activeOverage: fmt(c?.active?.overageAmount, r.currency),
            pending: fmt(c?.pending?.unitAmount, r.currency),
            pendingOverage: fmt(c?.pending?.overageAmount, r.currency),
            pendingId: c?.pending?.id ?? null,
            pendingStatus: c?.pending?.status ?? null,
            includedRequests: c?.pending?.includedRequests ?? c?.active?.includedRequests ?? null,
          },
        ];
      }),
    ),
  }));
  return (
    <>
      <PriceWorkbook
        rows={rows}
        products={wb.products.map((p) => ({ code: p.code, label: p.label }))}
        statuses={Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))}
      />
      <UploadWorkbook />
    </>
  );
}

async function HistoryTab({ actor }: { actor: { userId: string } }) {
  const events = await listPricingHistory(db(), actor, 300);
  return (
    <div
      role="region"
      aria-label="Pricing history"
      tabIndex={0}
      className="overflow-x-auto rounded-2xl border border-border bg-white"
    >
      <table className="w-full text-left text-sm">
        <thead className="bg-blush/60 text-xs uppercase">
          <tr>
            <th className="px-3 py-2">When</th>
            <th className="px-3 py-2">What</th>
            <th className="px-3 py-2">Price</th>
            <th className="px-3 py-2">Change</th>
            <th className="px-3 py-2">By</th>
            <th className="px-3 py-2">Reason</th>
          </tr>
        </thead>
        <tbody>
          {events.length === 0 ? (
            <tr>
              <td colSpan={6} className="px-3 py-6 text-center">
                No pricing changes yet.
              </td>
            </tr>
          ) : null}
          {events.map((e) => {
            const details = (e.details ?? {}) as { from?: string; to?: string };
            const amount = (n: number | null) =>
              n == null || !e.currency ? '' : formatMinor(n, e.currency);
            return (
              <tr key={e.id} className="border-t border-border align-top">
                <td className="whitespace-nowrap px-3 py-2">{when(e.createdAt)}</td>
                <td className="px-3 py-2">{ACTION_LABEL[e.action] ?? e.action}</td>
                <td className="px-3 py-2">
                  {[e.productCode, e.countryCode ?? (e.productCode ? 'Global' : null)]
                    .filter(Boolean)
                    .join(' · ')}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {e.action === 'market.status_changed'
                    ? `${STATUS_LABEL[details.from ?? ''] ?? details.from} → ${STATUS_LABEL[details.to ?? ''] ?? details.to}`
                    : e.previousAmount != null
                      ? `${amount(e.previousAmount)} → ${amount(e.newAmount)}`
                      : amount(e.newAmount)}
                </td>
                <td className="px-3 py-2">{e.actorName ?? 'System'}</td>
                <td className="px-3 py-2">{e.reason}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
