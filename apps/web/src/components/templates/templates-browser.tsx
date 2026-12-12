'use client';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Filter,
  FolderOpen,
  Heart,
  LayoutGrid,
  Library,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Users,
  X,
} from 'lucide-react';
import type { CatalogItem } from '@st/core';
import { Button, buttonClass } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';
import { PageThumb, usePdf } from '@/app/app/tools/_components/pdf-thumbs';
import { PdfPages } from '@/components/documents/pdf-pages';
import {
  customizeLibraryAction,
  templateDetailsAction,
  toggleTemplateFavoriteAction,
} from '@/app/app/templates/actions';

type Source = 'browse' | 'mine' | 'team' | 'library';
type Tab = 'all' | 'popular' | 'new' | 'organization' | 'favorites';

export interface BrowserData {
  query: {
    source: Source;
    tab: Tab;
    category: string;
    subcategory: string;
    q: string;
    origin: string[];
    signers: string[];
    availability: string[];
    updated: string;
    sort: string;
    page: number;
    pageSize: number;
  };
  items: CatalogItem[];
  total: number;
  tabCounts: Record<Tab, number>;
  allCount: number;
  categories: { name: string; count: number; subcategories: { name: string; count: number }[] }[];
  canManage: boolean;
  canCreateDocs: boolean;
}

const CARDS: { id: Source | 'create'; label: string; hint: string; icon: typeof BookOpen }[] = [
  { id: 'browse', label: 'Browse Templates', hint: 'Curated examples', icon: BookOpen },
  { id: 'mine', label: 'My Templates', hint: 'Created by you', icon: FolderOpen },
  { id: 'team', label: 'Team Templates', hint: 'Shared in your workspace', icon: Users },
  { id: 'create', label: 'Create Template', hint: 'Start a new one', icon: Plus },
  { id: 'library', label: 'Template Library', hint: 'Everything you can use', icon: Library },
];
const TABS: [Tab, string][] = [
  ['all', 'All'],
  ['popular', 'Popular'],
  ['new', 'New'],
  ['organization', 'My Organization'],
  ['favorites', 'Favorites'],
];
const SORT_LABEL: Record<string, string> = {
  most_used: 'Most Used',
  recent_added: 'Recently Added',
  recent_updated: 'Recently Updated',
  name_asc: 'Name A–Z',
  name_desc: 'Name Z–A',
  most_favorited: 'Favorites first',
};
const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const fileUrl = (i: Pick<CatalogItem, 'kind' | 'id'>) =>
  i.kind === 'library' ? `/api/templates/library/${i.id}/file` : `/api/templates/${i.id}/file`;

