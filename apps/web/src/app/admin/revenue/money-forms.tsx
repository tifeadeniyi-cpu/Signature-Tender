'use client';
import { useActionState, useState } from 'react';
import {
  alertAction,
  creditAdjustmentAction,
  disputeAction,
  flagAction,
  reconcileAction,
  refundAction,
  subscriptionAction,
  type ActionResult,
} from './actions';

/**
 * Forms for staff money actions. Each carries a one-time key made when the page was drawn, so a
 * double click or a resubmitted form repeats nothing. Every action also needs a written reason.
 */

function Status({ state }: { state: ActionResult }) {
  if (!state) return null;
  return (
    <p
      role={state.ok ? 'status' : 'alert'}
      className={`rounded-lg px-3 py-2 text-sm ${state.ok ? 'bg-success-bg text-success' : 'bg-[#F8E4E9] text-[#9D1737]'}`}
    >
      {state.message}
    </p>
  );
}

const label = 'flex flex-col gap-1 text-sm font-semibold text-heading';
const field = 'h-10 rounded-lg border border-border bg-white px-3 text-sm font-normal text-heading';
const area = 'min-h-20 rounded-lg border border-border bg-white px-3 py-2 text-sm font-normal text-heading';
const primary = 'h-10 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50';
const danger = 'h-10 rounded-lg bg-[#9D1737] px-5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50';

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);

export interface RefundFormProps {
  saleId: string;
  refKey: string;
  currency: string;
  maxCents: number;
  amountCents: number;
  refundedCents: number;
  credits: number;
  creditsReversed: number;
  purchasedBalance: number | null;
  studioActive: boolean;
  reasons: [string, string][];
  disabled: boolean;
}

export function RefundForm(p: RefundFormProps) {
  const [state, action, pending] = useActionState(refundAction, null);
  const [amount, setAmount] = useState((p.maxCents / 100).toFixed(2));
  const [confirm, setConfirm] = useState(false);
  const cents = Math.round(Number(amount.replace(/[^0-9.]/g, '')) * 100) || 0;
  const valid = cents >= 1 && cents <= p.maxCents;
  // Same rule as the webhook's credit reversal (applyReversal in billing.ts).
  const after = Math.min(p.amountCents, p.refundedCents + cents);
  const full = after >= p.amountCents;
  const target = full ? p.credits : Math.floor((p.credits * after) / Math.max(1, p.amountCents));
  const wanted = Math.max(0, target - p.creditsReversed);
  const removed = p.purchasedBalance == null ? wanted : Math.min(wanted, Math.max(0, p.purchasedBalance));
  const done = state?.ok === true;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="saleId" value={p.saleId} />
      <input type="hidden" name="key" value={p.refKey} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={label}>
          Refund amount ({p.currency})
          <input
            name="amount"
            inputMode="decimal"
            className={field}
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setConfirm(false);
            }}
            aria-describedby="refund-max"
            required
          />
          <span id="refund-max" className="text-xs font-normal text-slate-text">
            Up to {money(p.maxCents, p.currency)}.{' '}
            <button type="button" className="underline" onClick={() => setAmount((p.maxCents / 100).toFixed(2))}>
              Full remaining amount
            </button>
          </span>
        </label>
        <label className={label}>
          Reason
          <select name="reasonCode" className={field} required defaultValue="">
            <option value="" disabled>
              Choose a reason
            </option>
            {p.reasons.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={label}>
        Note for the audit record
        <textarea name="note" className={area} required minLength={5} maxLength={500} placeholder="What happened and who approved it" />
      </label>
      <section aria-label="Impact of this refund" className="rounded-xl border border-soft-gold bg-ivory p-4 text-sm">
        <h3 className="font-semibold text-heading">What this refund does</h3>
        {valid ? (
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              Returns {money(cents, p.currency)} to the customer&apos;s original payment method. Stripe&apos;s processing fee is not returned to Signature Tender.
            </li>
            <li>The transaction becomes {full ? 'Refunded' : 'Partially refunded'} once Stripe confirms the refund.</li>
            {p.credits > 0 ? (
              <li>
                Removes {removed} unused credit{removed === 1 ? '' : 's'} from the organization
                {wanted > removed ? ` (${wanted - removed} of the credits it bought were already used and cannot be taken back)` : ''}.
              </li>
            ) : null}
            {p.studioActive ? <li>Revokes the customer&apos;s right to download the Signature Studio design.</li> : null}
            <li>Signed documents are never changed.</li>
          </ul>
        ) : (
          <p className="mt-2 text-[#9D1737]">Enter an amount between {money(1, p.currency)} and {money(p.maxCents, p.currency)}.</p>
        )}
      </section>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1" />
        <span>
          I confirm a refund of <strong>{valid ? money(cents, p.currency) : '—'}</strong>. This sends money back through Stripe and cannot be undone.
        </span>
      </label>
      <Status state={state} />
      <div>
        <button type="submit" className={danger} disabled={p.disabled || pending || !valid || !confirm || done}>
          {pending ? 'Submitting to Stripe…' : done ? 'Submitted' : 'Refund through Stripe'}
        </button>
      </div>
    </form>
  );
}

