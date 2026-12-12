'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Bell, LayoutGrid } from 'lucide-react';
import { cn } from '@/lib/cn';

export type ProductState = 'available' | 'credits' | 'plan' | 'soon' | 'unavailable';

export interface ProductItem {
  label: string;
  description: string;
  href: string;
  state: ProductState;
  /** Shown when the item cannot be opened, e.g. why and what to do instead. */
  note?: string;
}
export interface ProductGroup {
  title: string;
  items: ProductItem[];
}

const STATE_LABEL: Record<ProductState, string | null> = {
  available: null,
  credits: 'Uses credits',
  plan: 'Requires plan',
  soon: 'Coming soon',
  unavailable: 'Unavailable',
};

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** "All Products" launcher: every product and tool, with an honest access state for each. */
export function ProductsLauncher({ groups }: { groups: ProductGroup[] }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="all-products"
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 items-center gap-2 rounded-lg border border-[#0D1B33]/25 bg-white px-3 text-sm font-semibold text-[#0D1B33] hover:bg-cream"
      >
        <LayoutGrid className="size-4" aria-hidden />
        <span className="hidden sm:inline">All Products</span>
        <span className="sr-only sm:hidden">All Products</span>
      </button>
      {open ? (
        <div
          id="all-products"
          className="fixed inset-x-2 top-16 z-50 max-h-[80vh] overflow-y-auto rounded-2xl border border-border bg-white p-5 shadow-card sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-[min(92vw,820px)]"
        >
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {groups.map((g) => (
              <section key={g.title} aria-label={g.title}>
                <h2 className="text-xs font-semibold tracking-wider text-[#a27c3a] uppercase">
                  {g.title}
                </h2>
                <ul className="mt-2 flex flex-col gap-1">
                  {g.items.map((i) => {
                    const badge = STATE_LABEL[i.state];
                    const inner = (
                      <>
                        <span className="flex items-center gap-2 text-sm font-semibold text-heading">
                          {i.label}
                          {badge ? (
                            <span
                              className={cn(
                                'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap',
                                i.state === 'credits'
                                  ? 'bg-soft-gold/60 text-primary'
                                  : 'bg-cream text-slate-600',
                              )}
                            >
                              {badge}
                            </span>
                          ) : null}
                        </span>
                        <span className="block text-xs text-slate-600">
                          {i.note ?? i.description}
                        </span>
                      </>
                    );
                    const usable = i.state === 'available' || i.state === 'credits';
                    return (
                      <li key={i.label}>
                        {usable ? (
                          <Link
                            href={i.href}
                            onClick={() => setOpen(false)}
                            className="block rounded-lg px-2 py-1.5 hover:bg-cream"
                          >
                            {inner}
                          </Link>
                        ) : i.state === 'plan' ? (
                          <Link
                            href={i.href}
                            onClick={() => setOpen(false)}
                            className="block rounded-lg px-2 py-1.5 opacity-80 hover:bg-cream"
                          >
                            {inner}
                          </Link>
                        ) : (
                          <div className="px-2 py-1.5 opacity-70" aria-disabled>
                            {inner}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  when: string;
  href: string;
}

/** Bell: recent activity in this workspace (there is no separate inbox yet). */
export function ActivityBell({ items }: { items: ActivityItem[] }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="recent-activity"
        aria-label="Recent activity"
        onClick={() => setOpen((o) => !o)}
        className="flex size-10 items-center justify-center rounded-lg text-primary hover:bg-primary-surface"
      >
        <Bell className="size-5" aria-hidden />
      </button>
      {open ? (
        <div
          id="recent-activity"
          className="fixed inset-x-2 top-16 z-50 rounded-2xl border border-border bg-white p-3 shadow-card sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-80"
        >
          <p className="px-2 pb-2 text-sm font-semibold text-heading">Recent activity</p>
          {items.length === 0 ? (
            <p className="px-2 pb-2 text-sm text-slate-600">
              Nothing yet. Activity on your documents appears here.
            </p>
          ) : (
            <ul className="flex flex-col">
              {items.map((i) => (
                <li key={i.id}>
                  <Link
                    href={i.href}
                    onClick={() => setOpen(false)}
                    className="block rounded-lg px-2 py-2 hover:bg-cream"
                  >
                    <span className="block truncate text-sm font-medium text-heading">
                      {i.title}
                    </span>
                    <span className="block text-xs text-slate-600">
                      {i.detail} · {i.when}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
