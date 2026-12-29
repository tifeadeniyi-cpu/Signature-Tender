'use client';
import { useState, useTransition } from 'react';
import { Plus, Trash2, MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormStatus } from '@/components/ui/form-status';
import { PdfPages } from '@/components/documents/pdf-pages';
import type { ActionState } from '@/lib/action-result';
import { cn } from '@/lib/cn';
import { saveTemplateVariablesAction } from '../../actions';

type VType =
  | 'text'
  | 'long_text'
  | 'number'
  | 'currency'
  | 'date'
  | 'email'
  | 'phone'
  | 'dropdown'
  | 'checkbox'
  | 'address';
interface Placement {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Variable {
  key: string;
  label: string;
  type: VType;
  required: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: string[];
  placement: Placement | null;
  reviewRequired?: boolean;
}

const TYPES: [VType, string][] = [
  ['text', 'Text'],
  ['long_text', 'Long text'],
  ['number', 'Number'],
  ['currency', 'Currency'],
  ['date', 'Date'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['dropdown', 'Dropdown'],
  ['checkbox', 'Checkbox'],
  ['address', 'Address'],
];
const input = 'h-9 rounded-lg border border-border bg-white px-2 text-sm';
const keyFrom = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'v$1')
    .slice(0, 40) || 'detail';

/**
 * Fill-in details: what the sender completes each time the template is used, and where each one
 * is printed. Choose a detail, then click the page where it should appear.
 */
export function VariablesEditor({
  templateId,
  disabled,
  initial,
  pageCount,
}: {
  templateId: string;
  disabled: boolean;
  initial: Variable[];
  pageCount: number;
}) {
  const [list, setList] = useState<Variable[]>(initial);
  const [active, setActive] = useState<number | null>(initial.length ? 0 : null);
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();
  const set = (i: number, patch: Partial<Variable>) =>
    setList((l) => l.map((v, j) => (j === i ? { ...v, ...patch } : v)));

  function add() {
    const n = list.length + 1;
    setList((l) => [
      ...l,
      { key: `detail_${n}`, label: `Detail ${n}`, type: 'text', required: true, placement: null },
    ]);
    setActive(list.length);
  }
  function place(page: number, x: number, y: number) {
    if (active === null || disabled) return;
    const v = list[active]!;
    const tall = v.type === 'long_text' || v.type === 'address';
    const width = 0.34;
    const height = tall ? 0.07 : 0.024;
    set(active, {
      placement: {
        page,
        x: Math.min(Math.max(0, x), 1 - width),
        y: Math.min(Math.max(0, y - height / 2), 1 - height),
        width,
        height,
      },
      reviewRequired: false,
    });
  }
  function save() {
    start(async () => {
      setState(
        await saveTemplateVariablesAction(
          templateId,
          list.map(({ reviewRequired: _r, ...v }) => ({
            ...v,
            options: v.type === 'dropdown' ? (v.options ?? []).filter(Boolean) : undefined,
            placeholder: v.placeholder || undefined,
            defaultValue: v.defaultValue || undefined,
          })),
        ),
      );
    });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]" data-testid="variables-editor">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-text">
          Add the details people fill in each time (for example Client Name or Effective Date).
          Choose one, then click the page where it should print.
        </p>
        <ul className="flex flex-col gap-2">
          {list.map((v, i) => (
            <li
              key={i}
              className={cn(
                'rounded-xl border bg-white p-3',
                active === i ? 'border-gold ring-2 ring-gold/30' : 'border-border',
              )}
            >
              <button
                type="button"
                onClick={() => setActive(i)}
                className="flex w-full items-center justify-between text-left text-sm font-semibold text-heading"
                aria-pressed={active === i}
              >
                <span className="truncate">{v.label || 'Untitled detail'}</span>
                <span
                  className={cn(
                    'flex items-center gap-1 text-xs font-normal',
                    v.placement && !v.reviewRequired ? 'text-success' : 'text-warning',
                  )}
                >
                  <MapPin className="size-3.5" aria-hidden />
                  {v.placement
                    ? v.reviewRequired
                      ? 'Check placement'
                      : `Page ${v.placement.page}`
                    : 'Not placed'}
                </span>
              </button>
              {active === i ? (
                <fieldset disabled={disabled} className="mt-3 grid gap-2">
                  <label className="flex flex-col gap-1 text-xs font-medium text-heading">
                    Label
                    <input
                      value={v.label}
                      maxLength={60}
                      onChange={(e) => {
                        const label = e.target.value;
                        const auto = v.key === keyFrom(v.label) || /^detail_\d+$/.test(v.key);
                        set(i, { label, ...(auto ? { key: keyFrom(label) } : {}) });
                      }}
                      className={input}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
                      Type
                      <select
                        value={v.type}
                        onChange={(e) => set(i, { type: e.target.value as VType })}
                        className={input}
                      >
                        {TYPES.map(([t, l]) => (
                          <option key={t} value={t}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-end gap-2 pb-2 text-xs font-medium text-heading">
                      <input
                        type="checkbox"
                        checked={v.required}
                        onChange={(e) => set(i, { required: e.target.checked })}
                        className="size-4"
                      />{' '}
                      Required
                    </label>
                  </div>
                  {v.type === 'dropdown' ? (
                    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
                      Options (one per line)
                      <textarea
                        rows={3}
                        value={(v.options ?? []).join('\n')}
                        onChange={(e) => set(i, { options: e.target.value.split('\n') })}
                        className="rounded-lg border border-border px-2 py-1 text-sm"
                      />
                    </label>
                  ) : null}
                  <label className="flex flex-col gap-1 text-xs font-medium text-heading">
                    Default value (optional)
                    <input
                      value={v.defaultValue ?? ''}
                      maxLength={160}
                      onChange={(e) => set(i, { defaultValue: e.target.value })}
                      className={input}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-heading">
                    Hint shown in the box (optional)
                    <input
                      value={v.placeholder ?? ''}
                      maxLength={80}
                      onChange={(e) => set(i, { placeholder: e.target.value })}
                      className={input}
                    />
                  </label>
                  <p className="text-[11px] text-slate-text">Key: {v.key}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setList((l) => l.filter((_, j) => j !== i));
                      setActive(null);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden /> Remove detail
                  </Button>
                </fieldset>
              ) : null}
            </li>
          ))}
        </ul>
        {disabled ? null : (
          <>
            <Button type="button" variant="secondary" onClick={add} disabled={list.length >= 40}>
              <Plus className="size-4" aria-hidden /> Add detail
            </Button>
            <FormStatus state={state} />
            <Button type="button" onClick={save} loading={pending}>
              Save fill-in details
            </Button>
          </>
        )}
      </div>
      <div className="rounded-2xl bg-cream/60 p-3">
        <p className="mb-2 text-xs text-slate-text" role="status">
          {active !== null && list[active]
            ? `Click the page to place “${list[active]!.label}”.`
            : 'Choose a detail to place it.'}{' '}
          The document has {pageCount} page{pageCount === 1 ? '' : 's'}.
        </p>
        <PdfPages
          src={`/api/templates/${templateId}/file`}
          maxWidth={760}
          onPageClick={place}
          overlay={(page) =>
            list.map((v, i) =>
              v.placement && v.placement.page === page ? (
                <div
                  key={i}
                  className={cn(
                    'pointer-events-none absolute flex items-center rounded border-2 px-1 text-[10px] font-semibold',
                    i === active
                      ? 'border-gold bg-soft-gold/60 text-primary'
                      : 'border-primary/40 bg-white/70 text-primary',
                    v.reviewRequired && 'border-warning',
                  )}
                  style={{
                    left: `${v.placement.x * 100}%`,
                    top: `${v.placement.y * 100}%`,
                    width: `${v.placement.width * 100}%`,
                    height: `${v.placement.height * 100}%`,
                  }}
                >
                  {v.label}
                </div>
              ) : null,
            )
          }
        />
      </div>
    </div>
  );
}
