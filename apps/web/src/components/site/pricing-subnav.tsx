'use client';
import { useEffect, useState } from 'react';
import { Info, CreditCard, Layers, Building2, Table2, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

const TABS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Overview', icon: Info },
  { id: 'pay-per-use', label: 'Pay Per Use', icon: CreditCard },
  { id: 'credits', label: 'Document Credits', icon: Layers },
  { id: 'plans', label: 'Business Plans', icon: Building2 },
  { id: 'compare', label: 'Compare', icon: Table2 },
];

/** Section tabs: jump to a section and highlight the one in view. */
export function PricingSubnav() {
  const [active, setActive] = useState('overview');
  useEffect(() => {
    const els = TABS.map((t) => document.getElementById(t.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (vis) setActive(vis.target.id);
      },
      { rootMargin: '-140px 0px -55% 0px' },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return (
    <nav
      aria-label="Pricing sections"
      className="sticky top-[64px] z-30 border-b border-border bg-white/95 backdrop-blur"
    >
      <ul className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {TABS.map((t) => (
          <li key={t.id} className="shrink-0 sm:flex-1">
            <a
              href={`#${t.id}`}
              aria-current={active === t.id ? 'true' : undefined}
              onClick={() => setActive(t.id)}
              className={cn(
                'flex items-center justify-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium whitespace-nowrap',
                active === t.id
                  ? 'border-primary bg-primary text-white'
                  : 'border-border bg-white text-heading hover:bg-cream',
              )}
            >
              <t.icon className="size-4" aria-hidden /> {t.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