export function TemplatesBrowser({
  data,
  selectedKey,
}: {
  data: BrowserData;
  selectedKey: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, start] = useTransition();
  const f = data.query;
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [q, setQ] = useState(f.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [favs, setFavs] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string | null>(selectedKey);

  useEffect(() => {
    try {
      const v = localStorage.getItem('st_templates_view');
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (v === 'list' || v === 'grid') setView(v);
    } catch {
      /* storage unavailable */
    }
  }, []);
  // The filters most recently asked for, so quick successive changes build on each other even
  // before the previous navigation has finished.
  const latest = useRef(sp.toString());
  useEffect(() => {
    latest.current = sp.toString();
  }, [sp]);
  const go = (patch: Record<string, string | string[] | null>, keepPage = false) => {
    const p = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(patch)) {
      p.delete(k);
      if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
      else if (v) p.set(k, v);
    }
    if (!keepPage) p.delete('page');
    latest.current = p.toString();
    start(() => router.push(`${pathname}?${p.toString()}`, { scroll: false }));
  };
  // Debounced search; the server does the filtering.
  useEffect(() => {
    if (q === f.q) return;
    const t = setTimeout(() => go({ q: q.trim() || null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const items = data.items.map((i) => ({ ...i, favorited: favs[i.key] ?? i.favorited }));
  const sel = items.find((i) => i.key === selected) ?? null;
  const filterCount =
    f.origin.length + f.signers.length + f.availability.length + (f.updated ? 1 : 0);
  const pages = Math.max(1, Math.ceil(data.total / f.pageSize));

  async function fav(i: CatalogItem) {
    setFavs((x) => ({ ...x, [i.key]: !i.favorited }));
    const r = await toggleTemplateFavoriteAction(i.key);
    if (!r.ok) setFavs((x) => ({ ...x, [i.key]: i.favorited }));
    else router.refresh();
  }
  const select = (key: string) => {
    setSelected(key);
    const p = new URLSearchParams(latest.current);
    p.set('sel', key);
    latest.current = p.toString();
    window.history.replaceState(null, '', `${pathname}?${p.toString()}`);
  };

  return (
    <div className="flex flex-col gap-5" data-testid="templates-v2">
      {/* Action cards */}
      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        role="navigation"
        aria-label="Template views"
      >
        {CARDS.map((c) => {
          const active = c.id === f.source;
          const cls = cn(
            'flex items-center gap-3 rounded-2xl border bg-white p-3 text-left shadow-card transition-colors',
            active ? 'border-gold bg-soft-gold/40' : 'border-border hover:border-gold/60',
          );
          const body = (
            <>
              <span
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-xl',
                  active ? 'bg-primary text-gold' : 'bg-cream text-primary',
                )}
              >
                <c.icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-heading">{c.label}</span>
                <span className="block truncate text-xs text-slate-text">{c.hint}</span>
              </span>
            </>
          );
          return c.id === 'create' ? (
            data.canManage ? (
              <Link key={c.id} href="/app/templates/new" className={cls}>
                {body}
              </Link>
            ) : null
          ) : (
            <button
              key={c.id}
              type="button"
              aria-pressed={active}
              onClick={() =>
                go({
                  source: c.id === 'browse' ? null : c.id,
                  tab: null,
                  category: null,
                  subcategory: null,
                  availability: null,
                })
              }
              className={cls}
            >
              {body}
            </button>
          );
        })}
      </div>

      <div
        className={cn(
          'grid gap-5',
          sel
            ? 'xl:grid-cols-[15rem_minmax(0,1fr)_22rem] lg:grid-cols-[14rem_minmax(0,1fr)]'
            : 'lg:grid-cols-[15rem_minmax(0,1fr)]',
        )}
      >
        {/* Categories */}
        <aside
          aria-label="Categories"
          className="h-fit rounded-2xl border border-border bg-white p-3 shadow-card"
        >
          <h2 className="mb-2 px-2 text-sm font-semibold uppercase tracking-wide text-heading">
            Categories
          </h2>
          <ul className="flex flex-col gap-0.5 text-sm">
            <li>
              <CatButton
                active={!f.category}
                onClick={() => go({ category: null, subcategory: null })}
                label="All Templates"
                count={data.allCount}
              />
            </li>
            {data.categories.map((c) => (
              <li key={c.name}>
                <CatButton
                  active={f.category === c.name && !f.subcategory}
                  onClick={() => go({ category: c.name, subcategory: null })}
                  label={c.name}
                  count={c.count}
                  expanded={f.category === c.name}
                  hasChildren={c.subcategories.some((s) => s.count > 0)}
                />
                {f.category === c.name ? (
                  <ul className="ml-4 border-l border-border pl-2">
                    {c.subcategories
                      .filter((s) => s.count > 0)
                      .map((s) => (
                        <li key={s.name}>
                          <CatButton
                            active={f.subcategory === s.name}
                            onClick={() => go({ category: c.name, subcategory: s.name })}
                            label={s.name}
                            count={s.count}
                            small
                          />
                        </li>
                      ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </aside>

        {/* Library */}
        <section
          aria-label="Template library"
          className="flex min-w-0 flex-col gap-3"
          aria-busy={pending}
        >
          <div
            className="flex flex-wrap items-center gap-1 border-b border-border"
            role="tablist"
            aria-label="Template filters"
          >
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={f.tab === id}
                onClick={() => go({ tab: id === 'all' ? null : id })}
                className={cn(
                  'border-b-2 px-3 py-2 text-sm font-semibold',
                  f.tab === id ? 'border-gold text-heading' : 'border-transparent text-slate-text',
                )}
              >
                {label} <span className="font-normal text-slate-text">({data.tabCounts[id]})</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-text"
              />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search templates..."
                aria-label="Search templates"
                className="h-10 w-full rounded-lg border border-border bg-white pl-9 pr-8 text-sm"
              />
              {q ? (
                <button
                  type="button"
                  onClick={() => setQ('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 hover:bg-cream"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setFiltersOpen(true)}
              aria-label={`Filter${filterCount ? `, ${filterCount} active` : ''}`}
            >
              <Filter className="size-4" aria-hidden /> Filter
              {filterCount ? (
                <span className="rounded-full bg-gold px-1.5 text-xs text-primary">
                  {filterCount}
                </span>
              ) : null}
            </Button>
            <label className="flex items-center gap-1 text-sm text-slate-text">
              Sort:
              <select
                value={f.sort}
                onChange={(e) =>
                  go({ sort: e.target.value === 'most_used' ? null : e.target.value })
                }
                className="h-10 rounded-lg border border-border bg-white px-2 text-sm text-heading"
                aria-label="Sort templates"
              >
                {Object.entries(SORT_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <div
              className="flex rounded-lg border border-border bg-white"
              role="group"
              aria-label="View"
            >
              {(
                [
                  ['grid', LayoutGrid, 'Grid view'],
                  ['list', List, 'List view'],
                ] as const
              ).map(([id, Icon, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={view === id}
                  aria-label={label}
                  onClick={() => {
                    setView(id);
                    try {
                      localStorage.setItem('st_templates_view', id);
                    } catch {
                      /* ignore */
                    }
                  }}
                  className={cn(
                    'flex size-10 items-center justify-center',
                    view === id ? 'bg-soft-gold/60 text-primary' : 'text-slate-text',
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                </button>
              ))}
            </div>
          </div>

          {data.total === 0 ? (
            f.source === 'mine' && !f.q && !filterCount && f.tab === 'all' && !f.category ? (
              <div
                className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-white px-6 py-14 text-center"
                data-testid="mine-empty"
              >
                <h2 className="font-display text-xl text-heading">
                  You Haven&apos;t Created Any Templates Yet
                </h2>
                <p className="max-w-md text-sm text-slate-text">
                  Create a reusable document template to prepare and send documents faster.
                </p>
                {data.canManage ? (
                  <Link href="/app/templates/new" className={buttonClass('primary', 'md')}>
                    Create Your First Template
                  </Link>
                ) : null}
              </div>
            ) : f.source === 'team' && !f.q && !filterCount ? (
              <p className="rounded-2xl border border-dashed border-border bg-white p-8 text-center text-sm text-slate-text">
                No templates have been shared in this workspace yet. Templates a teammate shares
                appear here.
              </p>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border bg-white p-10 text-center">
                <p className="text-sm text-heading">No templates match your search.</p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setQ('');
                    go({
                      q: null,
                      origin: null,
                      signers: null,
                      availability: null,
                      updated: null,
                      category: null,
                      subcategory: null,
                      tab: null,
                    });
                  }}
                >
                  Clear Filters
                </Button>
              </div>
            )
          ) : view === 'grid' ? (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="template-grid">
              {items.map((i) => (
                <li key={i.key}>
                  <TemplateCard
                    item={i}
                    selected={i.key === selected}
                    onSelect={() => select(i.key)}
                    onFavorite={() => void fav(i)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <div
              className="overflow-x-auto rounded-2xl border border-border bg-white shadow-card"
              tabIndex={0}
              role="region"
              aria-label="Templates list"
            >
              <table className="w-full min-w-[760px] text-left text-sm" data-testid="template-list">
                <thead className="text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Template Name</th>
                    <th>Category</th>
                    <th>Source</th>
                    <th>Signer Roles</th>
                    <th>Last Updated</th>
                    <th>Uses</th>
                    <th className="px-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((i) => (
                    <tr
                      key={i.key}
                      className={cn('cursor-pointer', i.key === selected && 'bg-soft-gold/30')}
                      onClick={() => select(i.key)}
                    >
                      <td className="px-3 py-2 font-semibold text-heading">
                        <button
                          type="button"
                          onClick={() => select(i.key)}
                          className="text-left hover:underline"
                        >
                          {i.title}
                        </button>
                      </td>
                      <td>{i.category}</td>
                      <td>{sourceLabel(i)}</td>
                      <td>{i.roles.join(', ') || '—'}</td>
                      <td>{fmt.format(new Date(i.updatedAt))}</td>
                      <td>{i.uses}</td>
                      <td className="px-3">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void fav(i);
                          }}
                          aria-label={
                            i.favorited
                              ? `Remove ${i.title} from favorites`
                              : `Add ${i.title} to favorites`
                          }
                          className="rounded p-1 hover:bg-cream"
                        >
                          <Heart
                            className={cn(
                              'size-4',
                              i.favorited ? 'fill-gold text-gold' : 'text-slate-text',
                            )}
                            aria-hidden
                          />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 ? (
            <nav aria-label="Pages" className="flex items-center justify-center gap-2 text-sm">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={f.page <= 1}
                onClick={() => go({ page: String(f.page - 1) }, true)}
              >
                Previous
              </Button>
              <span>
                Page {f.page} of {pages}
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={f.page >= pages}
                onClick={() => go({ page: String(f.page + 1) }, true)}
              >
                Next
              </Button>
            </nav>
          ) : null}
        </section>

        {/* Preview */}
        {sel ? (
          <PreviewPanel
            key={sel.key}
            item={sel}
            onClose={() => setSelected(null)}
            onFavorite={() => void fav(sel)}
          />
        ) : null}
      </div>

      <FiltersDialog
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        query={f}
        onApply={(patch) => {
          setFiltersOpen(false);
          go(patch);
        }}
      />
    </div>
  );
}

function sourceLabel(i: CatalogItem) {
  return i.origin === 'library'
    ? 'Signature Tender Library'
    : i.origin === 'mine'
      ? 'Created by Me'
      : `Shared by ${i.ownerName ?? 'my team'}`;
}

function CatButton({
  active,
  onClick,
  label,
  count,
  small,
  expanded,
  hasChildren,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  small?: boolean;
  expanded?: boolean;
  hasChildren?: boolean;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      aria-expanded={hasChildren ? Boolean(expanded) : undefined}
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left',
        small ? 'text-xs' : 'text-sm',
        active ? 'bg-soft-gold/60 font-semibold text-heading' : 'text-slate-text hover:bg-cream',
      )}
    >
      <span className="flex min-w-0 items-center gap-1">
        {hasChildren ? (
          expanded ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          )
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      <span className="tabular-nums text-xs">{count}</span>
    </button>
  );
}

/** First page of the real template file, loaded only when the card scrolls into view. */
function Thumb({ item, width = 220 }: { item: CatalogItem; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (e) => {
        if (e.some((x) => x.isIntersecting)) {
          setShow(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="flex h-44 items-start justify-center overflow-hidden rounded-xl bg-cream/60 pt-3"
    >
      {show ? (
        <ThumbInner item={item} width={width} />
      ) : (
        <div className="h-40 w-32 animate-pulse rounded bg-white" />
      )}
    </div>
  );
}
function ThumbInner({ item, width }: { item: CatalogItem; width: number }) {
  const { pdf, error } = usePdf(fileUrl(item));
  if (error)
    return <p className="mt-10 px-4 text-center text-xs text-slate-text">Preview unavailable</p>;
  if (!pdf) return <div className="h-40 w-32 animate-pulse rounded bg-white" />;
  return (
    <div className="shadow">
      <PageThumb
        pdf={pdf}
        page={0}
        width={Math.min(width, 140)}
        label={`First page of ${item.title}`}
      />
    </div>
  );
}

function TemplateCard({
  item,
  selected,
  onSelect,
  onFavorite,
}: {
  item: CatalogItem;
  selected: boolean;
  onSelect: () => void;
  onFavorite: () => void;
}) {
  return (
    <article
      className={cn(
        'group relative flex h-full flex-col rounded-2xl border bg-white p-3 shadow-card',
        selected ? 'border-gold ring-2 ring-gold/40' : 'border-border hover:border-gold/60',
      )}
      aria-label={item.title}
    >
      <button
        type="button"
        onClick={onSelect}
        className="text-left"
        aria-pressed={selected}
        aria-label={`Preview ${item.title}`}
      >
        <Thumb item={item} />
      </button>
      <div className="mt-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-heading">{item.title}</h3>
          <p className="truncate text-xs text-slate-text">
            {item.category}
            {item.status !== 'published'
              ? ` · ${item.status === 'draft' ? 'Draft' : 'Archived'}`
              : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onFavorite}
          aria-pressed={item.favorited}
          aria-label={
            item.favorited
              ? `Remove ${item.title} from favorites`
              : `Add ${item.title} to favorites`
          }
          className="rounded p-1 hover:bg-cream"
        >
          <Heart
            className={cn('size-4', item.favorited ? 'fill-gold text-gold' : 'text-slate-text')}
            aria-hidden
          />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {item.isPopular ? (
          <span className="rounded-full bg-soft-gold px-2 py-0.5 text-[11px] font-semibold text-primary">
            Popular
          </span>
        ) : null}
        {item.isNew ? (
          <span className="rounded-full bg-cream px-2 py-0.5 text-[11px] font-semibold text-heading">
            New
          </span>
        ) : null}
        {item.origin !== 'library' ? (
          <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-slate-text">
            {item.origin === 'mine' ? 'Mine' : 'Team'}
          </span>
        ) : null}
      </div>
    </article>
  );
}

function PreviewPanel({
  item,
  onClose,
  onFavorite,
}: {
  item: CatalogItem;
  onClose: () => void;
  onFavorite: () => void;
}) {
  const [full, setFull] = useState(false);
  const [more, setMore] = useState(false);
  const [details, setDetails] = useState<Awaited<ReturnType<typeof templateDetailsAction>>>(null);
  useEffect(() => {
    if (item.kind !== 'library') return;
    let alive = true;
    void templateDetailsAction(item.key).then((d) => {
      if (alive) setDetails(d);
    });
    return () => {
      alive = false;
    };
  }, [item.key, item.kind]);
  const useHref =
    item.kind === 'library'
      ? `/app/templates/library/${item.id}/use`
      : `/app/templates/${item.id}/use`;
  const pageCount = details?.pageCount ?? item.pageCount;
  return (
    <aside
      aria-label="Template Preview"
      className="h-fit rounded-2xl border border-border bg-white p-4 shadow-card lg:col-span-2 xl:col-span-1"
      data-testid="template-preview"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-heading">
          Template Preview
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="rounded p-1 hover:bg-cream"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <button
        type="button"
        onClick={() => setFull(true)}
        className="block w-full"
        aria-label={`Open the full preview of ${item.title}`}
      >
        <Thumb item={item} width={260} />
      </button>
      <h3 className="mt-3 font-display text-xl text-heading">{item.title}</h3>
      <p className="mt-1 text-sm text-slate-text">{item.description || 'No description.'}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-slate-text">Category</dt>
        <dd className="text-heading">
          {item.category}
          {item.subcategory ? ` · ${item.subcategory}` : ''}
        </dd>
        <dt className="text-slate-text">Pages</dt>
        <dd className="text-heading">{pageCount || '—'}</dd>
        <dt className="text-slate-text">Updated</dt>
        <dd className="text-heading">{fmt.format(new Date(item.updatedAt))}</dd>
        <dt className="text-slate-text">Source</dt>
        <dd className="text-heading">{sourceLabel(item)}</dd>
        <dt className="text-slate-text">Signer roles</dt>
        <dd className="text-heading">
          {item.roles.join(', ') || 'None'}
          {item.signingOrder ? ' (in order)' : ''}
        </dd>
        <dt className="text-slate-text">Fields</dt>
        <dd className="text-heading">
          {item.fieldCount} signing field{item.fieldCount === 1 ? '' : 's'} · {item.variableCount}{' '}
          fill-in detail{item.variableCount === 1 ? '' : 's'}
        </dd>
        {item.versionNumber ? (
          <>
            <dt className="text-slate-text">Version</dt>
            <dd className="text-heading">{item.versionNumber}</dd>
          </>
        ) : null}
      </dl>
      {item.kind === 'library' ? (
        <p className="mt-3 rounded-lg bg-ivory p-2 text-[11px] text-slate-text">
          {item.jurisdiction ? `${item.jurisdiction} ` : ''}A general starting point, not legal
          advice.
        </p>
      ) : null}
      <div className="mt-4 flex flex-col gap-2">
        {item.canUse ? (
          <Link href={useHref} className={buttonClass('primary', 'md')}>
            Use This Template
          </Link>
        ) : (
          <p className="text-xs text-slate-text">
            {item.status !== 'published'
              ? 'Publish this template before using it.'
              : 'Your role does not allow creating documents.'}
          </p>
        )}
        {item.kind === 'library' ? (
          <form action={customizeLibraryAction.bind(null, item.id)}>
            <Button type="submit" variant="secondary" className="w-full">
              Customize Template
            </Button>
          </form>
        ) : item.canEdit ? (
          <Link href={`/app/templates/${item.id}`} className={buttonClass('secondary', 'md')}>
            Customize Template
          </Link>
        ) : null}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onFavorite}
            className="flex-1"
            aria-pressed={item.favorited}
          >
            <Heart className={cn('size-4', item.favorited && 'fill-gold text-gold')} aria-hidden />{' '}
            {item.favorited ? 'Favorited' : 'Add to Favorites'}
          </Button>
          <div className="relative">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setMore((m) => !m)}
              aria-expanded={more}
              aria-label="More actions"
            >
              <MoreHorizontal className="size-4" aria-hidden />
            </Button>
            {more ? (
              <ul
                className="absolute right-0 z-10 mt-1 w-48 rounded-xl border border-border bg-white p-1 text-sm shadow-lg"
                role="menu"
              >
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full rounded-lg px-3 py-2 text-left hover:bg-cream"
                    onClick={() => {
                      setMore(false);
                      setFull(true);
                    }}
                  >
                    Open full preview
                  </button>
                </li>
                <li role="none">
                  <a
                    role="menuitem"
                    href={fileUrl(item)}
                    target="_blank"
                    rel="noreferrer"
                    className="block rounded-lg px-3 py-2 hover:bg-cream"
                  >
                    Open PDF
                  </a>
                </li>
                {item.kind === 'workspace' ? (
                  <li role="none">
                    <Link
                      role="menuitem"
                      href={`/app/templates/${item.id}`}
                      className="block rounded-lg px-3 py-2 hover:bg-cream"
                    >
                      {item.canEdit ? 'Edit, share or archive' : 'View details'}
                    </Link>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
        </div>
      </div>
      <Modal open={full} onClose={() => setFull(false)} title={item.title} size="xl">
        <div className="max-h-[75vh] overflow-y-auto rounded-xl bg-cream/60 p-3">
          <PdfPages src={fileUrl(item)} maxWidth={760} />
        </div>
      </Modal>
    </aside>
  );
}

function FiltersDialog({
  open,
  onClose,
  query,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  query: BrowserData['query'];
  onApply: (patch: Record<string, string | string[] | null>) => void;
}) {
  const [origin, setOrigin] = useState<string[]>(query.origin);
  const [signers, setSigners] = useState<string[]>(query.signers);
  const [availability, setAvailability] = useState<string[]>(query.availability);
  const [updated, setUpdated] = useState(query.updated);
  const toggle = (list: string[], set: (v: string[]) => void, v: string) =>
    set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const group = (
    title: string,
    opts: [string, string][],
    list: string[],
    set: (v: string[]) => void,
  ) => (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-semibold text-heading">{title}</legend>
      {opts.map(([v, l]) => (
        <label key={v} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={list.includes(v)}
            onChange={() => toggle(list, set, v)}
            className="size-4"
          />{' '}
          {l}
        </label>
      ))}
    </fieldset>
  );
  const sigOpts = useMemo<[string, string][]>(
    () => [
      ['none', 'No Signature'],
      ['one', 'One Signer'],
      ['multiple', 'Multiple Signers'],
      ['sequential', 'Sequential Signing'],
      ['parallel', 'Parallel Signing'],
    ],
    [],
  );
  return (
    <Modal open={open} onClose={onClose} title="Filter templates" size="md">
      <div className="grid gap-5 sm:grid-cols-2">
        {group(
          'Template Source',
          [
            ['library', 'Signature Tender Library'],
            ['mine', 'Created by Me'],
            ['team', 'Shared by My Team'],
          ],
          origin,
          setOrigin,
        )}
        {group('Signature Requirements', sigOpts, signers, setSigners)}
        {group(
          'Availability',
          [
            ['available', 'Available'],
            ['draft', 'Draft'],
            ['archived', 'Archived'],
          ],
          availability,
          setAvailability,
        )}
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-semibold text-heading">Recently Updated</legend>
          {[
            ['', 'Any time'],
            ['7', 'Last 7 Days'],
            ['30', 'Last 30 Days'],
          ].map(([v, l]) => (
            <label key={v} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="updated"
                checked={updated === v}
                onChange={() => setUpdated(v!)}
                className="size-4"
              />{' '}
              {l}
            </label>
          ))}
        </fieldset>
      </div>
      <p className="mt-3 text-xs text-slate-text">
        All templates are PDF documents. Use the categories on the left to narrow by category.
      </p>
      <div className="mt-4 flex justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOrigin([]);
            setSigners([]);
            setAvailability([]);
            setUpdated('');
          }}
        >
          Clear
        </Button>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              onApply({ origin: null, signers: null, availability: null, updated: null })
            }
          >
            Reset
          </Button>
          <Button
            type="button"
            onClick={() => onApply({ origin, signers, availability, updated: updated || null })}
          >
            Apply
          </Button>
        </div>
      </div>
    </Modal>
  );
}
