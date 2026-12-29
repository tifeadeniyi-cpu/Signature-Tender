'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronDown,
  Filter,
  FolderOpen,
  LayoutGrid,
  List,
  Mail,
  MoreVertical,
  PenLine,
  Phone,
  Plus,
  Search,
  Send,
  Settings2,
  Sparkles,
  Star,
  Tag,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { ContactRow, contactProfile, RelatedDocument } from '@st/core';
import { Button, buttonClass } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Skeleton } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { initials, avatarTint } from '@/components/contacts/avatar';
import {
  ContactFormDialog,
  contactTypeLabel,
  type ContactFormValues,
} from '@/components/contacts/contact-form';
import {
  ContactModal,
  SendDocumentButton,
  type ContactModalTab,
} from '@/components/contacts/contact-modal';
import { ImportContacts } from '../contact-forms';
import {
  archiveContactsAction,
  archiveOrganizationAction,
  contactDocumentsAction,
  contactProfileAction,
  deleteContactAction,
  duplicateContactAction,
  favoriteContactAction,
  groupMembershipAction,
  linkOrganizationAction,
  organizationAction,
  pickContactsAction,
  removeGroupAction,
  renameTagAction,
  saveGroupAction,
  saveOrganizationAction,
  seedDemoContactsAction,
  tagsAction,
  unlinkOrganizationAction,
  type Result,
} from './actions';

export type ContactsTab = 'contacts' | 'organizations' | 'groups' | 'import' | 'export';
type Nav = {
  all: number;
  archived: number;
  favorites: number;
  organizations: number;
  groups: {
    id: string;
    name: string;
    description: string | null;
    color: string | null;
    visibility: string;
    mine: boolean;
    count: number;
  }[];
  tags: { tag: string; count: number }[];
  canManage: boolean;
} | null;
type Org = {
  id: string;
  name: string;
  industry: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  country: string | null;
  contacts: number;
};
type Query = {
  q: string;
  group: string;
  tag: string;
  org: string;
  type: string;
  view: string;
  sort: string;
  page: number;
  size: number;
};
type Profile = Awaited<ReturnType<typeof contactProfile>>;

const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const GROUP_TINTS: Record<string, string> = {
  client: 'bg-blue-50 text-blue-800',
  vendor: 'bg-violet-50 text-violet-800',
  partner: 'bg-teal-50 text-teal-800',
  contractor: 'bg-orange-50 text-orange-800',
  legal: 'bg-rose-50 text-rose-800',
};
const SORTS: [string, string][] = [
  ['name_asc', 'Name (A–Z)'],
  ['name_desc', 'Name (Z–A)'],
  ['recent', 'Recently Added'],
  ['updated', 'Recently Updated'],
  ['last_used', 'Last Used'],
  ['organization', 'Organization'],
  ['frequent', 'Most Frequently Used'],
];

