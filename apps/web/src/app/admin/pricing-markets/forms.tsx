'use client';
import { useActionState, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import type { ServicePrice } from '@st/core/credits/pricing';
import { BILLING_UNITS } from '@st/core/credits/pricing';
import type { State } from './actions';

interface Preview {
  changes: { service: string; label: string; field: string; from: string; to: string }[];
  problems: string[];
  minChargeChanged: boolean;
}

function PreviewView({ p }: { p: Preview }) {
  return (
    <div
      className="mt-3 rounded-xl border border-border bg-ivory p-3 text-sm"
      data-testid="price-preview"
    >
      <p className="font-semibold text-heading">Preview: what publishing changes</p>
      {p.changes.length === 0 && !p.minChargeChanged ? (
        <p>No changes from the prices in force.</p>
      ) : null}
      <ul className="mt-1 list-disc pl-5">
        {p.changes.map((c, i) => (
          <li key={i}>
            {c.label}: {c.field} {c.from} → {c.to}
          </li>
        ))}
        {p.minChargeChanged ? <li>Minimum charge changes.</li> : null}
      </ul>
      {p.problems.length ? (
        <Alert tone="error" className="mt-2">
          {p.problems.join(' ')}
        </Alert>
      ) : null}
    </div>
  );
}

/** A server-action form; `confirm` asks before submitting; shows the result and any preview. */
export function ActionForm({
  action,
  submit,
  children,
  confirm,
  variant = 'primary',
  className,
}: {
  action: (p: State, f: FormData) => Promise<State>;
  submit: string;
  children?: ReactNode;
  confirm?: string;
  variant?: 'primary' | 'secondary' | 'gold' | 'danger';
  className?: string;
}) {
  const [state, act, pending] = useActionState(action, null);
  return (
    <form
      action={act}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {children}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant={variant} loading={pending}>
          {submit}
        </Button>
        {state ? (
          <span className={state.ok ? 'text-xs text-success' : 'text-xs text-error'} role="status">
            {state.message}
          </span>
        ) : null}
      </div>
      {state?.preview ? <PreviewView p={state.preview as Preview} /> : null}
    </form>
  );
}

const usd = (micros: number) => (micros / 1_000_000).toString();

/**
 * Inline editor for a service price draft. "pricing" shows base credits and status; "usage" shows
 * billing units, included usage and extra-usage charges. Both edit the same draft.
 */
export function ServicePriceEditor({
  draftId,
  prices: initial,
  minChargeUSD,
  note,
  view,
  creditPriceCents,
  save,
}: {
  draftId: string;
  prices: ServicePrice[];
  minChargeUSD: number;
  note: string;
  view: 'pricing' | 'usage';
  creditPriceCents: number;
  save: (p: State, f: FormData) => Promise<State>;
}) {
  const [rows, setRows] = useState(initial);
  const set = (i: number, patch: Partial<ServicePrice>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  const cell = 'h-8 w-20 rounded border border-border px-1.5 text-sm';
  return (
    <ActionForm action={save} submit="Save draft and preview" key={draftId}>
      <input type="hidden" name="prices" value={JSON.stringify(rows)} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-text">
            {view === 'pricing' ? (
              <tr>
                <th className="py-2">Service</th>
                <th>Credits</th>
                <th>Reference price</th>
                <th>Min. credits</th>
                <th>Est. processing cost (USD)</th>
                <th>Status</th>
                <th>Active</th>
              </tr>
            ) : (
              <tr>
                <th className="py-2">Service</th>
                <th>Billing unit</th>
                <th>Included</th>
                <th>Extra credits</th>
                <th>Per (units)</th>
                <th>Max units</th>
                <th>Est. provider cost (USD)</th>
              </tr>
            )}
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.service} className="border-t border-border">
                <td className="py-1.5 pr-2">
                  <span className="font-medium text-heading">{r.label}</span>
                  <span className="block text-xs text-slate-text">{r.service}</span>
                </td>
                {view === 'pricing' ? (
                  <>
                    <td>
                      <input
                        aria-label={`${r.label} credits`}
                        className={cell}
                        value={r.credits}
                        onChange={(e) => set(i, { credits: num(e.target.value) })}
                      />
                    </td>
                    <td className="tabular-nums">
                      ${((Math.max(r.credits, r.minCredits) * creditPriceCents) / 100).toFixed(2)}
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} minimum credits`}
                        className={cell}
                        value={r.minCredits}
                        onChange={(e) => set(i, { minCredits: num(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} processing cost`}
                        className={cell}
                        value={usd(r.operatingCostMicros)}
                        onChange={(e) =>
                          set(i, {
                            operatingCostMicros: Math.round(
                              (Number(e.target.value) || 0) * 1_000_000,
                            ),
                          })
                        }
                      />
                    </td>
                    <td>
                      <select
                        aria-label={`${r.label} status`}
                        className="h-8 rounded border border-border px-1 text-sm"
                        value={r.status}
                        onChange={(e) =>
                          set(i, { status: e.target.value as ServicePrice['status'] })
                        }
                      >
                        <option value="approved">Approved</option>
                        <option value="proposed">Proposed</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${r.label} active`}
                        checked={r.active}
                        onChange={(e) => set(i, { active: e.target.checked })}
                      />
                    </td>
                  </>
                ) : (
                  <>
                    <td>
                      <select
                        aria-label={`${r.label} billing unit`}
                        className="h-8 rounded border border-border px-1 text-sm"
                        value={r.unit}
                        onChange={(e) => set(i, { unit: e.target.value as ServicePrice['unit'] })}
                      >
                        {BILLING_UNITS.map((u) => (
                          <option key={u} value={u}>
                            per {u}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} included units`}
                        className={cell}
                        value={r.includedUnits}
                        onChange={(e) => set(i, { includedUnits: num(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} extra credits`}
                        className={cell}
                        value={r.additionalCredits}
                        onChange={(e) => set(i, { additionalCredits: num(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} units per block`}
                        className={cell}
                        value={r.blockUnits}
                        onChange={(e) => set(i, { blockUnits: Math.max(1, num(e.target.value)) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} max units`}
                        className={cell}
                        value={r.maxUnits}
                        onChange={(e) => set(i, { maxUnits: num(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${r.label} provider cost`}
                        className={cell}
                        value={usd(r.providerCostMicros)}
                        onChange={(e) =>
                          set(i, {
                            providerCostMicros: Math.round(
                              (Number(e.target.value) || 0) * 1_000_000,
                            ),
                          })
                        }
                      />
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 grid max-w-xl gap-3 text-sm sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          Minimum charge per operation (USD)
          <input
            name="minChargeUSD"
            defaultValue={(minChargeUSD / 100).toFixed(2)}
            className="h-9 rounded-lg border border-border px-2"
          />
        </label>
        <label className="flex flex-col gap-1">
          Note
          <input
            name="note"
            defaultValue={note}
            maxLength={500}
            className="h-9 rounded-lg border border-border px-2"
          />
        </label>
      </div>
    </ActionForm>
  );
}
