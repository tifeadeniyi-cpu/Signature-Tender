'use client';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { marketStatusAction, releaseAction, setPriceAction, withdrawAction } from './actions';

export interface CellView {
  active: string | null;
  activeOverage: string | null;
  pending: string | null;
  pendingOverage: string | null;
  pendingId: string | null;
  pendingStatus: string | null;
  includedRequests: number | null;
}

export interface WorkbookRowView {
  countryCode: string;
  name: string;
  currency: string;
  status: string;
  statusLabel: string;
  readiness: string;
  cells: Record<string, CellView>;
}

type Editing = { row: WorkbookRowView; product: { code: string; label: string } };

/** Plain number from a formatted price ("£1.54" → "1.54", "¥1,375" → "1375"). */
const numeric = (s: string | null) => (s ? s.replace(/[^0-9.]/g, '') : '');

export function PriceWorkbook({
  rows,
  products,
  statuses,
}: {
  rows: WorkbookRowView[];
  products: { code: string; label: string }[];
  statuses: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!q ||
          r.name.toLowerCase().includes(q) ||
          r.countryCode.toLowerCase() === q ||
          r.currency.toLowerCase() === q) &&
        (!statusFilter || r.status === statusFilter) &&
        (!onlyChanges || Object.values(r.cells).some((c) => c.pendingId)),
    );
  }, [rows, query, statusFilter, onlyChanges]);

  const pendingIds = (list: WorkbookRowView[]) =>
    list.flatMap((r) => Object.values(r.cells).flatMap((c) => (c.pendingId ? [c.pendingId] : [])));
  const allPending = pendingIds(rows);
  const selectedRows = rows.filter((r) => selected.has(r.countryCode));

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn();
      setMessage({ ok: r.ok, text: r.message });
      router.refresh();
    });

  const release = (ids: string[], what: string) => {
    if (!ids.length) return;
    if (!window.confirm(`Release ${what}? New purchases will use these prices straight away.`))
      return;
    run(() => releaseAction(ids));
  };

  const toggle = (code: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(code)) n.delete(code);
      else n.add(code);
      return n;
    });

  return (
    <section aria-labelledby="workbook-h" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-white p-4">
        <div>
          <h2 id="workbook-h" className="font-display text-xl text-heading">
            Price workbook
          </h2>
          <p className="text-sm">
            {allPending.length
              ? `${allPending.length} change${allPending.length === 1 ? '' : 's'} waiting to be released.`
              : 'No changes waiting.'}{' '}
            Click any price in the table to change it.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!allPending.length || pending}
            onClick={() => release(allPending, `all ${allPending.length} waiting changes`)}
          >
            Release all waiting changes
          </Button>
        </div>
      </div>

      {message ? (
        <p role="status" className={cn('text-sm', message.ok ? 'text-success' : 'text-error')}>
          {message.text}
        </p>
      ) : null}

      {editing ? (
        <PriceEditor
          key={`${editing.row.countryCode}:${editing.product.code}`}
          editing={editing}
          busy={pending}
          error={message && !message.ok ? message.text : null}
          onCancel={() => setEditing(null)}
          onSave={(input) =>
            run(async () => {
              setMessage(null);
              const r = await setPriceAction(input);
              if (r.ok) setEditing(null);
              return r;
            })
          }
        />
      ) : null}

      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          Search
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Country, code or currency"
            className="rounded-lg border border-border px-2 py-1"
          />
        </label>
        <label className="flex flex-col gap-1">
          Market status
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-border px-2 py-1"
          >
            <option value="">All</option>
            {statuses.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={onlyChanges}
            onChange={(e) => setOnlyChanges(e.target.checked)}
          />
          Only rows with waiting changes
        </label>
        <span className="ml-auto">{visible.length} markets</span>
      </div>

      {selected.size ? (
        <BulkBar
          count={selected.size}
          busy={pending}
          statuses={statuses}
          onRelease={() =>
            release(pendingIds(selectedRows), `the waiting changes for ${selected.size} markets`)
          }
          onWithdraw={() => {
            const ids = pendingIds(selectedRows);
            if (ids.length && window.confirm(`Withdraw ${ids.length} waiting changes?`))
              run(() => withdrawAction(ids));
          }}
          onStatus={(status, reason) =>
            run(() => marketStatusAction([...selected], status as never, reason))
          }
          onClear={() => setSelected(new Set())}
        />
      ) : null}

      <div
        role="region"
        aria-label="Prices by market"
        tabIndex={0}
        className="max-h-[70vh] overflow-auto rounded-2xl border border-border bg-white"
      >
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 z-10 bg-blush text-xs">
            <tr>
              <th className="px-2 py-2">
                <span className="sr-only">Select</span>
              </th>
              <th className="px-2 py-2">Market</th>
              <th className="px-2 py-2">Status</th>
              {products.map((p) => (
                <th key={p.code} className="whitespace-nowrap px-2 py-2">
                  {p.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.countryCode} className="border-t border-border">
                <td className="px-2 py-1">
                  <input
                    type="checkbox"
                    aria-label={`Select ${r.name}`}
                    checked={selected.has(r.countryCode)}
                    onChange={() => toggle(r.countryCode)}
                  />
                </td>
                <th scope="row" className="whitespace-nowrap px-2 py-1 font-normal">
                  <span className="font-semibold text-heading">{r.name}</span>{' '}
                  <span className="text-xs">
                    {r.countryCode} · {r.currency}
                  </span>
                </th>
                <td className="whitespace-nowrap px-2 py-1 text-xs" title={r.readiness}>
                  {r.statusLabel}
                </td>
                {products.map((p) => {
                  const c = r.cells[p.code]!;
                  return (
                    <td key={p.code} className="px-1 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setMessage(null);
                          setEditing({ row: r, product: p });
                        }}
                        className="w-full rounded px-1 py-0.5 text-left hover:bg-primary-surface"
                      >
                        <span className="sr-only">{`Change ${p.label} for ${r.name}: `}</span>
                        {c.pending ? (
                          <>
                            <span className="block font-semibold text-primary">
                              {c.pending}
                              {c.pendingOverage ? ` +${c.pendingOverage}` : ''}
                            </span>
                            <span className="block text-xs line-through">
                              {c.active ?? 'not set'}
                            </span>
                          </>
                        ) : (
                          <span className="block">
                            {c.active ?? <span className="text-xs">not set</span>}
                            {c.activeOverage ? (
                              <span className="text-xs"> +{c.activeOverage}</span>
                            ) : null}
                          </span>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs">
        Bold prices are waiting to be released; the struck-through price is what customers pay
        today. Plan cells show the monthly price, then the price per extra request. Country prices
        show to customers only once that market&rsquo;s status is Checkout enabled.
      </p>
    </section>
  );
}

function PriceEditor({
  editing,
  busy,
  error,
  onCancel,
  onSave,
}: {
  editing: Editing;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (input: {
    countryCode: string;
    productCode: string;
    amount: number;
    overage: number | null;
    includedRequests: number | null;
    reason: string;
    release: boolean;
  }) => void;
}) {
  const { row, product } = editing;
  const cell = row.cells[product.code]!;
  const plan = product.code.startsWith('plan:');
  const [amount, setAmount] = useState(numeric(cell.pending ?? cell.active));
  const [overage, setOverage] = useState(numeric(cell.pendingOverage ?? cell.activeOverage));
  const [allowance, setAllowance] = useState(String(cell.includedRequests ?? ''));
  const [reason, setReason] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const releaseNow = useRef(false);
  // Open as a pop-up so the editor is in view wherever the price was clicked in the table.
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      onClose={onCancel}
      aria-label={`Change ${product.label} for ${row.name}`}
      className="m-auto w-[min(40rem,calc(100vw-1rem))] rounded-2xl border border-primary p-0 shadow-2xl backdrop:bg-primary/50"
    >
      <form
        className="flex flex-wrap items-end gap-3 bg-primary-surface p-5 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            release: releaseNow.current,
            countryCode: row.countryCode,
            productCode: product.code,
            amount: Number(amount),
            overage: plan ? Number(overage) : null,
            includedRequests: plan ? Number(allowance) : null,
            reason,
          });
        }}
      >
        <p className="w-full font-semibold text-heading">
          {product.label} for {row.name} ({row.currency})
          {cell.active ? (
            <span className="font-normal"> · customers pay {cell.active} today</span>
          ) : null}
        </p>
        <label className="flex flex-col gap-1">
          Price ({row.currency})
          <input
            required
            autoFocus
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-28 rounded-lg border border-border px-2 py-1"
          />
        </label>
        {plan ? (
          <>
            <label className="flex flex-col gap-1">
              Requests per month
              <input
                required
                inputMode="numeric"
                value={allowance}
                onChange={(e) => setAllowance(e.target.value)}
                className="w-24 rounded-lg border border-border px-2 py-1"
              />
            </label>
            <label className="flex flex-col gap-1">
              Each extra request ({row.currency})
              <input
                required
                inputMode="decimal"
                value={overage}
                onChange={(e) => setOverage(e.target.value)}
                className="w-28 rounded-lg border border-border px-2 py-1"
              />
            </label>
          </>
        ) : null}
        <label className="flex min-w-60 flex-1 flex-col gap-1">
          Reason for the change
          <input
            required
            minLength={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-lg border border-border px-2 py-1"
          />
        </label>
        {error ? (
          <p role="alert" className="w-full text-error">
            {error}
          </p>
        ) : null}
        <div className="flex w-full flex-wrap gap-2">
          <Button
            type="submit"
            loading={busy}
            onClick={(e) => {
              releaseNow.current = true;
              if (!window.confirm('Release this price now? New purchases use it straight away.')) {
                e.preventDefault();
                releaseNow.current = false;
              }
            }}
          >
            Save and release now
          </Button>
          <Button
            type="submit"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              releaseNow.current = false;
            }}
          >
            Save as draft
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function BulkBar({
  count,
  busy,
  statuses,
  onRelease,
  onWithdraw,
  onStatus,
  onClear,
}: {
  count: number;
  busy: boolean;
  statuses: { value: string; label: string }[];
  onRelease: () => void;
  onWithdraw: () => void;
  onStatus: (status: string, reason: string) => void;
  onClear: () => void;
}) {
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-blush/60 p-3 text-sm">
      <span className="font-semibold text-heading">{count} selected</span>
      <Button size="sm" disabled={busy} onClick={onRelease}>
        Release their changes
      </Button>
      <Button size="sm" variant="secondary" disabled={busy} onClick={onWithdraw}>
        Withdraw their changes
      </Button>
      <label className="flex flex-col gap-1">
        Set market status
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-border px-2 py-1"
        >
          <option value="">Choose…</option>
          {statuses.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Reason
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="rounded-lg border border-border px-2 py-1"
        />
      </label>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || !status || reason.trim().length < 3}
        onClick={() => onStatus(status, reason)}
      >
        Apply status
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>
        Clear selection
      </Button>
    </div>
  );
}
