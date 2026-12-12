'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  Combine,
  Scissors,
  LayoutGrid,
  RotateCw,
  Trash2,
  FileOutput,
  Minimize2,
  Signature,
  PenLine,
  FormInput,
  Stamp,
  Hash,
  FileType,
  Image as ImageIcon,
  Images,
  FileText,
  Lock,
  EyeOff,
  ScanText,
  Sparkles,
  Search,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';

export interface ToolCard {
  slug: string;
  name: string;
  description: string;
  category: string;
  keywords: string[];
  featured: boolean;
  available: boolean;
  href: string | null;
  plannedCredits: number | null;
}

const ICONS: Record<string, LucideIcon> = {
  merge: Combine,
  split: Scissors,
  organize: LayoutGrid,
  rotate: RotateCw,
  'delete-pages': Trash2,
  'extract-pages': FileOutput,
  compress: Minimize2,
  'send-for-signature': Signature,
  edit: PenLine,
  fill: FormInput,
  watermark: Stamp,
  'page-numbers': Hash,
  'word-to-pdf': FileType,
  'images-to-pdf': ImageIcon,
  'pdf-to-images': Images,
  'pdf-to-word': FileText,
  protect: Lock,
  redact: EyeOff,
  ocr: ScanText,
  'ai-summary': Sparkles,
  'ai-extract': Sparkles,
};

/** Tool catalog with instant search. Unbuilt tools are shown as coming soon and cannot open. */
export function ToolsGrid({ tools, category }: { tools: ToolCard[]; category: string }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    let list = tools;
    if (query)
      list = list.filter((t) =>
        [t.name, t.description, ...t.keywords].some((s) => s.toLowerCase().includes(query)),
      );
    else if (category !== 'all') list = list.filter((t) => t.category === category);
    // Usable tools first, then featured.
    return [...list].sort(
      (a, b) =>
        Number(b.available) - Number(a.available) || Number(b.featured) - Number(a.featured),
    );
  }, [q, tools, category]);

  return (
    <section aria-label="Tools" className="flex flex-col gap-4">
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
      {shown.length === 0 ? (
        <p className="text-sm">No tools match “{q}”.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((t) => {
            const Icon = ICONS[t.slug] ?? FileText;
            const body = (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div
                    className={cn(
                      'flex size-11 items-center justify-center rounded-xl',
                      t.available ? 'bg-primary text-gold' : 'bg-cream text-slate-400',
                    )}
                    aria-hidden
                  >
                    <Icon className="size-5" />
                  </div>
                  {t.available ? (
                    t.slug === 'send-for-signature' ? (
                      <Badge tone="neutral">Uses signing credits</Badge>
                    ) : (
                      <Badge tone="success">Free</Badge>
                    )
                  ) : (
                    <Badge tone="neutral">Coming soon</Badge>
                  )}
                </div>
                <div className="mt-3">
                  <h3 className="font-semibold text-heading">{t.name}</h3>
                  <p className="mt-1 text-sm">{t.description}</p>
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  {t.available
                    ? t.slug === 'send-for-signature'
                      ? 'Your normal signing price applies.'
                      : 'Free in this preview'
                    : t.plannedCredits
                      ? `Planned: ${t.plannedCredits} Document Credits`
                      : 'Price to be set'}
                </p>
                <span
                  className={cn(
                    'mt-4 inline-flex items-center text-sm font-semibold',
                    t.available ? 'text-primary' : 'text-slate-400',
                  )}
                >
                  {t.available ? 'Open Tool' : 'Not available yet'}
                </span>
              </>
            );
            return (
              <li key={t.slug}>
                {t.available && t.href ? (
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
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