export function CreditAdjustmentForm({ org, refKey, balance, disabled }: { org: string; refKey: string; balance: number; disabled: boolean }) {
  const [state, action, pending] = useActionState(creditAdjustmentAction, null);
  const [kind, setKind] = useState('admin_grant');
  const [qty, setQty] = useState('1');
  const n = Math.trunc(Number(qty)) || 0;
  const sign = kind === 'admin_deduction' || kind === 'correction_remove' ? -1 : 1;
  const after = balance + sign * n;
  const done = state?.ok === true;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="key" value={refKey} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={label}>
          Type
          <select name="kind" className={field} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="admin_grant">Administrative grant (add)</option>
            <option value="promotional_grant">Promotional grant (add)</option>
            <option value="correction_add">Correction (add)</option>
            <option value="admin_deduction">Administrative deduction (remove)</option>
            <option value="correction_remove">Correction (remove)</option>
          </select>
        </label>
        <label className={label}>
          Credits
          <input name="quantity" type="number" min={1} max={1000} step={1} className={field} value={qty} onChange={(e) => setQty(e.target.value)} required />
        </label>
      </div>
      <label className={label}>
        Reason for the audit record
        <textarea name="reason" className={area} required minLength={5} maxLength={500} />
      </label>
      <p className={`rounded-lg px-3 py-2 text-sm ${after < 0 ? 'bg-[#F8E4E9] text-[#9D1737]' : 'bg-ivory'}`}>
        Never-expiring balance: {balance} → <strong>{after}</strong>
        {after < 0 ? ' (not allowed: a balance cannot go below zero)' : ''}. Added credits carry no cash value and are not counted as revenue.
      </p>
      <Status state={state} />
      <div>
        <button type="submit" className={primary} disabled={disabled || pending || n < 1 || n > 1000 || after < 0 || done}>
          {pending ? 'Saving…' : done ? 'Saved' : sign > 0 ? 'Add credits' : 'Remove credits'}
        </button>
      </div>
    </form>
  );
}