export function ContactsClient(props: {
  tab: ContactsTab;
  query: Query;
  layout: 'list' | 'grid';
  list: { rows: ContactRow[]; total: number; pages: number; page: number } | null;
  nav: Nav;
  organizations: Org[];
  types: string[];
  selectedId: string | null;
  openId: string | null;
  canSeedDemo: boolean;
  workspaceName: string;
}) {
  const { tab, query, nav, list } = props;
  const router = useRouter();
  const rows = useMemo(() => list?.rows ?? [], [list]);
  const canManage = nav?.canManage ?? false;
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [rawChecked, setChecked] = useState<Set<string>>(new Set());
  const checked = useMemo(
    () => new Set([...rawChecked].filter((id) => rows.some((r) => r.id === id))),
    [rawChecked, rows],
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    props.selectedId ?? rows[0]?.id ?? null,
  );
  const [modal, setModal] = useState<{ id: string; tab: ContactModalTab } | null>(
    props.openId ? { id: props.openId, tab: 'details' } : null,
  );
  const [form, setForm] = useState<ContactFormValues | null>(null);
  const [groupDialog, setGroupDialog] = useState<{
    id?: string;
    name: string;
    description: string;
    color: string;
    visibility: string;
  } | null>(null);
  const [orgDialog, setOrgDialog] = useState<string | 'new' | null>(null);
  const [tagManager, setTagManager] = useState(false);
  const [q, setQ] = useState(query.q);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groups = useMemo(() => (nav?.groups ?? []).map((g) => ({ id: g.id, name: g.name })), [nav]);
  const orgOptions = useMemo(
    () => props.organizations.map((o) => ({ id: o.id, name: o.name })),
    [props.organizations],
  );

  const go = (patch: Record<string, string | null>, keepPage = false) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const sp = new URLSearchParams(window.location.search);
    if (!('q' in patch)) {
      if (q.trim()) sp.set('q', q.trim());
      else sp.delete('q');
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') sp.delete(k);
      else sp.set(k, v);
    }
    if (!keepPage) sp.delete('page');
    sp.delete('open');
    sp.delete('duplicate');
    router.push(`/app/contacts${sp.size ? `?${sp}` : ''}`);
  };
  useEffect(() => {
    if (q === query.q) return;
    searchTimer.current = setTimeout(() => go({ q: q.trim() || null }), 350);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // "Duplicate" from the details view arrives as ?duplicate=<id>.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('duplicate');
    if (!id) return;
    void duplicateContactAction(id).then((r) => {
      if (r.ok)
        setForm({
          name: r.data.name,
          jobTitle: r.data.jobTitle,
          phone: r.data.phone,
          contactType: r.data.contactType,
          tags: r.data.tags,
          organizationId: r.data.organizationId,
        });
    });
  }, []);

  const run = (fn: () => Promise<Result<unknown>>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setNotice({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : r.message });
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });

  const setLayout = (l: 'list' | 'grid') => {
    document.cookie = `st_contacts_v2_view=${l}; path=/; max-age=31536000; samesite=lax`;
    go({ layout: l }, true);
  };

  const filtersActive = Boolean(
    query.type || query.org || query.tag || ['mine', 'shared'].includes(query.view),
  );
  const tabs: { key: ContactsTab; label: string; icon: typeof Users; count?: number }[] = [
    { key: 'contacts', label: 'All Contacts', icon: Users, count: nav?.all },
    { key: 'organizations', label: 'Organizations', icon: Building2, count: nav?.organizations },
    { key: 'groups', label: 'Groups', icon: FolderOpen, count: nav?.groups.length },
    { key: 'import', label: 'Import Contacts', icon: Upload },
    { key: 'export', label: 'Export Contacts', icon: ArrowDownToLine },
  ];

  const isEmpty = tab === 'contacts' && (nav?.all ?? 0) === 0 && (nav?.archived ?? 0) === 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl text-heading">Contacts</h1>
          <p className="mt-1 text-slate-text">
            Manage your contacts, organizations, and contact groups for faster document sending.
          </p>
        </div>
        {canManage ? (
          <AddMenu
            onPerson={() => setForm({})}
            onOrganization={() => setOrgDialog('new')}
            onImport={() => go({ tab: 'import' })}
            onGroup={() =>
              setGroupDialog({ name: '', description: '', color: '#2563eb', visibility: 'shared' })
            }
          />
        ) : null}
      </div>

      <nav aria-label="Contacts sections" className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-current={tab === t.key ? 'page' : undefined}
            onClick={() =>
              go({
                tab: t.key === 'contacts' ? null : t.key,
                group: null,
                tag: null,
                org: null,
                view: null,
              })
            }
            className={cn(
              'flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold shadow-card',
              tab === t.key
                ? 'border-gold bg-soft-gold/60 text-heading'
                : 'border-border bg-white text-heading hover:bg-cream',
            )}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
            {t.count !== undefined ? ` (${t.count})` : ''}
          </button>
        ))}
      </nav>

      {notice ? (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={cn(
            'flex items-center justify-between rounded-lg px-3 py-2 text-sm',
            notice.ok ? 'bg-success-bg text-success' : 'bg-error-bg text-error',
          )}
        >
          {notice.text}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}

      {isEmpty ? (
        <EmptyDirectory
          canManage={canManage}
          canSeedDemo={props.canSeedDemo}
          onAdd={() => setForm({})}
          onImport={() => go({ tab: 'import' })}
          pending={pending}
          onSeed={() => run(() => seedDemoContactsAction())}
        />
      ) : tab === 'contacts' ? (
        <div
          className={cn(
            'grid gap-5',
            selectedId
              ? 'xl:grid-cols-[230px_minmax(0,1fr)_340px]'
              : 'xl:grid-cols-[230px_minmax(0,1fr)]',
            'lg:grid-cols-[230px_minmax(0,1fr)]',
          )}
        >
          {/* Groups and tags */}
          <aside
            aria-label="Contact groups and tags"
            className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-4 shadow-card"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg text-heading">Contact Groups</h2>
              {canManage ? (
                <button
                  type="button"
                  aria-label="Create contact group"
                  onClick={() =>
                    setGroupDialog({
                      name: '',
                      description: '',
                      color: '#2563eb',
                      visibility: 'shared',
                    })
                  }
                  className="rounded-full border border-border p-1 hover:bg-cream"
                >
                  <Plus className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
            <ul className="-mt-2 flex flex-col gap-0.5 text-sm">
              <NavItem
                active={!query.group && query.view === 'all' && !query.tag}
                icon={Users}
                label="All Contacts"
                count={nav?.all}
                onClick={() => go({ group: null, view: null, tag: null })}
              />
              <NavItem
                active={query.view === 'favorites'}
                icon={Star}
                label="Favorites"
                count={nav?.favorites}
                onClick={() => go({ group: null, view: 'favorites', tag: null })}
              />
              {nav?.groups.map((g) => (
                <NavItem
                  key={g.id}
                  active={query.group === g.id}
                  icon={Users}
                  label={g.name}
                  count={g.count}
                  dot={g.color}
                  onClick={() => go({ group: g.id, view: null, tag: null })}
                />
              ))}
              <NavItem
                active={query.view === 'archived'}
                icon={Archive}
                label="Archived"
                count={nav?.archived}
                onClick={() => go({ group: null, view: 'archived', tag: null })}
              />
            </ul>
            <div className="border-t border-border pt-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg text-heading">Tags</h2>
              </div>
              {nav?.tags.length ? (
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {nav.tags.map((t) => (
                    <li key={t.tag}>
                      <button
                        type="button"
                        aria-current={query.tag === t.tag ? 'true' : undefined}
                        onClick={() =>
                          go({ tag: query.tag === t.tag ? null : t.tag, group: null, view: null })
                        }
                        className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 hover:bg-cream"
                      >
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium capitalize',
                            query.tag === t.tag
                              ? 'bg-primary text-white'
                              : (GROUP_TINTS[t.tag] ?? 'bg-emerald-50 text-emerald-800'),
                          )}
                        >
                          <Tag className="size-3.5" aria-hidden />
                          {t.tag}
                        </span>
                        <span className="text-xs text-slate-500">{t.count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-slate-500">
                  Tag contacts to classify and filter them.
                </p>
              )}
              {canManage ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-3 w-full"
                  onClick={() => setTagManager(true)}
                >
                  <Settings2 className="size-4" aria-hidden /> Manage Tags
                </Button>
              ) : null}
            </div>
          </aside>

          {/* Directory */}
          <section
            aria-label="Contact directory"
            className="min-w-0 rounded-2xl border border-border bg-white p-4 shadow-card"
          >
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-[200px] flex-1">
                <span className="sr-only">Search contacts</span>
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
                  aria-hidden
                />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search contacts..."
                  className="h-10 w-full rounded-lg border border-border pl-9 pr-8 text-sm"
                />
                {q ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQ('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 hover:bg-cream"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                ) : null}
              </label>
              <FilterMenu
                query={query}
                types={props.types}
                organizations={orgOptions}
                tags={nav?.tags ?? []}
                active={filtersActive}
                onApply={(p) => go(p)}
              />
              <label className="sr-only" htmlFor="contacts-sort">
                Sort
              </label>
              <select
                id="contacts-sort"
                value={query.sort}
                onChange={(e) =>
                  go({ sort: e.target.value === 'name_asc' ? null : e.target.value })
                }
                className="h-10 rounded-lg border border-border bg-white px-2 text-sm font-semibold"
              >
                {SORTS.map(([v, l]) => (
                  <option key={v} value={v}>
                    Sort: {l}
                  </option>
                ))}
              </select>
              <div
                className="flex overflow-hidden rounded-lg border border-border"
                role="group"
                aria-label="Layout"
              >
                <button
                  type="button"
                  aria-label="List view"
                  aria-pressed={props.layout === 'list'}
                  onClick={() => setLayout('list')}
                  className={cn('p-2', props.layout === 'list' && 'bg-primary text-white')}
                >
                  <List className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Grid view"
                  aria-pressed={props.layout === 'grid'}
                  onClick={() => setLayout('grid')}
                  className={cn('p-2', props.layout === 'grid' && 'bg-primary text-white')}
                >
                  <LayoutGrid className="size-4" aria-hidden />
                </button>
              </div>
            </div>

            {checked.size ? (
              <BulkBar
                count={checked.size}
                ids={[...checked]}
                groups={groups}
                currentGroup={query.group}
                archivedView={query.view === 'archived'}
                canManage={canManage}
                pending={pending}
                run={run}
                onDone={() => setChecked(new Set())}
              />
            ) : null}

            {!list ? (
              <p role="alert" className="mt-6 text-center text-error">
                Contacts could not be loaded.{' '}
                <button type="button" className="underline" onClick={() => router.refresh()}>
                  Retry
                </button>
              </p>
            ) : rows.length === 0 ? (
              <p className="mt-10 pb-10 text-center text-sm">
                {query.q || filtersActive || query.group || query.tag ? (
                  <>
                    No contacts match your search or filters.{' '}
                    <button
                      type="button"
                      className="font-semibold text-primary underline"
                      onClick={() => {
                        setQ('');
                        go({ q: null, group: null, tag: null, org: null, type: null, view: null });
                      }}
                    >
                      Clear filters
                    </button>
                  </>
                ) : query.view === 'archived' ? (
                  'No archived contacts.'
                ) : query.view === 'favorites' ? (
                  'Select the star on a contact to keep it here.'
                ) : (
                  'No contacts here yet.'
                )}
              </p>
            ) : props.layout === 'grid' ? (
              <ul className="mt-4 grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {rows.map((r) => (
                  <li
                    key={r.id}
                    className={cn(
                      'flex flex-col gap-3 rounded-xl border p-4',
                      selectedId === r.id ? 'border-gold bg-soft-gold/20' : 'border-border',
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        checked={checked.has(r.id)}
                        onChange={() => setChecked(toggle(checked, r.id))}
                        className="mt-1 size-4 accent-[var(--color-primary)]"
                      />
                      <Avatar id={r.id} name={r.name} />
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => setSelectedId(r.id)}
                      >
                        <span className="block truncate font-semibold text-heading">{r.name}</span>
                        <span className="block truncate text-xs">
                          {r.organization?.name ?? '—'}
                        </span>
                        <span className="block truncate text-xs text-slate-500">{r.email}</span>
                      </button>
                      <RowMenu
                        row={r}
                        groups={groups}
                        canManage={canManage}
                        run={run}
                        onView={() => setModal({ id: r.id, tab: 'details' })}
                        onEdit={() => openEdit(r.id)}
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <TypeBadge type={r.contactType} />
                      <Link
                        href={`/app/documents/new?contact=${r.id}`}
                        className={buttonClass('secondary', 'sm')}
                      >
                        <Send className="size-3.5" aria-hidden /> Send
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <caption className="sr-only">Contacts</caption>
                  <thead className="bg-cream text-xs font-semibold text-heading">
                    <tr>
                      <th scope="col" className="w-10 rounded-l-lg p-2.5">
                        <input
                          type="checkbox"
                          aria-label="Select all contacts on this page"
                          checked={rows.length > 0 && checked.size === rows.length}
                          onChange={() =>
                            setChecked(
                              checked.size === rows.length
                                ? new Set()
                                : new Set(rows.map((r) => r.id)),
                            )
                          }
                          className="size-4 accent-[var(--color-primary)]"
                        />
                      </th>
                      <th scope="col" className="p-2.5">
                        Name{' '}
                        {query.sort === 'name_asc' ? '↑' : query.sort === 'name_desc' ? '↓' : ''}
                      </th>
                      <th scope="col" className="p-2.5">
                        Email
                      </th>
                      <th scope="col" className="p-2.5">
                        Organization
                      </th>
                      <th scope="col" className="p-2.5">
                        Groups
                      </th>
                      <th scope="col" className="p-2.5">
                        Last Used
                      </th>
                      <th scope="col" className="rounded-r-lg p-2.5">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr
                        key={r.id}
                        aria-selected={selectedId === r.id}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('button,a,input,[role=menu]'))
                            return;
                          setSelectedId(r.id);
                        }}
                        className={cn(
                          'cursor-pointer border-b border-border last:border-0',
                          selectedId === r.id ? 'bg-soft-gold/30' : 'hover:bg-cream/60',
                        )}
                      >
                        <td className="p-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name}`}
                            checked={checked.has(r.id)}
                            onChange={() => setChecked(toggle(checked, r.id))}
                            className="size-4 accent-[var(--color-primary)]"
                          />
                        </td>
                        <td className="p-2.5">
                          <button
                            type="button"
                            onClick={() => setSelectedId(r.id)}
                            className="flex items-center gap-2.5 text-left"
                          >
                            <Avatar id={r.id} name={r.name} small />
                            <span className="min-w-0">
                              <span className="block font-semibold text-heading">
                                {r.name}
                                {r.favorite ? (
                                  <Star
                                    className="ml-1 inline size-3.5 fill-gold text-gold"
                                    aria-label="Favorite"
                                  />
                                ) : null}
                              </span>
                              {r.jobTitle ? (
                                <span className="block text-xs text-slate-500">{r.jobTitle}</span>
                              ) : null}
                            </span>
                          </button>
                        </td>
                        <td className="max-w-[220px] truncate p-2.5">{r.email}</td>
                        <td className="p-2.5">
                          {r.organization?.id ? (
                            <button
                              type="button"
                              className="hover:underline"
                              onClick={() => setOrgDialog(r.organization!.id)}
                            >
                              {r.organization.name}
                            </button>
                          ) : (
                            (r.organization?.name ?? '—')
                          )}
                        </td>
                        <td className="p-2.5">
                          <div className="flex flex-wrap gap-1">
                            {r.groups.length ? (
                              r.groups.slice(0, 2).map((g) => (
                                <span
                                  key={g.id}
                                  className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800"
                                >
                                  {g.name}
                                </span>
                              ))
                            ) : (
                              <TypeBadge type={r.contactType} />
                            )}
                            {r.groups.length > 2 ? (
                              <span className="text-xs text-slate-500">+{r.groups.length - 2}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="whitespace-nowrap p-2.5">
                          {r.lastUsedAt ? (
                            dayFmt.format(new Date(r.lastUsedAt))
                          ) : (
                            <span className="text-slate-400">Not used yet</span>
                          )}
                        </td>
                        <td className="p-2.5 text-right">
                          <RowMenu
                            row={r}
                            groups={groups}
                            canManage={canManage}
                            run={run}
                            onView={() => setModal({ id: r.id, tab: 'details' })}
                            onEdit={() => openEdit(r.id)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {list && list.total > 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  Showing {(list.page - 1) * query.size + 1}–
                  {Math.min(list.page * query.size, list.total)} of {list.total} contacts
                </span>
                <Pagination
                  page={list.page}
                  pages={list.pages}
                  onPage={(n) => go({ page: n === 1 ? null : String(n) }, true)}
                />
              </div>
            ) : null}
          </section>

          {selectedId ? (
            <SidePanel
              key={selectedId}
              contactId={selectedId}
              onClose={() => setSelectedId(null)}
              onOpen={(t) => setModal({ id: selectedId, tab: t })}
              onEdit={() => openEdit(selectedId)}
              run={run}
            />
          ) : null}
        </div>
      ) : tab === 'organizations' ? (
        <OrganizationsView
          orgs={props.organizations}
          canManage={canManage}
          onOpen={(id) => setOrgDialog(id)}
          onAdd={() => setOrgDialog('new')}
        />
      ) : tab === 'groups' ? (
        <GroupsView
          groups={nav?.groups ?? []}
          canManage={canManage}
          onView={(id) => go({ tab: null, group: id })}
          onEdit={(g) =>
            setGroupDialog({
              id: g.id,
              name: g.name,
              description: g.description ?? '',
              color: g.color ?? '#2563eb',
              visibility: g.visibility,
            })
          }
          onRemove={(id, mode) => run(() => removeGroupAction(id, mode))}
          onAdd={() =>
            setGroupDialog({ name: '', description: '', color: '#2563eb', visibility: 'shared' })
          }
        />
      ) : tab === 'import' ? (
        <section className="flex max-w-3xl flex-col gap-4 rounded-2xl border border-border bg-white p-6 shadow-card">
          <h2 className="font-display text-2xl text-heading">Import Contacts</h2>
          <p className="text-sm">
            Upload a CSV with a header row. Name and Email are required; Phone, Company, Job title,
            Type, Tags and Notes are optional. Cells are read as plain text, and addresses that are
            already contacts are skipped, never overwritten. Imported contacts are shared with{' '}
            {props.workspaceName}.
          </p>
          {canManage ? (
            <ImportContacts />
          ) : (
            <p className="text-sm">Your role does not allow importing contacts.</p>
          )}
          {props.canSeedDemo && canManage ? (
            <div className="rounded-xl border border-dashed border-gold bg-soft-gold/20 p-4 text-sm">
              <p className="font-semibold text-heading">Staging only: sample contacts</p>
              <p className="mt-1">
                Adds ten fictional contacts with organizations and groups to this workspace. Their
                addresses use the reserved .example domain, so nothing can be emailed to them.
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="mt-2"
                loading={pending}
                onClick={() => run(() => seedDemoContactsAction())}
              >
                <Sparkles className="size-4" aria-hidden /> Add sample contacts
              </Button>
            </div>
          ) : null}
        </section>
      ) : (
        <ExportView groups={nav?.groups ?? []} query={query} total={nav?.all ?? 0} />
      )}

      <ContactFormDialog
        open={form !== null}
        onClose={() => setForm(null)}
        initial={form}
        organizations={orgOptions}
        groups={groups}
        types={props.types}
        onSaved={(c) => {
          setNotice({ ok: true, text: form?.id ? 'Contact saved.' : `${c.name} added.` });
          setSelectedId(c.id);
          router.refresh();
        }}
        onReview={(id) => {
          setForm(null);
          setModal({ id, tab: 'details' });
        }}
      />
      <ContactModal
        contactId={modal?.id ?? null}
        initialTab={modal?.tab}
        key={modal ? `${modal.tab}` : 'closed'}
        ids={rows.map((r) => r.id)}
        onNavigate={(id) => {
          setModal((m) => (m ? { ...m, id } : m));
          setSelectedId(id);
        }}
        onClose={() => setModal(null)}
        organizations={orgOptions}
        groups={groups}
        types={props.types}
        onOpenOrganization={(id) => {
          setModal(null);
          setOrgDialog(id);
        }}
        onChanged={() => router.refresh()}
      />
      {groupDialog ? (
        <GroupDialog
          initial={groupDialog}
          onClose={() => setGroupDialog(null)}
          onSave={(g) =>
            run(
              () => saveGroupAction(g.id ?? null, g),
              () => setGroupDialog(null),
            )
          }
          pending={pending}
        />
      ) : null}
      {orgDialog ? (
        <OrganizationDialog
          orgId={orgDialog}
          onClose={() => setOrgDialog(null)}
          onOpenContact={(id) => {
            setOrgDialog(null);
            setModal({ id, tab: 'details' });
          }}
          onAddContact={(orgId) => {
            setOrgDialog(null);
            setForm({ organizationId: orgId, source: 'organization_representative' });
          }}
          onSaved={() => router.refresh()}
        />
      ) : null}
      {tagManager ? (
        <TagManager
          tags={nav?.tags ?? []}
          onClose={() => setTagManager(false)}
          run={run}
          pending={pending}
        />
      ) : null}
    </div>
  );

  function openEdit(id: string) {
    void contactProfileAction(id).then((r) => {
      if (!r.ok) return setNotice({ ok: false, text: r.message });
      const c = r.data.contact;
      setForm({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        name: c.name,
        email: c.email,
        extraEmails: c.extraEmails,
        phone: c.phone,
        extraPhones: c.extraPhones,
        jobTitle: c.jobTitle,
        department: c.department,
        contactType: c.contactType,
        tags: c.tags,
        visibility: c.visibility,
        address: c.address,
        website: c.website,
        preferredLanguage: c.preferredLanguage,
        timezone: c.timezone,
        preferredMethod: c.preferredMethod,
      });
    });
  }
}

const toggle = (s: Set<string>, id: string) => {
  const n = new Set(s);
  if (n.has(id)) n.delete(id);
  else n.add(id);
  return n;
};

function Avatar({ id, name, small }: { id: string; name: string; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full font-semibold text-white',
        small ? 'size-8 text-xs' : 'size-11 text-sm',
      )}
      style={{ background: avatarTint(id) }}
    >
      {initials(name)}
    </span>
  );
}

function TypeBadge({ type }: { type: string }) {
  return (
    <span
      className={cn(
        'rounded-md px-2 py-0.5 text-xs font-semibold',
        GROUP_TINTS[type] ?? 'bg-slate-100 text-slate-700',
      )}
    >
      {contactTypeLabel(type)}
    </span>
  );
}

function NavItem({
  active,
  icon: Icon,
  label,
  count,
  onClick,
  dot,
}: {
  active: boolean;
  icon: typeof Users;
  label: string;
  count?: number;
  onClick: () => void;
  dot?: string | null;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left',
          active ? 'bg-soft-gold/60 font-semibold text-heading' : 'hover:bg-cream',
        )}
      >
        {dot ? (
          <span className="size-2.5 rounded-full" style={{ background: dot }} aria-hidden />
        ) : (
          <Icon className="size-4 text-primary" aria-hidden />
        )}
        <span className="flex-1 truncate">{label}</span>
        {count !== undefined ? <span className="text-xs text-slate-500">{count}</span> : null}
      </button>
    </li>
  );
}

function Pagination({
  page,
  pages,
  onPage,
}: {
  page: number;
  pages: number;
  onPage: (n: number) => void;
}) {
  const nums = [
    ...new Set([1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages)),
  ].sort((a, b) => a - b);
  return (
    <nav aria-label="Pagination" className="flex items-center gap-1">
      <button
        type="button"
        aria-label="Previous page"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="rounded-lg border border-border p-2 disabled:opacity-40"
      >
        <ArrowLeft className="size-4" aria-hidden />
      </button>
      {nums.map((n, i) => (
        <span key={n} className="flex items-center gap-1">
          {i > 0 && n - nums[i - 1]! > 1 ? <span aria-hidden>…</span> : null}
          <button
            type="button"
            aria-current={n === page ? 'page' : undefined}
            onClick={() => onPage(n)}
            className={cn(
              'min-w-9 rounded-lg border px-2 py-1.5 font-semibold',
              n === page ? 'border-primary bg-primary text-white' : 'border-border',
            )}
          >
            {n}
          </button>
        </span>
      ))}
      <button
        type="button"
        aria-label="Next page"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="rounded-lg border border-border p-2 disabled:opacity-40"
      >
        <ArrowRight className="size-4" aria-hidden />
      </button>
    </nav>
  );
}

function AddMenu({
  onPerson,
  onOrganization,
  onImport,
  onGroup,
}: {
  onPerson: () => void;
  onOrganization: () => void;
  onImport: () => void;
  onGroup: () => void;
}) {
  const [open, setOpen] = useState(false);
  const item =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-cream';
  return (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={buttonClass('gold', 'lg')}
      >
        <Plus className="size-5" aria-hidden /> Add Contact{' '}
        <ChevronDown className="size-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-border bg-white p-1 shadow-lg"
          onClick={() => setOpen(false)}
        >
          <button role="menuitem" type="button" className={item} onClick={onPerson}>
            <UserPlus className="size-4" aria-hidden />
            Add Person
          </button>
          <button role="menuitem" type="button" className={item} onClick={onOrganization}>
            <Building2 className="size-4" aria-hidden />
            Add Organization
          </button>
          <button role="menuitem" type="button" className={item} onClick={onImport}>
            <Upload className="size-4" aria-hidden />
            Import Contacts
          </button>
          <button role="menuitem" type="button" className={item} onClick={onGroup}>
            <Users className="size-4" aria-hidden />
            Create Contact Group
          </button>
        </div>
      ) : null}
    </div>
  );
}

