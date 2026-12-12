import Link from 'next/link';

/**
 * Small SVG charts for Billing & Credits. Every chart has a text summary for screen readers, a
 * legend, and hover titles. Colors: brand navy for used, soft blue tints for categories.
 */

export const CHART_COLORS = ['#1d4ed8', '#0d1b33', '#d8af68', '#60a5fa', '#94a3b8'];
const fmt = (n: number) => n.toLocaleString('en-US');

function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const p = (a: number) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

/** A ring of segments. Segments with 0 are skipped; an all-zero ring shows an empty track. */
export function Donut({
  segments,
  center,
  sub,
  label,
  size = 148,
}: {
  segments: { label: string; value: number; color: string; href?: string }[];
  center: string;
  sub?: string;
  label: string;
  size?: number;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = size / 2 - 12;
  const c = size / 2;
  let a = -Math.PI / 2;
  const gap = segments.filter((s) => s.value > 0).length > 1 ? 0.03 : 0;
  return (
    <figure className="flex flex-col items-center">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`${label}: ${segments.map((s) => `${s.label} ${fmt(s.value)}`).join(', ')}`}
      >
        <circle cx={c} cy={c} r={r} fill="none" stroke="#e8edf5" strokeWidth={16} />
        {total > 0
          ? segments
              .filter((s) => s.value > 0)
              .map((s) => {
                const sweep = (s.value / total) * Math.PI * 2;
                const full = sweep >= Math.PI * 2 - 0.0001;
                const el = full ? (
                  <circle
                    key={s.label}
                    cx={c}
                    cy={c}
                    r={r}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={16}
                  >
                    <title>{`${s.label}: ${fmt(s.value)}`}</title>
                  </circle>
                ) : (
                  <path
                    key={s.label}
                    d={arc(c, c, r, a + gap / 2, a + sweep - gap / 2)}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={16}
                    strokeLinecap="butt"
                  >
                    <title>{`${s.label}: ${fmt(s.value)}`}</title>
                  </path>
                );
                a += sweep;
                return el;
              })
          : null}
        <text
          x={c}
          y={c - 2}
          textAnchor="middle"
          className="fill-heading font-display"
          fontSize={22}
        >
          {center}
        </text>
        {sub ? (
          <text x={c} y={c + 16} textAnchor="middle" className="fill-slate-text" fontSize={11}>
            {sub}
          </text>
        ) : null}
      </svg>
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}

export function Legend({
  items,
}: {
  items: { label: string; value: string; color: string; href?: string }[];
}) {
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {items.map((i) => {
        const body = (
          <>
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: i.color }}
              aria-hidden
            />
            <span className="flex-1 text-slate-text">{i.label}</span>
            <span className="font-semibold text-heading tabular-nums">{i.value}</span>
          </>
        );
        return (
          <li key={i.label}>
            {i.href ? (
              <Link href={i.href} className="flex items-center gap-2 rounded hover:underline">
                {body}
              </Link>
            ) : (
              <span className="flex items-center gap-2">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Monthly bars, one axis, real values only. */
export function MonthBars({
  data,
  label,
}: {
  data: { month: string; credits: number }[];
  label: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.credits));
  const w = 36;
  const gap = 14;
  const h = 120;
  const width = data.length * (w + gap);
  const monthName = (m: string) =>
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return (
    <figure>
      <svg
        viewBox={`0 0 ${width} ${h + 24}`}
        className="h-40 w-full"
        role="img"
        aria-label={`${label}: ${data.map((d) => `${monthName(d.month)} ${fmt(d.credits)}`).join(', ')}`}
      >
        <line x1={0} x2={width} y1={h} y2={h} stroke="#e2e8f0" />
        {data.map((d, i) => {
          const bh = d.credits ? Math.max(3, (d.credits / max) * (h - 18)) : 0;
          const x = i * (w + gap) + gap / 2;
          return (
            <g key={d.month}>
              <rect x={x} y={h - bh} width={w} height={bh} rx={4} fill="#1d4ed8">
                <title>{`${monthName(d.month)}: ${fmt(d.credits)} credits`}</title>
              </rect>
              {d.credits ? (
                <text
                  x={x + w / 2}
                  y={h - bh - 4}
                  textAnchor="middle"
                  fontSize={10}
                  className="fill-slate-text"
                >
                  {fmt(d.credits)}
                </text>
              ) : null}
              <text
                x={x + w / 2}
                y={h + 16}
                textAnchor="middle"
                fontSize={11}
                className="fill-slate-text"
              >
                {monthName(d.month)}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}

export function Progress({ pct, label }: { pct: number; label: string }) {
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={v}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
    >
      <div
        className={v >= 90 ? 'h-full bg-amber-500' : 'h-full bg-blue-700'}
        style={{ width: `${v}%` }}
      />
    </div>
  );
}
