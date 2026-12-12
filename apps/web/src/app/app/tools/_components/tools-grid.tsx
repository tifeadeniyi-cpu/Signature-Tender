'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowDownUp,
  Combine,
  EyeOff,
  FileInput,
  FileMinus2,
  FileOutput,
  FilePlus2,
  FileStack,
  FileText,
  FormInput,
  Hash,
  LockKeyhole,
  Minimize2,
  PenLine,
  RotateCw,
  ScanText,
  Scissors,
  Search,
  Signature,
  Sparkles,
  Stamp,
  Star,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { TABS } from './tabs';

export interface ToolCard {
  slug: string;
  name: string;
  description: string;
  category: string;
  keywords: string[];
  featured: boolean;
  available: boolean;
  href: string | null;
  icon: string;
  iconColor: string;
  beta: boolean;
  /** Credits per run when Document Credits are on; null when not priced. */
  credits: number | null;
  charged: boolean;
  oneTimeCents: number | null;
}

const ICONS: Record<string, LucideIcon> = {
  ArrowDownUp,
  Combine,
  EyeOff,
  FileInput,
  FileMinus2,
  FileOutput,
  FilePlus2,
  FileStack,
  FormInput,
  Hash,
  LockKeyhole,
  Minimize2,
  PenLine,
  RotateCw,
  ScanText,
  Scissors,
  Signature,
  Sparkles,
  Stamp,
};

