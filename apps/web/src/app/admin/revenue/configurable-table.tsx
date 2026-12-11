'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Columns3 } from 'lucide-react';

export interface ColDef {
  key: string;
  label: string;
  numeric?: boolean;
  /** Hidden until the viewer turns it on. */
  optional?: boolean;
  mono?: boolean;
  /** Lets long text wrap; other cells stay on one line and the table scrolls sideways. */
  wrap?: boolean;
}
export interface RowDef {
  key: string;
  /** Opens the details drawer for this row. */
  href?: string;
  cells: Record<string, string | null>;
  /** Cells that should link to the drawer (usually the reference). */
  linkKey?: string;
  /** Short label for the compact phone card. */
  title?: string;
  subtitle?: string;
  amount?: string;
  status?: string;
}

/**
 * A server-paginated table with column configuration. The viewer's column choice is kept in this
 * browser only (localStorage) and holds no customer data. On phones each row becomes a card.
 */
export function ConfigurableTable({
  id,
  caption,
  columns,
  rows,
  empty,
}: {
  id: string;
  caption: string;
  columns: ColDef[];
  rows: RowDef[];
  empty: string;
}) {
  const storage = `st.admin.cols.${id}`;
  const [hidden, setHidden] = useState<string[]>(() => columns.filter((c) => c.optional).map((c) => c.key));
  useEffect(() => {
    try {
      const v = localStorage.getItem(storage);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading a saved preference once
      if (v) setHidden(JSON.parse(v) as string[]);
    } catch {
      /* no saved preference */
    }
  }, [storage]);
  const toggle = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const shown = columns.filter((c) => !hidden.includes(c.key));
  if (!rows.length) return <p className="rounded-lg bg-ivory px-3 py-8 text-center text-sm">{empty}</p>;
  return (
    <div className="flex flex-col gap-2">
      <details className="relative self-end print:hidden">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs font-semibold text-heading hover:bg-cream">
          <Columns3 className="size-3.5" aria-hidden /> Columns
        </summary>
        <fieldset className="absolute right-0 z-20 mt-1 w-56 rounded-xl border border-border bg-white p-2 text-sm shadow-lg">
          <legend className="sr-only">Visible columns</legend>
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-cream">
              <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => toggle(c.key)} />
              {c.label}
            </label>
          ))}
        </fieldset>
      </details>
      <div className="hidden overflow-x-auto md:block" tabIndex={0} role="region" aria-label={caption}>
        <table className="w-full min-w-[720px] text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="text-xs text-slate-text">
            <tr>
              {shown.map((c) => (
                <th key={c.key} scope="col" className={`whitespace-nowrap py-2 pr-3 font-semibold ${c.numeric ? 'text-right' : ''}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.key} className="hover:bg-ivory">
                {shown.map((c) => {
                  const v = r.cells[c.key] ?? '—';
                  const cls = `py-2 pr-3 ${c.wrap ? 'min-w-40' : 'whitespace-nowrap'} ${c.numeric ? 'text-right tabular-nums' : ''} ${c.mono ? 'font-mono text-xs' : ''}`;
                  return (
                    <td key={c.key} className={cls}>
                      {r.href && c.key === (r.linkKey ?? columns[0]!.key) ? (
                        <Link href={r.href} scroll={false} className="text-primary underline">
                          {v}
                        </Link>
                      ) : (
                        v
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col divide-y divide-border md:hidden">
        {rows.map((r) => {
          const body = (
            <span className="flex justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="block font-mono text-xs text-primary">{r.cells[r.linkKey ?? columns[0]!.key]}</span>
                {r.title ? <span className="block truncate">{r.title}</span> : null}
                {r.subtitle ? <span className="block text-xs text-slate-text">{r.subtitle}</span> : null}
              </span>
              <span className="shrink-0 text-right">
                {r.amount ? <span className="block tabular-nums">{r.amount}</span> : null}
                {r.status ? <span className="block text-xs">{r.status}</span> : null}
              </span>
            </span>
          );
          return (
            <li key={r.key} className="py-2">
              {r.href ? (
                <Link href={r.href} scroll={false} className="block">
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