function FilterMenu({
  query,
  types,
  organizations,
  tags,
  active,
  onApply,
}: {
  query: Query;
  types: string[];
  organizations: { id: string; name: string }[];
  tags: { tag: string }[];
  active: boolean;
  onApply: (p: Record<string, string | null>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    type: query.type,
    org: query.org,
    tag: query.tag,
    owner: ['mine', 'shared'].includes(query.view) ? query.view : '',
  });
  const sel = 'h-9 w-full rounded-lg border border-border px-2 text-sm';
  return (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(buttonClass('secondary', 'md'), active && 'border-gold')}
      >
        <Filter className="size-4" aria-hidden /> Filter
        {active ? (
          <span className="size-2 rounded-full bg-gold" aria-label="Filters active" />
        ) : null}
        <ChevronDown className="size-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Filter contacts"
          className="absolute right-0 z-30 mt-1 flex w-72 flex-col gap-3 rounded-xl border border-border bg-white p-4 shadow-lg"
        >
          <label className="text-sm font-medium">
            Contact Type
            <select
              className={sel}
              value={f.type}
              onChange={(e) => setF({ ...f, type: e.target.value })}
            >
              <option value="">Any</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {contactTypeLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Organization
            <select
              className={sel}
              value={f.org}
              onChange={(e) => setF({ ...f, org: e.target.value })}
            >
              <option value="">Any</option>
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Tag
            <select
              className={sel}
              value={f.tag}
              onChange={(e) => setF({ ...f, tag: e.target.value })}
            >
              <option value="">Any</option>
              {tags.map((t) => (
                <option key={t.tag} value={t.tag}>
                  {t.tag}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Contact Owner
            <select
              className={sel}
              value={f.owner}
              onChange={(e) => setF({ ...f, owner: e.target.value })}
            >
              <option value="">Anyone</option>
              <option value="mine">Added by me</option>
              <option value="shared">Shared contacts</option>
            </select>
          </label>
          <div className="flex justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setF({ type: '', org: '', tag: '', owner: '' });
                onApply({ type: null, org: null, tag: null, view: null });
                setOpen(false);
              }}
            >
              Reset
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onApply({
                  type: f.type || null,
                  org: f.org || null,
                  tag: f.tag || null,
                  view: f.owner || null,
                });
                setOpen(false);
              }}
            >
              Apply
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BulkBar({
  count,
  ids,
  groups,
  currentGroup,
  archivedView,
  canManage,
  pending,
  run,
  onDone,
}: {
  count: number;
  ids: string[];
  groups: { id: string; name: string }[];
  currentGroup: string;
  archivedView: boolean;
  canManage: boolean;
  pending: boolean;
  run: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
  onDone: () => void;
}) {
  const [tag, setTag] = useState('');
  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-cream px-3 py-2 text-sm"
    >
      <span className="font-semibold">{count} selected</span>
      {canManage ? (
        <>
          {groups.length ? (
            <select
              aria-label="Add selected to group"
              value=""
              disabled={pending}
              onChange={(e) =>
                e.target.value && run(() => groupMembershipAction(e.target.value, ids, true))
              }
              className="h-8 rounded-md border border-border bg-white px-2"
            >
              <option value="">Add to Group…</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          ) : null}
          {currentGroup ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() => run(() => groupMembershipAction(currentGroup, ids, false), onDone)}
            >
              Remove from Group
            </Button>
          ) : null}
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (tag.trim())
                run(
                  () => tagsAction(ids, [tag], true),
                  () => setTag(''),
                );
            }}
          >
            <input
              aria-label="Tag to add"
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder="Add tag"
              maxLength={30}
              className="h-8 w-28 rounded-md border border-border px-2"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={pending || !tag.trim()}>
              Add Tag
            </Button>
          </form>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => run(() => archiveContactsAction(ids, !archivedView), onDone)}
          >
            <Archive className="size-4" aria-hidden /> {archivedView ? 'Restore' : 'Archive'}
          </Button>
        </>
      ) : null}
      <a
        href={`/api/contacts/export?ids=${ids.join(',')}`}
        className={buttonClass('secondary', 'sm')}
      >
        <ArrowDownToLine className="size-4" aria-hidden /> Export
      </a>
      <button type="button" className="ml-auto text-xs underline" onClick={onDone}>
        Clear selection
      </button>
    </div>
  );
}

