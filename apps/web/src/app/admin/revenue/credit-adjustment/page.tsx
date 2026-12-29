import { randomUUID } from 'node:crypto';
import { findRevenueOrg } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { MoneyPage } from '../money-page';
import { CreditAdjustmentForm } from '../money-forms';
import { fmtDateTime } from '../ui';

export const metadata = { title: 'Adjust credits' };
export const dynamic = 'force-dynamic';

/** Credit grants and deductions: new ledger entries only, never below zero, always with a reason. */
export default async function CreditAdjustmentPage({ searchParams }: { searchParams: Promise<{ org?: string }> }) {
  const { user } = await requireAdmin('revenue.manage', 'revenue_credit_adjustment');
  const orgRef = ((await searchParams).org ?? '').trim().toUpperCase();
  const org = orgRef ? await findRevenueOrg(db(), user.id, orgRef) : null;
  const found = org?.matches === 1 ? org : null;
  return (
    <MoneyPage
      title="Adjust credits"
      intro="Adds or removes signing credits for an organization with a new credit-ledger entry. Past entries are never edited. Only the founder and finance staff can do this."
      back={{ href: '/admin/revenue?tab=credits', label: 'Back to credits' }}
      next={found ? `/admin/revenue/credit-adjustment?org=${found.ref}` : '/admin/revenue/credit-adjustment'}
    >
      {(fresh) => (
        <>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm font-semibold text-heading">
              Organization reference
              <input name="org" defaultValue={orgRef} placeholder="ORG-1A2B3C4D" className="h-10 w-56 rounded-lg border border-border px-3 font-mono text-sm" required pattern="[Oo][Rr][Gg]-[0-9A-Fa-f]{8,32}" />
            </label>
            <button type="submit" className="h-10 rounded-lg border border-border px-4 text-sm font-semibold text-heading hover:bg-cream">
              Find
            </button>
            <span className="text-xs text-slate-text">Copy it from the Credits ledger or a transaction.</span>
          </form>
          {orgRef && !found ? (
            <p role="alert" className="rounded-lg bg-[#F8E4E9] px-3 py-2 text-sm text-[#9D1737]">
              {org && org.matches > 1 ? 'That reference matches more than one organization. Use more characters.' : 'No organization has that reference.'}
            </p>
          ) : null}
          {found ? (
            <>
              <p className="text-sm">
                <span className="font-mono font-semibold">{found.ref}</span> holds{' '}
                {Object.entries(found.balances ?? {}).map(([b, n]) => `${n} ${b === 'purchased' ? 'never-expiring' : b === 'allowance' ? 'plan allowance' : b}`).join(', ') || 'no credits'}.
              </p>
              <CreditAdjustmentForm org={found.ref!} refKey={randomUUID()} balance={found.balances?.purchased ?? 0} disabled={!fresh} />
              {found.recent?.length ? (
                <div>
                  <h2 className="text-sm font-semibold text-heading">Recent staff actions for this organization</h2>
                  <ul className="mt-1 flex flex-col gap-1 text-xs">
                    {found.recent.map((r, i) => (
                      <li key={i} className="rounded bg-ivory px-2 py-1">
                        {fmtDateTime(r.at)} · {r.action.replace(/_/g, ' ')}
                        {typeof r.details?.delta === 'number' ? ` · ${(r.details.delta as number) > 0 ? '+' : ''}${r.details.delta as number}` : ''}: {r.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </MoneyPage>
  );
}
