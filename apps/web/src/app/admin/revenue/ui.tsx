import type { ReactNode } from 'react';
import Link from 'next/link';
import { Maximize2, Minimize2, X } from 'lucide-react';

/**
 * Shared pieces for the Transactions & Revenue tabs: a GET filter form (filters live in the URL
 * so a view can be shared and exported as shown), server-side pagination, and the right-side
 * details drawer, which loads its record only when opened.
 */

export function FilterForm({
  params,
  drop = [],
  children,
  label,
}: {
  /** Current URL parameters to carry over (period, tab, currency). */
  params: URLSearchParams;
  /** Parameters this form sets itself, so they are not carried twice. */
  drop?: string[];
  children: ReactNode;
  label: string;
}) {
  const keep = [...params.entries()].filter(
    ([k]) => !drop.includes(k) && !['page', 'txn', 'sub', 'dtab', 'expand'].includes(k),
  );
  return (
    <form method="get" action="/admin/revenue" className="flex flex-wrap items-end gap-2 print:hidden" aria-label={label}>
      {keep.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {children}
      <button type="submit" className="h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:opacity-90">
        Apply
      </button>
    </form>
  );
}

const field = 'h-9 rounded-lg border border-border bg-white px-2 text-sm text-heading';

export function SearchField({ name = 'q', value, label, placeholder }: { name?: string; value?: string; label: string; placeholder: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
      {label}
      <input type="search" name={name} defaultValue={value ?? ''} placeholder={placeholder} maxLength={120} className={`${field} w-64`} />
    </label>
  );
}

export function SelectField({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value?: string;
  options: readonly (readonly [string, string])[];
}) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
      {label}
      <select name={name} defaultValue={value ?? ''} className={field}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NumberField({ name, label, value }: { name: string; label: string; value?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-heading">
      {label}
      <input type="number" name={name} min={0} step="0.01" defaultValue={value ?? ''} className={`${field} w-24`} />
    </label>
  );
}

export function Pager({ params, total, page, size, label }: { params: URLSearchParams; total: number; page: number; size: number; label: string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const link = (n: number) => {
    const q = new URLSearchParams(params);
    q.delete('txn');
    q.delete('sub');
    if (n <= 1) q.delete('page');
    else q.set('page', String(n));
    return `/admin/revenue?${q}`;
  };
  const sizeLink = (s: number) => {
    const q = new URLSearchParams(params);
    q.delete('page');
    q.set('size', String(s));
    return `/admin/revenue?${q}`;
  };
  return (
    <nav aria-label={`${label} pages`} className="flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
      <span>
        {total === 0 ? 'No results' : `${(page - 1) * size + 1}–${Math.min(total, page * size)} of ${total.toLocaleString('en-US')}`}
      </span>
      <span className="flex items-center gap-1">
        Rows:
        {[25, 50, 100].map((s) => (
          <Link key={s} href={sizeLink(s)} aria-current={s === size ? 'true' : undefined} className={`rounded px-1.5 py-0.5 ${s === size ? 'bg-primary text-white' : 'hover:bg-cream'}`}>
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

/** Right-side details panel. Closing or switching tabs is a link, so it works without scripts. */
export function Drawer({
  title,
  subtitle,
  params,
  idKey,
  tabs,
  active,
  expanded,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  params: URLSearchParams;
  idKey: 'txn' | 'sub';
  tabs: readonly (readonly [string, string])[];
  active: string;
  expanded: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const close = new URLSearchParams(params);
  close.delete(idKey);
  close.delete('dtab');
  close.delete('expand');
  const tabLink = (t: string) => {
    const q = new URLSearchParams(params);
    q.set('dtab', t);
    return `/admin/revenue?${q}`;
  };
  const expandQ = new URLSearchParams(params);
  if (expanded) expandQ.delete('expand');
  else expandQ.set('expand', '1');
  return (
    <div className="fixed inset-0 z-40 flex justify-end print:static print:block" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <Link href={`/admin/revenue?${close}`} scroll={false} aria-label="Close details" className="absolute inset-0 bg-navy/40 print:hidden" />
      <aside className={`relative flex h-full w-full flex-col overflow-hidden bg-white shadow-2xl ${expanded ? 'max-w-5xl' : 'max-w-xl'}`}>
        <header className="flex items-start justify-between gap-2 border-b border-border bg-heading px-5 py-4 text-white">
          <div className="min-w-0">
            <h2 id="drawer-title" className="truncate font-display text-xl text-white">
              {title}
            </h2>
            {subtitle ? <p className="text-xs text-slate-200">{subtitle}</p> : null}
          </div>
          <div className="flex shrink-0 gap-1 print:hidden">
            <Link href={`/admin/revenue?${expandQ}`} scroll={false} className="rounded-md p-1.5 hover:bg-white/10" aria-label={expanded ? 'Collapse panel' : 'Expand panel'}>
              {expanded ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
            </Link>
            <Link href={`/admin/revenue?${close}`} scroll={false} className="rounded-md p-1.5 hover:bg-white/10" aria-label="Close details">
              <X className="size-4" aria-hidden />
            </Link>
          </div>
        </header>
        {actions ? <div className="flex flex-wrap gap-2 border-b border-border px-5 py-3 print:hidden">{actions}</div> : null}
        <nav aria-label="Detail sections" className="overflow-x-auto border-b border-border print:hidden">
          <ul className="flex min-w-max gap-1 px-3 py-2">
            {tabs.map(([k, l]) => (
              <li key={k}>
                <Link
                  href={tabLink(k)}
                  scroll={false}
                  aria-current={k === active ? 'page' : undefined}
                  className={`block rounded-lg px-3 py-1.5 text-sm font-semibold ${k === active ? 'bg-gold text-heading' : 'text-heading hover:bg-cream'}`}
                >
                  {l}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex-1 overflow-y-auto px-5 py-4 text-sm">{children}</div>
      </aside>
    </div>
  );
}

export function Fields({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-slate-text">{k}</dt>
          <dd className="min-w-0 break-words text-heading">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Stat({ label, value, sub, info, href }: { label: string; value: string; sub?: string; info: string; href?: string }) {
  const body = (
    <div className="h-full rounded-2xl border border-border bg-white p-4 shadow-card">
      <p className="flex items-center gap-1 text-sm font-semibold text-heading">
        {label}
        <span className="cursor-help text-xs font-normal text-slate-text" title={info}>
          ⓘ<span className="sr-only">{info}</span>
        </span>
      </p>
      <p className="font-display text-2xl text-heading tabular-nums">{value}</p>
      {sub ? <p className="text-xs text-slate-text">{sub}</p> : null}
    </div>
  );
  return href ? (
    <Link href={href} className="block rounded-2xl">
      {body}
    </Link>
  ) : (
    body
  );
}

export const fmtDateTime = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(iso)) + ' UTC'
    : '—';
export const fmtDay = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso)) : '—';