function RowMenu({
  row,
  groups,
  canManage,
  run,
  onView,
  onEdit,
}: {
  row: ContactRow;
  groups: { id: string; name: string }[];
  canManage: boolean;
  run: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
  onView: () => void;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const item =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-cream';
  return (
    <div className="relative inline-block text-left">
      <button
        type="button"
        aria-label={`Actions for ${row.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-lg p-1.5 hover:bg-cream"
      >
        <MoreVertical className="size-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-52 rounded-xl border border-border bg-white p-1 shadow-lg"
          onClick={() => setOpen(false)}
        >
          <button role="menuitem" type="button" className={item} onClick={onView}>
            View
          </button>
          {canManage ? (
            <button role="menuitem" type="button" className={item} onClick={onEdit}>
              Edit
            </button>
          ) : null}
          <Link role="menuitem" className={item} href={`/app/documents/new?contact=${row.id}`}>
            Send Document
          </Link>
          {canManage && groups.length
            ? groups.slice(0, 6).map((g) => (
                <button
                  key={g.id}
                  role="menuitem"
                  type="button"
                  className={item}
                  onClick={() => run(() => groupMembershipAction(g.id, [row.id], true))}
                >
                  Add to {g.name}
                </button>
              ))
            : null}
          <button
            role="menuitem"
            type="button"
            className={item}
            onClick={() => run(() => favoriteContactAction(row.id, !row.favorite))}
          >
            {row.favorite ? 'Remove Favorite' : 'Add to Favorites'}
          </button>
          {canManage ? (
            <Link role="menuitem" className={item} href={`/app/contacts?duplicate=${row.id}`}>
              Duplicate
            </Link>
          ) : null}
          {canManage ? (
            <button role="menuitem" type="button" className={item} onClick={onView}>
              Merge…
            </button>
          ) : null}
          {canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              onClick={() => run(() => archiveContactsAction([row.id], !row.archivedAt))}
            >
              {row.archivedAt ? 'Restore' : 'Archive'}
            </button>
          ) : null}
          {canManage ? (
            <button
              role="menuitem"
              type="button"
              className={cn(item, 'text-error')}
              onClick={() => {
                if (
                  window.confirm(
                    `Delete ${row.name}? Documents and signing records stay as they are.`,
                  )
                )
                  run(() => deleteContactAction(row.id));
              }}
            >
              Delete
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SidePanel({
  contactId,
  onClose,
  onOpen,
  onEdit,
  run,
}: {
  contactId: string;
  onClose: () => void;
  onOpen: (t: ContactModalTab) => void;
  onEdit: () => void;
  run: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
}) {
  const [p, setP] = useState<Profile | null>(null);
  const [docs, setDocs] = useState<RelatedDocument[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'details' | 'activity' | 'documents'>('details');
  useEffect(() => {
    let live = true;
    void contactProfileAction(contactId).then(
      (r) => live && (r.ok ? setP(r.data) : setErr(r.message)),
    );
    void contactDocumentsAction(contactId).then((r) => live && r.ok && setDocs(r.data));
    return () => {
      live = false;
    };
  }, [contactId]);
  return (
    <aside
      aria-label="Selected contact"
      className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-4 shadow-card xl:sticky xl:top-20 xl:self-start"
    >
      {err ? (
        <p role="alert" className="text-error">
          {err}
        </p>
      ) : !p ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-14" />
          <Skeleton className="h-10" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <Avatar id={p.contact.id} name={p.contact.name} />
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-xl text-heading">{p.contact.name}</h2>
              <p className="truncate text-sm">
                {p.organizations[0]?.name ?? p.contact.company ?? ''}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close contact panel"
              onClick={onClose}
              className="rounded p-1 hover:bg-cream"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <SendDocumentButton
              contactId={p.contact.id}
              emails={[p.contact.email, ...p.contact.extraEmails]}
              size="sm"
            />
            {p.canManage ? (
              <button
                type="button"
                aria-label="Edit contact"
                onClick={onEdit}
                className="rounded-lg border border-border p-2 hover:bg-cream"
              >
                <PenLine className="size-4" aria-hidden />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={p.favorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-pressed={p.favorite}
              onClick={() =>
                run(
                  () => favoriteContactAction(p.contact.id, !p.favorite),
                  () => setP({ ...p, favorite: !p.favorite }),
                )
              }
              className="rounded-lg border border-border p-2 hover:bg-cream"
            >
              <Star className={cn('size-4', p.favorite && 'fill-gold text-gold')} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Open full contact details"
              onClick={() => onOpen('details')}
              className="rounded-lg border border-border p-2 hover:bg-cream"
            >
              <MoreVertical className="size-4" aria-hidden />
            </button>
          </div>
          <div
            role="tablist"
            aria-label="Contact summary"
            className="grid grid-cols-3 rounded-lg bg-cream p-1 text-sm font-semibold"
          >
            {(['details', 'activity', 'documents'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                type="button"
                onClick={() => (t === 'activity' ? onOpen('activity') : setTab(t))}
                className={cn(
                  'rounded-md py-1.5 capitalize',
                  tab === t ? 'bg-soft-gold text-heading' : 'text-slate-600',
                )}
              >
                {t}
              </button>
            ))}
          </div>
          {tab === 'details' ? (
            <dl className="flex flex-col gap-2.5 text-sm">
              <Row icon={Mail}>
                <a className="text-primary hover:underline" href={`mailto:${p.contact.email}`}>
                  {p.contact.email}
                </a>
              </Row>
              {p.contact.phone ? <Row icon={Phone}>{p.contact.phone}</Row> : null}
              {p.organizations[0] ? <Row icon={Building2}>{p.organizations[0].name}</Row> : null}
              <Row icon={Users}>{contactTypeLabel(p.contact.contactType)}</Row>
              <Row icon={Tag}>
                <span className="flex flex-wrap gap-1">
                  {p.contact.tags.length ? (
                    p.contact.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold capitalize text-emerald-800"
                      >
                        {t}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-400">No tags</span>
                  )}
                </span>
              </Row>
              {p.contact.notes ? (
                <div className="rounded-lg border border-border p-2.5">
                  <dt className="text-xs font-semibold text-heading">Notes</dt>
                  <dd className="mt-1 whitespace-pre-wrap">{p.contact.notes}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <div>
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg text-heading">Recent Documents</h3>
              <button
                type="button"
                className="text-sm font-semibold text-gold-dark underline"
                onClick={() => onOpen('documents')}
              >
                View All
              </button>
            </div>
            {!docs ? (
              <Skeleton className="mt-2 h-16" />
            ) : docs.length === 0 ? (
              <p className="mt-2 text-sm">No documents are linked to this contact yet.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2">
                {docs.slice(0, tab === 'documents' ? 10 : 3).map((d) => (
                  <li key={d.documentId}>
                    <Link
                      href={`/app/documents?doc=${d.documentId}`}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm hover:bg-cream"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-heading">{d.title}</span>
                        <span className="text-xs text-slate-500">
                          {d.status.replace(/_/g, ' ')} · {dayFmt.format(new Date(d.date))}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

function Row({ icon: Icon, children }: { icon: typeof Mail; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <Icon className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

function EmptyDirectory({
  canManage,
  canSeedDemo,
  onAdd,
  onImport,
  onSeed,
  pending,
}: {
  canManage: boolean;
  canSeedDemo: boolean;
  onAdd: () => void;
  onImport: () => void;
  onSeed: () => void;
  pending: boolean;
}) {
  return (
    <section className="flex flex-col items-center gap-4 rounded-2xl border border-border bg-white px-6 py-14 text-center shadow-card">
      <span className="grid size-20 place-items-center rounded-full bg-soft-gold/60" aria-hidden>
        <Users className="size-9 text-primary" />
      </span>
      <h2 className="font-display text-3xl text-heading">Your Contact Directory Is Empty</h2>
      <p className="max-w-md text-slate-text">
        Add your first contact or create contacts as you send documents for signature.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {canManage ? (
          <Button type="button" variant="gold" onClick={onAdd}>
            <Plus className="size-4" aria-hidden /> Add Contact
          </Button>
        ) : null}
        {canManage ? (
          <Button type="button" variant="secondary" onClick={onImport}>
            <Upload className="size-4" aria-hidden /> Import Contacts
          </Button>
        ) : null}
        <Link href="/app/documents/new" className={buttonClass('secondary')}>
          <Send className="size-4" aria-hidden /> Send a Document
        </Link>
      </div>
      {canSeedDemo && canManage ? (
        <button
          type="button"
          disabled={pending}
          onClick={onSeed}
          className="text-sm font-semibold text-primary underline"
        >
          Staging only: add ten fictional sample contacts
        </button>
      ) : null}
    </section>
  );
}

function OrganizationsView({
  orgs,
  canManage,
  onOpen,
  onAdd,
}: {
  orgs: Org[];
  canManage: boolean;
  onOpen: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl text-heading">Organizations</h2>
        {canManage ? (
          <Button type="button" variant="gold" onClick={onAdd}>
            <Plus className="size-4" aria-hidden /> Add Organization
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-sm">
        Companies your contacts work for. These are separate from your own Signature Tender
        workspace.
      </p>
      {orgs.length === 0 ? (
        <p className="py-10 text-center text-sm">No organizations yet.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead className="bg-cream text-xs font-semibold text-heading">
              <tr>
                <th scope="col" className="p-2.5">
                  Organization
                </th>
                <th scope="col" className="p-2.5">
                  Industry
                </th>
                <th scope="col" className="p-2.5">
                  Contacts
                </th>
                <th scope="col" className="p-2.5">
                  Website
                </th>
                <th scope="col" className="p-2.5">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {orgs.map((o) => (
                <tr key={o.id} className="border-b border-border last:border-0">
                  <td className="p-2.5">
                    <button
                      type="button"
                      onClick={() => onOpen(o.id)}
                      className="flex items-center gap-2 font-semibold text-heading hover:underline"
                    >
                      <Building2 className="size-4 text-slate-500" aria-hidden />
                      {o.name}
                    </button>
                  </td>
                  <td className="p-2.5">{o.industry ?? '—'}</td>
                  <td className="p-2.5">{o.contacts}</td>
                  <td className="p-2.5">{o.website ?? '—'}</td>
                  <td className="p-2.5 text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => onOpen(o.id)}
                    >
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function GroupsView({
  groups,
  canManage,
  onView,
  onEdit,
  onRemove,
  onAdd,
}: {
  groups: NonNullable<Nav>['groups'];
  canManage: boolean;
  onView: (id: string) => void;
  onEdit: (g: NonNullable<Nav>['groups'][number]) => void;
  onRemove: (id: string, mode: 'archive' | 'delete') => void;
  onAdd: () => void;
}) {
  return (
    <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl text-heading">Groups</h2>
        {canManage ? (
          <Button type="button" variant="gold" onClick={onAdd}>
            <Plus className="size-4" aria-hidden /> Create Group
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-sm">
        Reusable sets of contacts. A contact can be in several groups; removing someone from a group
        never deletes them.
      </p>
      {groups.length === 0 ? (
        <p className="py-10 text-center text-sm">No groups yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <li key={g.id} className="flex flex-col gap-2 rounded-xl border border-border p-4">
              <div className="flex items-center gap-2">
                <span
                  className="size-3 rounded-full"
                  style={{ background: g.color ?? '#94a3b8' }}
                  aria-hidden
                />
                <h3 className="flex-1 font-semibold text-heading">{g.name}</h3>
                <span className="text-xs text-slate-500">{g.count} contacts</span>
              </div>
              {g.description ? <p className="text-sm">{g.description}</p> : null}
              <p className="text-xs text-slate-500">
                {g.visibility === 'private' ? 'Private to you' : 'Shared with the workspace'}
              </p>
              <div className="mt-auto flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => onView(g.id)}>
                  View Contacts
                </Button>
                {canManage ? (
                  <>
                    <Button type="button" size="sm" variant="ghost" onClick={() => onEdit(g)}>
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => onRemove(g.id, 'archive')}
                    >
                      Archive
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-error"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete the group ${g.name}? Its contacts are not deleted.`,
                          )
                        )
                          onRemove(g.id, 'delete');
                      }}
                    >
                      Delete
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExportView({
  groups,
  query,
  total,
}: {
  groups: NonNullable<Nav>['groups'];
  query: Query;
  total: number;
}) {
  const [group, setGroup] = useState(groups[0]?.id ?? '');
  const filterHref = () => {
    const sp = new URLSearchParams();
    for (const k of ['q', 'tag', 'org', 'type'] as const) if (query[k]) sp.set(k, query[k]);
    return `/api/contacts/export${sp.size ? `?${sp}` : ''}`;
  };
  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-2xl border border-border bg-white p-6 shadow-card">
      <h2 className="font-display text-2xl text-heading">Export Contacts</h2>
      <p className="text-sm">
        Exports are CSV files. They include only contacts you can see, never internal notes from the
        Notes tab, and cells are escaped so spreadsheets cannot run them as formulas.
      </p>
      <ul className="flex flex-col gap-3">
        <li className="flex items-center justify-between gap-3 rounded-xl border border-border p-4">
          <span>
            <span className="block font-semibold text-heading">All Accessible Contacts</span>
            <span className="text-sm">{total} active contacts</span>
          </span>
          <a href="/api/contacts/export" className={buttonClass('gold', 'sm')}>
            <ArrowDownToLine className="size-4" aria-hidden /> Export CSV
          </a>
        </li>
        <li className="flex items-center justify-between gap-3 rounded-xl border border-border p-4">
          <span>
            <span className="block font-semibold text-heading">Current Filtered View</span>
            <span className="text-sm">Search and filters from the All Contacts tab</span>
          </span>
          <a href={filterHref()} className={buttonClass('secondary', 'sm')}>
            <ArrowDownToLine className="size-4" aria-hidden /> Export CSV
          </a>
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
          <span>
            <span className="block font-semibold text-heading">Specific Group</span>
            <span className="text-sm">Everyone in one group</span>
          </span>
          {groups.length ? (
            <span className="flex gap-2">
              <select
                aria-label="Group to export"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                className="h-8 rounded-md border border-border px-2 text-sm"
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <a
                href={`/api/contacts/export?group=${group}`}
                className={buttonClass('secondary', 'sm')}
              >
                Export
              </a>
            </span>
          ) : (
            <span className="text-sm text-slate-500">No groups yet</span>
          )}
        </li>
        <li className="rounded-xl border border-dashed border-border p-4 text-sm">
          To export <strong>selected contacts</strong>, tick them in the All Contacts list and
          choose Export in the bar that appears.
        </li>
      </ul>
    </section>
  );
}