const money = (c: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(c / 100);

/** Tool catalog: category tabs, per-person favorites and instant search. */
export function ToolsGrid({
  tools,
  initialTab,
  initialFavorites,
}: {
  tools: ToolCard[];
  initialTab: string;
  initialFavorites: string[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [tab, setTab] = useState(initialTab);
  const [q, setQ] = useState('');
  const [favorites, setFavorites] = useState<string[]>(initialFavorites);
  const [favError, setFavError] = useState<string | null>(null);

  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    let list = tools;
    if (query)
      list = list.filter((t) =>
        [t.name, t.description, ...t.keywords].some((s) => s.toLowerCase().includes(query)),
      );
    else if (tab === 'favorites') list = list.filter((t) => favorites.includes(t.slug));
    else if (tab !== 'all') list = list.filter((t) => t.category === tab);
    return [...list].sort(
      (a, b) =>
        Number(b.available) - Number(a.available) || Number(b.featured) - Number(a.featured),
    );
  }, [q, tools, tab, favorites]);

  function selectTab(key: string) {
    setTab(key);
    router.replace(key === 'all' ? pathname : `${pathname}?tab=${key}`, { scroll: false });
  }

  async function toggle(slug: string) {
    const on = !favorites.includes(slug);
    setFavorites((f) => (on ? [...f, slug] : f.filter((s) => s !== slug)));
    setFavError(null);
    const res = await fetch('/api/tools/favorites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug, favorite: on }),
    }).catch(() => null);
    if (res?.ok) setFavorites(((await res.json()) as { favorites: string[] }).favorites);
    else {
      setFavorites((f) => (on ? f.filter((s) => s !== slug) : [...f, slug]));
      setFavError('Could not update favorites. Try again.');
    }
  }

  const groups =
    tab === 'all' && !q.trim()
      ? [
          { key: 'create', label: 'Create & Convert' },
          { key: 'edit', label: 'Edit & Organize' },
          { key: 'secure', label: 'Secure & Optimize' },
          { key: 'ai', label: 'AI Tools' },
        ]
      : [{ key: '*', label: '' }];

  return (
    <section aria-label="Tools" className="flex flex-col gap-4">
      <div role="tablist" aria-label="Tool categories" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => selectTab(t.key)}
            className={cn(
              'rounded-lg px-4 py-2 text-sm font-semibold transition-colors',
              tab === t.key
                ? 'border-b-2 border-gold bg-primary text-white'
                : 'border border-border bg-white text-heading hover:border-gold',
            )}
          >
            {t.key === 'favorites' ? (
              <Star
                className={cn('mr-1 inline size-4', tab === t.key ? 'text-gold' : 'text-slate-400')}
                aria-hidden
              />
            ) : null}
            {t.label}
          </button>
        ))}
        <Link
          href="/app/tools/workflow"
          className="rounded-lg border border-gold bg-ivory px-4 py-2 text-sm font-semibold text-heading hover:bg-soft-gold"
        >
          Multi-tool workflow
        </Link>
        <Link
          href="/app/tools/activity"
          className="rounded-lg border border-border bg-white px-4 py-2 text-sm font-semibold text-heading hover:border-gold"
        >
          Recent Activity
        </Link>
      </div>

      <label className="relative block max-w-xl">
        <span className="sr-only">Search document tools</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
          aria-hidden
        />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search document tools..."
          className="h-11 w-full rounded-xl border border-border bg-white pr-3 pl-9 text-sm focus:border-primary focus:outline-none"
        />
      </label>
      {favError ? <p className="text-sm text-error">{favError}</p> : null}

      {shown.length === 0 ? (
        <p className="text-sm">
          {tab === 'favorites' && !q
            ? 'No favorites yet. Select the star on any tool to keep it here.'
            : `No tools match “${q}”.`}
        </p>
      ) : (
        groups.map((g) => {
          const list = g.key === '*' ? shown : shown.filter((t) => t.category === g.key);
          if (!list.length) return null;
          return (
            <div key={g.key} className="flex flex-col gap-3">
              {g.label ? <h2 className="font-display text-lg">{g.label}</h2> : null}
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {list.map((t) => (
                  <li key={t.slug} className="relative">
                    <ToolTile tool={t} />
                    <button
                      type="button"
                      onClick={() => toggle(t.slug)}
                      aria-pressed={favorites.includes(t.slug)}
                      aria-label={`${favorites.includes(t.slug) ? 'Remove' : 'Add'} ${t.name} ${favorites.includes(t.slug) ? 'from' : 'to'} favorites`}
                      className="absolute top-3 right-3 rounded-full p-1.5 hover:bg-cream"
                    >
                      <Star
                        className={cn(
                          'size-4',
                          favorites.includes(t.slug) ? 'fill-gold text-gold' : 'text-slate-400',
                        )}
                        aria-hidden
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}

function ToolTile({ tool: t }: { tool: ToolCard }) {
  const Icon = ICONS[t.icon] ?? FileText;
  const price =
    t.slug === 'send-for-signature'
      ? 'Your normal signing price applies'
      : !t.available
        ? 'Coming soon'
        : t.charged && t.credits
          ? `${t.credits} credits${t.oneTimeCents ? ` · or ${money(t.oneTimeCents)} once` : ''}`
          : t.oneTimeCents
            ? `${money(t.oneTimeCents)} once`
            : 'Free in this preview';
  const body = (
    <>
      <div className="flex items-start gap-3 pr-8">
        <div
          className="flex size-11 shrink-0 items-center justify-center rounded-xl"
          style={{ backgroundColor: t.available ? `${t.iconColor}1A` : '#F1F5F9' }}
          aria-hidden
        >
          <Icon className="size-5" style={{ color: t.available ? t.iconColor : '#94A3B8' }} />
        </div>
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-semibold text-heading">
            {t.name} {t.beta ? <Badge tone="neutral">Beta</Badge> : null}
          </h3>
          <p className="mt-1 text-sm">{t.description}</p>
        </div>
      </div>
      <p className="mt-auto pt-3 text-xs text-slate-500">{price}</p>
    </>
  );
  return t.available && t.href ? (
    <Link
      href={t.href}
      className="flex h-full flex-col rounded-2xl border border-border bg-white p-5 shadow-card transition hover:border-gold focus-visible:outline-2 focus-visible:outline-primary"
    >
      {body}
    </Link>
  ) : (
    <div
      aria-disabled
      className="flex h-full flex-col rounded-2xl border border-dashed border-border bg-white/60 p-5"
    >
      {body}
    </div>
  );
}
