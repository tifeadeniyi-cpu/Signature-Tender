import { ChevronDown } from 'lucide-react';

/** Accessible accordion built on <details>: works without JavaScript and with the keyboard. */
export function Faq({
  items,
  columns = 1,
}: {
  items: { q: string; a: string }[];
  columns?: 1 | 2;
}) {
  return (
    <div
      className={columns === 2 ? 'grid gap-3 md:grid-cols-2 md:items-start' : 'flex flex-col gap-3'}
    >
      {items.map((f) => (
        <details
          key={f.q}
          className="group rounded-xl border border-border bg-white px-4 shadow-sm open:shadow-card"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-3.5 text-sm font-semibold text-heading focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
            {f.q}
            <ChevronDown
              className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden
            />
          </summary>
          <p className="pb-4 text-sm leading-relaxed">{f.a}</p>
        </details>
      ))}
    </div>
  );
}
