'use client';
import { useActionState, useState } from 'react';
import {
  removeAllocationAction,
  setAllocationAction,
  type BillingActionState,
} from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Modal } from '@/components/ui/modal';

export interface AllocMember {
  userId: string;
  name: string;
  role: string;
  allocType: 'fixed' | 'monthly' | 'shared' | 'none';
  isDefault: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const TYPE_LABEL = {
  fixed: 'Fixed Credit Limit',
  monthly: 'Monthly Credit Limit',
  shared: 'Shared Organization Pool',
  none: 'No Spending Access',
} as const;
const RESET = {
  fixed: 'Until changed or reset',
  monthly: 'Resets on the 1st (UTC)',
  shared: 'No member limit',
  none: '—',
} as const;

function MemberRow({ m, canManage }: { m: AllocMember; canManage: boolean }) {
  const [type, setType] = useState(m.allocType);
  const [state, act, pending] = useActionState<BillingActionState, FormData>(
    setAllocationAction,
    null,
  );
  const [rmState, rm, removing] = useActionState(removeAllocationAction.bind(null, m.userId), null);
  const limited = type === 'fixed' || type === 'monthly';
  const msg = state ?? rmState;
  return (
    <tr className="border-t border-border align-top">
      <td className="py-3 pr-3">
        <p className="font-semibold text-heading">{m.name}</p>
        <p className="text-xs text-slate-text">{m.role}</p>
      </td>
      <td className="py-3 pr-3" colSpan={canManage ? 1 : 1}>
        {canManage ? (
          <form id={`alloc-${m.userId}`} action={act} className="flex flex-col gap-2">
            <input type="hidden" name="userId" value={m.userId} />
            <label className="sr-only" htmlFor={`type-${m.userId}`}>
              Allocation type for {m.name}
            </label>
            <select
              id={`type-${m.userId}`}
              name="type"
              value={type}
              onChange={(e) => setType(e.target.value as AllocMember['allocType'])}
              className="rounded-md border border-border px-2 py-1 text-sm"
            >
              {Object.entries(TYPE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {m.isDefault ? (
              <span className="text-xs text-slate-text">Organization default</span>
            ) : null}
          </form>
        ) : (
          TYPE_LABEL[m.allocType]
        )}
      </td>
      <td className="py-3 pr-3">
        {canManage && limited ? (
          <>
            <label className="sr-only" htmlFor={`limit-${m.userId}`}>
              Credit limit for {m.name}
            </label>
            <input
              id={`limit-${m.userId}`}
              form={`alloc-${m.userId}`}
              name="limit"
              inputMode="numeric"
              defaultValue={m.limit ?? ''}
              className="w-28 rounded-md border border-border px-2 py-1 text-sm tabular-nums"
            />
          </>
        ) : m.limit !== null ? (
          fmt(m.limit)
        ) : (
          '—'
        )}
      </td>
      <td className="py-3 pr-3 tabular-nums">{fmt(m.used)}</td>
      <td className="py-3 pr-3 tabular-nums">{m.remaining === null ? '—' : fmt(m.remaining)}</td>
      <td className="py-3 pr-3 text-xs text-slate-text">{RESET[type]}</td>
      {canManage ? (
        <td className="py-3">
          <div className="flex flex-col gap-1.5">
            {limited ? (
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" name="reset" form={`alloc-${m.userId}`} /> Reset allowance
              </label>
            ) : null}
            <Button type="submit" form={`alloc-${m.userId}`} size="sm" loading={pending}>
              Save
            </Button>
            {!m.isDefault ? (
              <form action={rm}>
                <Button type="submit" size="sm" variant="ghost" loading={removing}>
                  Remove
                </Button>
              </form>
            ) : null}
            {msg ? (
              <p role="status" className={msg.ok ? 'text-xs text-success' : 'text-xs text-error'}>
                {msg.message}
              </p>
            ) : null}
          </div>
        </td>
      ) : null}
    </tr>
  );
}

export function AllocationManager({
  members,
  summary,
  canManage,
  mode,
}: {
  members: AllocMember[];
  summary: { available: number; assigned: number; unallocated: number; usedThisPeriod: number };
  canManage: boolean;
  mode: 'caps' | 'reserved';
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Manage Allocation
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Manage Credit Allocation" size="lg">
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            ['Organization available balance', summary.available],
            [
              mode === 'reserved'
                ? 'Credits reserved for members'
                : 'Credits allocated (remaining limits)',
              summary.assigned,
            ],
            ['Credits unallocated', summary.unallocated],
            ['Credits used this period', summary.usedThisPeriod],
          ].map(([k, v]) => (
            <div key={k as string} className="rounded-xl bg-slate-50 p-3">
              <dt className="text-xs text-slate-text">{k}</dt>
              <dd className="font-display text-xl text-heading">{fmt(v as number)}</dd>
            </div>
          ))}
        </dl>
        <Alert tone="info" className="mt-3">
          Allocations are spending limits against the one organization balance. They never create
          credits.{' '}
          {mode === 'reserved'
            ? 'Reserved mode: limits are held for each member and cannot exceed the balance.'
            : 'Limits are caps; every spend is still checked against the real balance.'}
        </Alert>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-text">
              <tr>
                <th className="py-2 pr-3">Member</th>
                <th className="py-2 pr-3">Allocation type</th>
                <th className="py-2 pr-3">Assigned limit</th>
                <th className="py-2 pr-3">Used</th>
                <th className="py-2 pr-3">Remaining</th>
                <th className="py-2 pr-3">Reset policy</th>
                {canManage ? <th className="py-2">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <MemberRow key={m.userId} m={m} canManage={canManage} />
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    </>
  );
}
