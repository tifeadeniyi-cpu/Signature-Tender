import type { ReactNode } from 'react';
import Link from 'next/link';

/**
 * Transactions & Revenue charts. Server-rendered HTML: a native multi-line tooltip on every mark,
 * a link on every bar where it filters a report, and a "Show as table" view so nothing depends on
 * seeing the chart. Money and counts are never drawn on the same axis.
 */
export const REV = {
  navy: '#0D1B33',
  royal: '#172D4D',
  gold: '#D8AF68',
  softGold: '#F3DEB4',
  cream: '#F6F0E7',
  green: '#218547',
  burgundy: '#9D1737',
  gray: '#9CA3AF',
  blue: '#3E6CA8',
} as const;

function TableView({ caption, head, rows }: { caption: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <details className="mt-2 text-xs print:hidden">
      <summary className="cursor-pointer font-semibold text-primary">Show as table</summary>
      <div className="overflow-x-auto">
        <table className="mt-2 w-full text-left">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h} scope="col" className="py-1 pr-2 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-border/60">
                {r.map((c, j) => (
                  <td key={j} className="py-1 pr-2 tabular-nums">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function RevLegend({ items }: { items: { label: string; color: string; outline?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-3 text-xs" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span
            className="size-2.5 rounded-sm"
            style={i.outline ? { border: `2px solid ${i.color}` } : { background: i.color }}
            aria-hidden
          />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * One value per interval as vertical bars, with an optional comparison series drawn as an outline
 * bar behind each one. Values below zero hang under the zero line in burgundy.
 */
export function TrendBars({
  caption,
  labels,
  values,
  compare,
  format,
  tooltip,
  href,
  color = REV.gold,
  empty = 'No transactions were recorded in this period.',
  tableHead,
  tableRows,
}: {
  caption: string;
  labels: string[];
  values: number[];
  compare?: (number | null)[] | null;
  format: (n: number) => string;
  /** Lines shown when hovering a bar. */
  tooltip: (i: number) => string[];
  href?: (i: number) => string;
  color?: string;
  empty?: string;
  tableHead: string[];
  tableRows: ReactNode[][];
}) {
  const all = [...values, ...(compare ?? []).map((v) => v ?? 0)];
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  if (labels.length === 0 || (max === 0 && min === 0))
    return (
      <>
        <p className="rounded-lg bg-ivory px-3 py-10 text-center text-sm">{empty}</p>
        {labels.length ? <TableView caption={caption} head={tableHead} rows={tableRows} /> : null}
      </>
    );
  const span = max - min || 1;
  const zero = (max / span) * 100; // % from top where zero sits
  const every = Math.max(1, Math.ceil(labels.length / 10));
  const ticks = min < 0 ? [max, 0, min] : [max, max / 2, 0];
  return (
    <figure>
      <div className="flex gap-2">
        <div
          className="relative h-48 w-14 shrink-0 text-right text-[10px] text-slate-text"
          aria-hidden
        >
          {ticks.map((t, i) => (
            <span
              key={i}
              className="absolute right-0 -translate-y-1/2"
              style={{ top: `${((max - t) / span) * 100}%` }}
            >
              {format(t)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div aria-hidden className="relative flex h-48 gap-[3px]">
            <div className="absolute inset-x-0 border-t border-border" style={{ top: `${zero}%` }} />
            {labels.map((l, i) => {
              const v = values[i] ?? 0;
              const c = compare?.[i] ?? null;
              const h = (Math.abs(v) / span) * 100;
              const ch = c == null ? 0 : (Math.abs(c) / span) * 100;
              const tip = tooltip(i).join('\n');
              const bar = (
                <div className="relative h-full w-full max-w-10" title={tip}>
                  {c != null && c !== 0 ? (
                    <div
                      className="absolute inset-x-0 rounded-sm border-2 border-dashed"
                      style={{
                        borderColor: REV.royal,
                        opacity: 0.35,
                        height: `${ch}%`,
                        ...(c >= 0 ? { bottom: `${100 - zero}%` } : { top: `${zero}%` }),
                      }}
                    />
                  ) : null}
                  <div
                    className="absolute inset-x-[15%] transition-opacity hover:opacity-80"
                    style={{
                      height: `${h}%`,
                      minHeight: v ? 2 : 0,
                      background: v < 0 ? REV.burgundy : color,
                      borderRadius: v < 0 ? '0 0 4px 4px' : '4px 4px 0 0',
                      ...(v >= 0 ? { bottom: `${100 - zero}%` } : { top: `${zero}%` }),
                    }}
                  />
                </div>
              );
              const cls = 'flex h-full min-w-0 flex-1 justify-center';
              return href ? (
                <Link key={l + i} href={href(i)} tabIndex={-1} scroll={false} className={cls}>
                  {bar}
                </Link>
              ) : (
                <div key={l + i} className={cls}>
                  {bar}
                </div>
              );
            })}
          </div>
          <div aria-hidden className="mt-1 flex gap-[3px] text-[10px] text-slate-text">
            {labels.map((l, i) => (
              <span key={l + i} className="min-w-0 flex-1 whitespace-nowrap text-center">
                {i % every === 0 ? l : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="sr-only">{caption}</figcaption>
      <TableView caption={caption} head={tableHead} rows={tableRows} />
    </figure>
  );
}

/** Grouped vertical bars: several count series side by side per interval, on one count axis. */
export function GroupedBars({
  caption,
  labels,
  series,
  href,
  empty = 'No transactions were recorded in this period.',
  format = (n: number) => n.toLocaleString('en-US'),
}: {
  caption: string;
  labels: string[];
  series: { name: string; color: string; values: number[]; href?: (i: number) => string }[];
  href?: (i: number) => string;
  empty?: string;
  format?: (n: number) => string;
}) {
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const tableRows = labels.map((l, i) => [l, ...series.map((s) => format(s.values[i] ?? 0))]);
  if (!labels.length || max === 0)
    return (
      <>
        <p className="rounded-lg bg-ivory px-3 py-10 text-center text-sm">{empty}</p>
        {labels.length ? (
          <TableView caption={caption} head={['Interval', ...series.map((s) => s.name)]} rows={tableRows} />
        ) : null}
      </>
    );
  const every = Math.max(1, Math.ceil(labels.length / 10));
  return (
    <figure>
      <div className="flex gap-2">
        <div
          className="flex h-40 w-8 shrink-0 flex-col justify-between text-right text-[10px] text-slate-text"
          aria-hidden
        >
          <span>{format(max)}</span>
          <span>{format(Math.round(max / 2))}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div aria-hidden className="flex h-40 items-end gap-[3px] border-b border-border">
            {labels.map((l, i) => (
              <div key={l + i} className="flex h-full min-w-0 flex-1 items-end justify-center gap-[1px]">
                {series.map((s) => {
                  const v = s.values[i] ?? 0;
                  const el = (
                    <div
                      title={`${l}\n${s.name}: ${format(v)}`}
                      className="w-full max-w-3 rounded-t transition-opacity hover:opacity-80"
                      style={{ height: `${(v / max) * 100}%`, minHeight: v ? 2 : 0, background: s.color }}
                    />
                  );
                  const link = s.href ?? href;
                  return link ? (
                    <Link
                      key={s.name}
                      href={link(i)}
                      tabIndex={-1}
                      scroll={false}
                      className="flex h-full w-full max-w-3 items-end"
                    >
                      {el}
                    </Link>
                  ) : (
                    <div key={s.name} className="flex h-full w-full max-w-3 items-end">
                      {el}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div aria-hidden className="mt-1 flex gap-[3px] text-[10px] text-slate-text">
            {labels.map((l, i) => (
              <span key={l + i} className="min-w-0 flex-1 whitespace-nowrap text-center">
                {i % every === 0 ? l : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="sr-only">{caption}</figcaption>
      <TableView caption={caption} head={['Interval', ...series.map((s) => s.name)]} rows={tableRows} />
    </figure>
  );
}

/**
 * Donut for non-negative shares of one money total. When any share is negative (refunds larger
 * than collections for a product) a donut would mislead, so a signed bar list is shown instead.
 */
export function MoneyDonut({
  caption,
  segments,
  center,
  centerLabel,
  format,
}: {
  caption: string;
  segments: { label: string; value: number; color: string; href?: string; detail?: string }[];
  center: string;
  centerLabel: string;
  format: (n: number) => string;
}) {
  const negative = segments.some((s) => s.value < 0);
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
  const pct = (v: number) => (total > 0 ? (v / total) * 100 : 0);
  const rows = segments.map((s) => [
    s.label,
    format(s.value),
    negative ? '—' : `${pct(s.value).toFixed(1)}%`,
  ]);
  if (negative) {
    const maxAbs = Math.max(1, ...segments.map((s) => Math.abs(s.value)));
    return (
      <figure>
        <p className="mb-2 text-xs text-slate-text">
          Refunds exceeded collections for at least one product in this period, so shares are shown
          as signed bars instead of a donut.
        </p>
        <ul className="flex flex-col gap-2 text-sm">
          {segments.map((s) => (
            <li key={s.label} className="grid grid-cols-[9rem_1fr_6rem] items-center gap-2" title={s.detail}>
              {s.href ? (
                <Link href={s.href} className="truncate hover:underline">
                  {s.label}
                </Link>
              ) : (
                <span className="truncate">{s.label}</span>
              )}
              <span className="relative h-2.5 rounded-full bg-cream" aria-hidden>
                <span
                  className="absolute top-0 h-full rounded-full"
                  style={{
                    width: `${(Math.abs(s.value) / maxAbs) * 50}%`,
                    left: s.value >= 0 ? '50%' : `${50 - (Math.abs(s.value) / maxAbs) * 50}%`,
                    background: s.value < 0 ? REV.burgundy : s.color,
                  }}
                />
              </span>
              <span className="text-right tabular-nums text-heading">{format(s.value)}</span>
            </li>
          ))}
        </ul>
        <figcaption className="sr-only">{caption}</figcaption>
        <TableView caption={caption} head={['Service', 'Net collected', 'Share']} rows={rows} />
      </figure>
    );
  }
  const r = 15.915;
  let offset = 25;
  const shown = segments.filter((s) => s.value > 0);
  return (
    <figure>
      <div className="flex flex-col items-center gap-4">
        <div className="relative size-44 shrink-0">
          <svg viewBox="0 0 42 42" className="size-full" role="img" aria-label={caption}>
            <circle cx="21" cy="21" r={r} fill="none" stroke={REV.cream} strokeWidth="6.5" />
            {total > 0
              ? shown.map((s) => {
                  const len = pct(s.value);
                  const gap = shown.length > 1 ? 0.6 : 0;
                  const arc = (
                    <circle
                      key={s.label}
                      cx="21"
                      cy="21"
                      r={r}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="6.5"
                      strokeDasharray={`${Math.max(0, len - gap)} ${100 - Math.max(0, len - gap)}`}
                      strokeDashoffset={offset}
                      className="transition-opacity hover:opacity-80"
                    >
                      <title>{`${s.label}: ${format(s.value)} (${len.toFixed(1)}%)`}</title>
                    </circle>
                  );
                  offset -= len;
                  return s.href ? (
                    <a key={s.label} href={s.href} aria-label={`${s.label}: filter transactions`}>
                      {arc}
                    </a>
                  ) : (
                    arc
                  );
                })
              : null}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-display text-xl text-heading tabular-nums">{center}</span>
            <span className="text-[11px]">{centerLabel}</span>
          </div>
        </div>
        <ul className="flex w-full flex-col gap-1.5 text-sm">
          {segments.map((s) => (
            <li key={s.label} className="flex items-center justify-between gap-3" title={s.detail}>
              <span className="flex min-w-0 items-center gap-2">
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
                {s.href ? (
                  <Link href={s.href} className="truncate hover:underline">
                    {s.label}
                  </Link>
                ) : (
                  <span className="truncate">{s.label}</span>
                )}
              </span>
              <span className="shrink-0 tabular-nums text-heading">
                <span className="mr-2 text-xs text-slate-text">{pct(s.value).toFixed(1)}%</span>
                {format(s.value)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <TableView caption={caption} head={['Service', 'Net collected', 'Share']} rows={rows} />
    </figure>
  );
}

/** Horizontal bars for plan breakdowns: label, bar, share and a value. */
export function HBars({
  rows,
  empty,
  color = REV.navy,
}: {
  rows: { label: string; share: number; value: string; extra?: string; href?: string; detail?: string }[];
  empty: string;
  color?: string;
}) {
  if (!rows.length) return <p className="rounded-lg bg-ivory px-3 py-8 text-center text-sm">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li
          key={r.label}
          className="grid grid-cols-[6.5rem_1fr_3.5rem_auto] items-center gap-3 text-sm"
          title={r.detail}
        >
          {r.href ? (
            <Link href={r.href} className="truncate font-medium hover:underline">
              {r.label}
            </Link>
          ) : (
            <span className="truncate font-medium">{r.label}</span>
          )}
          <span className="h-2.5 overflow-hidden rounded-full bg-cream" aria-hidden>
            <span
              className="block h-full rounded-full"
              style={{ width: `${Math.min(100, Math.max(0, r.share))}%`, background: color }}
            />
          </span>
          <span className="text-right text-xs tabular-nums text-slate-text">{r.share.toFixed(1)}%</span>
          <span className="min-w-14 text-right tabular-nums text-heading">
            {r.value}
            {r.extra ? <span className="block text-[11px] text-slate-text">{r.extra}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
