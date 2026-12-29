'use client';
import { useActionState } from 'react';
import type { LedgerThresholds } from '@st/core';
import { addCostAction, thresholdsAction, type LedgerActionResult } from '../actions';

function Status({ state }: { state: LedgerActionResult }) {
  if (!state) return null;
  return (
    <p role={state.ok ? 'status' : 'alert'} className={`rounded-lg px-3 py-2 text-sm ${state.ok ? 'bg-success-bg text-success' : 'bg-[#F8E4E9] text-[#9D1737]'}`}>
      {state.message}
    </p>
  );
}
const label = 'flex flex-col gap-1 text-sm font-semibold text-heading';
const field = 'h-10 rounded-lg border border-border bg-white px-3 text-sm font-normal text-heading';
const primary = 'h-10 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50';

export function CostForm() {
  const [state, action, pending] = useActionState(addCostAction, null);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <label className={label}>
        Service
        <select name="service" className={field} required>
          <option value="signature_request">Send for signature</option>
          <option value="self_signing">Sign it yourself</option>
          <option value="signature_studio">Signature Studio</option>
          <option value="api">API</option>
        </select>
      </label>
      <label className={label}>
        Unit
        <select name="unit" className={field}>
          <option value="operation">Per operation</option>
          <option value="page">Per page</option>
        </select>
      </label>
      <label className={label}>
        Cost (US$)
        <input name="usd" type="number" min="0" max="1000" step="0.0001" required className={field} />
      </label>
      <label className={label}>
        Basis
        <select name="basis" className={field}>
          <option value="estimate">Estimate</option>
          <option value="vendor_invoice">Verified vendor invoice</option>
        </select>
      </label>
      <label className={label}>
        Effective from (optional)
        <input name="from" type="date" className={field} />
      </label>
      <label className={`${label} sm:col-span-2`}>
        Where the figure comes from
        <textarea name="note" required minLength={5} maxLength={500} className="min-h-16 rounded-lg border border-border px-3 py-2 text-sm font-normal" placeholder="e.g. Resend + S3 storage, November invoices" />
      </label>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <button type="submit" className={primary} disabled={pending}>{pending ? 'Saving…' : 'Add cost'}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

const FIELDS: [keyof LedgerThresholds, string, string][] = [
  ['large_purchase_usd', 'Large purchase (US$)', 'Alert when one payment is above this'],
  ['daily_volume_multiple', 'Unusual volume (× daily average)', 'Payments in 24 hours vs the 14-day average (at least 10)'],
  ['repeated_failures', 'Repeated payment failures', 'Failed payments for one customer in 24 hours'],
  ['refund_rate_pct', 'High refund rate (%)', 'Refunds as a share of payments over 30 days (at least 10 payments)'],
  ['promo_credits_per_day', 'Suspicious promotional credits', 'Promotional or referral credits to one workspace in 24 hours'],
  ['adjustment_credits', 'Unexpected balance change', 'Staff credit adjustment larger than this'],
  ['unit_cost_usd', 'High processing cost (US$ per unit)', 'A new cost estimate above this'],
];
export function ThresholdsForm({ t }: { t: LedgerThresholds }) {
  const [state, action, pending] = useActionState(thresholdsAction, null);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      {FIELDS.map(([k, l, help]) => (
        <label key={k} className={label}>
          {l}
          <input name={k} type="number" min="0" step="any" defaultValue={String(t[k] ?? '')} className={field} />
          <span className="text-xs font-normal text-slate-text">{help}</span>
        </label>
      ))}
      <label className="flex items-center gap-2 text-sm font-semibold text-heading">
        <input type="checkbox" name="negative_margin" defaultChecked={t.negative_margin !== false} /> Alert on negative-margin operations
      </label>
      <label className={`${label} sm:col-span-2`}>
        Reason for the change
        <input name="reason" required minLength={5} maxLength={500} className={field} />
      </label>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <button type="submit" className={primary} disabled={pending}>{pending ? 'Saving…' : 'Save thresholds'}</button>
        <Status state={state} />
      </div>
    </form>
  );
}