function GroupDialog({
  initial,
  onClose,
  onSave,
  pending,
}: {
  initial: { id?: string; name: string; description: string; color: string; visibility: string };
  onClose: () => void;
  onSave: (g: {
    id?: string;
    name: string;
    description: string;
    color: string;
    visibility: string;
  }) => void;
  pending: boolean;
}) {
  const [g, setG] = useState(initial);
  const inp = 'h-10 w-full rounded-lg border border-border px-3 text-sm';
  return (
    <Modal
      open
      onClose={onClose}
      title={initial.id ? 'Edit Group' : 'Create Contact Group'}
      titleId="group-title"
      size="sm"
    >
      <form
        className="flex flex-col gap-3 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(g);
        }}
      >
        <label className="text-sm font-medium text-heading">
          Group Name
          <input
            required
            autoFocus
            maxLength={60}
            className={inp}
            value={g.name}
            onChange={(e) => setG({ ...g, name: e.target.value })}
          />
        </label>
        <label className="text-sm font-medium text-heading">
          Description
          <input
            maxLength={300}
            className={inp}
            value={g.description}
            onChange={(e) => setG({ ...g, description: e.target.value })}
          />
        </label>
        <div className="flex gap-3">
          <label className="text-sm font-medium text-heading">
            Color
            <input
              type="color"
              className="mt-1 block h-10 w-16 rounded border border-border"
              value={g.color}
              onChange={(e) => setG({ ...g, color: e.target.value })}
            />
          </label>
          <label className="flex-1 text-sm font-medium text-heading">
            Visibility
            <select
              className={inp}
              value={g.visibility}
              onChange={(e) => setG({ ...g, visibility: e.target.value })}
            >
              <option value="shared">Shared with the workspace</option>
              <option value="private">Only me</option>
            </select>
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="gold" loading={pending}>
            {initial.id ? 'Save Group' : 'Create Group'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function TagManager({
  tags,
  onClose,
  run,
  pending,
}: {
  tags: { tag: string; count: number }[];
  onClose: () => void;
  run: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
  pending: boolean;
}) {
  const [edit, setEdit] = useState<{ from: string; to: string } | null>(null);
  return (
    <Modal open onClose={onClose} title="Manage Tags" titleId="tags-title" size="sm">
      <div className="flex flex-col gap-3 p-5 text-sm">
        <p>
          Rename a tag onto an existing one to merge them. New tags are created by adding them to
          contacts.
        </p>
        {tags.length === 0 ? (
          <p className="text-slate-500">No tags yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {tags.map((t) => (
              <li key={t.tag} className="flex items-center gap-2 py-2">
                {edit?.from === t.tag ? (
                  <form
                    className="flex flex-1 gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(
                        () => renameTagAction(t.tag, edit.to),
                        () => setEdit(null),
                      );
                    }}
                  >
                    <input
                      aria-label={`New name for ${t.tag}`}
                      autoFocus
                      maxLength={30}
                      value={edit.to}
                      onChange={(e) => setEdit({ ...edit, to: e.target.value })}
                      className="h-8 flex-1 rounded-md border border-border px-2"
                    />
                    <Button type="submit" size="sm" disabled={pending || !edit.to.trim()}>
                      Save
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <>
                    <span className="flex-1 font-medium capitalize text-heading">{t.tag}</span>
                    <span className="text-xs text-slate-500">{t.count}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setEdit({ from: t.tag, to: t.tag })}
                    >
                      Rename
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-error"
                      onClick={() => {
                        if (window.confirm(`Remove the tag "${t.tag}" from every contact?`))
                          run(() => renameTagAction(t.tag, null));
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function OrganizationDialog({
  orgId,
  onClose,
  onOpenContact,
  onAddContact,
  onSaved,
}: {
  orgId: string;
  onClose: () => void;
  onOpenContact: (id: string) => void;
  onAddContact: (orgId: string) => void;
  onSaved: () => void;
}) {
  const isNew = orgId === 'new';
  type Data = {
    organization: Record<string, string | null> & { id: string; name: string };
    contacts: {
      id: string;
      name: string;
      email: string;
      job_title: string | null;
      role: string | null;
      is_primary: boolean;
    }[];
    canManage: boolean;
  };
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(isNew);
  const [error, setError] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<{ id: string; name: string; email: string }[]>([]);
  const [pending, start] = useTransition();
  const load = (id: string) =>
    void organizationAction(id).then((r) => {
      if (!r.ok) return setError(r.message);
      const d = r.data as unknown as Data;
      setData(d);
      setForm(
        Object.fromEntries(
          ['name', 'industry', 'website', 'email', 'phone', 'address', 'country', 'notes'].map(
            (k) => [k, (d.organization[k] as string) ?? ''],
          ),
        ),
      );
    });
  useEffect(() => {
    if (!isNew) load(orgId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);
  useEffect(() => {
    if (term.trim().length < 2) return;
    const t = setTimeout(
      () => void pickContactsAction(term.trim()).then((r) => setHits(r.ok ? r.data : [])),
      250,
    );
    return () => clearTimeout(t);
  }, [term]);
  const act = (fn: () => Promise<Result<unknown>>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.message);
      setError(null);
      after?.();
      onSaved();
    });
  const inp = 'h-10 w-full rounded-lg border border-border px-3 text-sm';
  const fields: [string, string][] = [
    ['name', 'Organization Name'],
    ['industry', 'Industry'],
    ['website', 'Website'],
    ['email', 'Primary Email'],
    ['phone', 'Phone'],
    ['country', 'Country'],
    ['address', 'Address'],
    ['notes', 'Notes'],
  ];
  return (
    <Modal
      open
      onClose={onClose}
      title={isNew ? 'Add Organization' : (data?.organization.name ?? 'Organization')}
      titleId="org-title"
      size="md"
    >
      <div className="flex flex-col gap-4 p-5">
        {editing ? (
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              act(
                () => saveOrganizationAction(isNew ? null : orgId, form),
                () => {
                  if (isNew) onClose();
                  else {
                    setEditing(false);
                    load(orgId);
                  }
                },
              );
            }}
          >
            {fields.map(([k, l]) => (
              <label
                key={k}
                className={cn(
                  'text-sm font-medium text-heading',
                  (k === 'address' || k === 'notes') && 'sm:col-span-2',
                )}
              >
                {l}
                <input
                  required={k === 'name'}
                  className={inp}
                  value={form[k] ?? ''}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                />
              </label>
            ))}
            <div className="flex justify-end gap-2 sm:col-span-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => (isNew ? onClose() : setEditing(false))}
              >
                Cancel
              </Button>
              <Button type="submit" variant="gold" loading={pending}>
                {isNew ? 'Add Organization' : 'Save'}
              </Button>
            </div>
          </form>
        ) : !data ? (
          <Skeleton className="h-40" />
        ) : (
          <>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              {fields
                .filter(([k]) => k !== 'name')
                .map(([k, l]) => (
                  <div key={k}>
                    <dt className="text-slate-500">{l}</dt>
                    <dd className="font-medium text-heading">{data.organization[k] || '—'}</dd>
                  </div>
                ))}
            </dl>
            {data.canManage ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setEditing(true)}
                >
                  Edit Organization
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => onAddContact(orgId)}
                >
                  <UserPlus className="size-4" aria-hidden /> Add Contact
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => act(() => archiveOrganizationAction(orgId), onClose)}
                >
                  Archive
                </Button>
              </div>
            ) : null}
            <div>
              <h3 className="font-display text-lg text-heading">
                Associated Contacts ({data.contacts.length})
              </h3>
              {data.contacts.length === 0 ? (
                <p className="mt-1 text-sm">No contacts linked yet.</p>
              ) : (
                <ul className="mt-2 flex flex-col divide-y divide-border text-sm">
                  {data.contacts.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 py-2">
                      <button
                        type="button"
                        className="font-semibold text-primary hover:underline"
                        onClick={() => onOpenContact(c.id)}
                      >
                        {c.name}
                      </button>
                      <span className="text-slate-500">{c.role ?? c.job_title ?? ''}</span>
                      {c.is_primary ? (
                        <span className="rounded-full bg-soft-gold px-2 py-0.5 text-xs font-semibold">
                          Primary
                        </span>
                      ) : null}
                      <span className="flex-1" />
                      {data.canManage ? (
                        <button
                          type="button"
                          aria-label={`Remove ${c.name} from this organization`}
                          onClick={() =>
                            act(
                              () => unlinkOrganizationAction(c.id, orgId),
                              () => load(orgId),
                            )
                          }
                          className="rounded p-1 hover:bg-cream"
                        >
                          <X className="size-4" aria-hidden />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {data.canManage ? (
                <div className="mt-3">
                  <label className="text-sm font-medium text-heading">
                    Link Existing Contact
                    <input
                      value={term}
                      onChange={(e) => setTerm(e.target.value)}
                      placeholder="Search contacts..."
                      className={inp}
                    />
                  </label>
                  {term.trim().length >= 2 ? (
                    <ul className="mt-1 flex flex-col gap-1">
                      {hits
                        .filter((h) => !data.contacts.some((c) => c.id === h.id))
                        .map((h) => (
                          <li key={h.id}>
                            <button
                              type="button"
                              className="w-full rounded-lg border border-border px-3 py-1.5 text-left text-sm hover:bg-cream"
                              onClick={() =>
                                act(
                                  () => linkOrganizationAction(h.id, orgId),
                                  () => {
                                    setTerm('');
                                    load(orgId);
                                  },
                                )
                              }
                            >
                              {h.name} <span className="text-slate-500">{h.email}</span>
                            </button>
                          </li>
                        ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        )}
        {error ? (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