export function SubscriptionForm({
  sid,
  refKey,
  actions,
  plans,
  disabled,
}: {
  sid: string;
  refKey: string;
  actions: [string, string, string][];
  plans: [string, string][];
  disabled: boolean;
}) {
  const [state, action, pending] = useActionState(subscriptionAction, null);
  const [choice, setChoice] = useState(actions[0]?.[0] ?? '');
  const [confirm, setConfirm] = useState(false);
  const picked = actions.find(([v]) => v === choice);
  const done = state?.ok === true;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="sid" value={sid} />
      <input type="hidden" name="key" value={refKey} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold text-heading">Action</legend>
        {actions.map(([v, l, help]) => (
          <label key={v} className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
            <input
              type="radio"
              name="action"
              value={v}
              checked={choice === v}
              onChange={() => {
                setChoice(v);
                setConfirm(false);
              }}
              className="mt-1"
            />
            <span>
              <span className="font-semibold text-heading">{l}</span>
              <span className="block text-xs text-slate-text">{help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {choice === 'change_plan' ? (
        <label className={label}>
          New plan
          <select name="planCode" className={field} required defaultValue="">
            <option value="" disabled>
              Choose a plan
            </option>
            {plans.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className={label}>
        Reason for the audit record
        <textarea name="reason" className={area} required minLength={5} maxLength={500} />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1" />
        <span>I confirm: {picked?.[1].toLowerCase() ?? 'this change'}. Stripe applies it to the customer&apos;s live subscription.</span>
      </label>
      <Status state={state} />
      <div>
        <button type="submit" className={choice === 'cancel_now' ? danger : primary} disabled={disabled || pending || !confirm || done}>
          {pending ? 'Sending to Stripe…' : done ? 'Done' : 'Apply through Stripe'}
        </button>
      </div>
    </form>
  );
}

export function DisputeForm({ id, assignedToMe, evidence }: { id: string; assignedToMe: boolean; evidence: boolean }) {
  const [state, action, pending] = useActionState(disputeAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={label}>
          Owner
          <select name="assign" className={field} defaultValue="">
            <option value="">No change</option>
            {!assignedToMe ? <option value="me">Assign to me</option> : null}
            <option value="nobody">Unassign</option>
          </select>
        </label>
        <label className={label}>
          Evidence
          <select name="evidence" className={field} defaultValue="">
            <option value="">No change</option>
            {!evidence ? <option value="yes">Evidence submitted in Stripe</option> : <option value="no">Evidence not yet submitted</option>}
          </select>
        </label>
      </div>
      <label className={label}>
        Note for the audit record
        <textarea name="note" className={area} required minLength={5} maxLength={500} placeholder="What was done or decided" />
      </label>
      <Status state={state} />
      <div>
        <button type="submit" className={primary} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

export function FlagForm({ saleId }: { saleId: string }) {
  const [state, action, pending] = useActionState(flagAction, null);
  const done = state?.ok === true;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="saleId" value={saleId} />
      <label className={label}>
        Why should this transaction be reviewed?
        <textarea name="reason" className={area} required minLength={5} maxLength={500} />
      </label>
      <Status state={state} />
      <div>
        <button type="submit" className={primary} disabled={pending || done}>
          {pending ? 'Saving…' : done ? 'Flagged' : 'Flag for review'}
        </button>
      </div>
    </form>
  );
}

export function AlertActions({ id, status, mine }: { id: string; status: string; mine: boolean }) {
  const [state, action, pending] = useActionState(alertAction, null);
  const [op, setOp] = useState(status === 'open' ? 'acknowledge' : status === 'acknowledged' ? 'resolve' : 'reopen');
  const needsNote = op === 'resolve' || op === 'dismiss';
  const closed = status === 'resolved' || status === 'dismissed';
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <label className="flex flex-col gap-1 text-xs font-semibold text-heading">
        Action
        <select name="op" className="h-8 rounded-md border border-border bg-white px-2 text-xs" value={op} onChange={(e) => setOp(e.target.value)}>
          {closed ? (
            <option value="reopen">Reopen</option>
          ) : (
            <>
              {status === 'open' ? <option value="acknowledge">Acknowledge</option> : null}
              {!mine ? <option value="assign_me">Assign to me</option> : <option value="unassign">Unassign</option>}
              <option value="resolve">Resolve</option>
              <option value="dismiss">Dismiss</option>
            </>
          )}
        </select>
      </label>
      {needsNote ? (
        <label className="flex flex-col gap-1 text-xs font-semibold text-heading">
          Note
          <input name="note" className="h-8 w-56 rounded-md border border-border bg-white px-2 text-xs" required minLength={5} placeholder="What was done" />
        </label>
      ) : null}
      <button type="submit" className="h-8 rounded-md bg-primary px-3 text-xs font-semibold text-white disabled:opacity-50" disabled={pending}>
        {pending ? '…' : 'Apply'}
      </button>
      {state ? <span className={`text-xs ${state.ok ? 'text-success' : 'text-[#9D1737]'}`} role={state.ok ? 'status' : 'alert'}>{state.message}</span> : null}
    </form>
  );
}

export function ReconcileButton() {
  const [state, action, pending] = useActionState(reconcileAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <button type="submit" className="h-9 rounded-lg bg-gold px-4 text-sm font-semibold text-heading hover:bg-soft-gold disabled:opacity-50" disabled={pending}>
        {pending ? 'Checking…' : 'Run reconciliation now'}
      </button>
      <Status state={state} />
    </form>
  );
}
