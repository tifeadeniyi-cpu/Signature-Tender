'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useEffect, useMemo, useState, useTransition } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  Clock,
  Combine,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  LayoutGrid,
  List,
  Lock,
  PenLine,
  Pencil,
  Repeat,
  Scissors,
  Search,
  Signature,
  Star,
  Trash2,
  Undo2,
  UploadCloud,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { sendUpload } from '@/lib/upload-client';
import type { StatusTone } from '@/lib/app-v2';
import { PageThumb, usePdf } from '../../tools/_components/pdf-thumbs';
import { DocumentModal } from '@/components/documents/document-modal';
import {
  archiveManyAction,
  createFolderAction,
  deleteFolderAction,
  moveAction,
  renameFolderAction,
  restoreAction,
  starAction,
  trashAction,
  type BulkResult,
} from './actions';

export type LibraryNav = 'all' | 'recent' | 'shared' | 'starred' | 'trash';

export interface LibraryDoc {
  id: string;
  title: string;
  service: string;
  status: { label: string; tone: StatusTone };
  updatedAt: string;
  sizeBytes: number | null;
  pageCount: number | null;
  starred: boolean;
  folderId: string | null;
  requestId: string | null;
  canDownload: boolean;
  isDraft: boolean;
  archived: boolean;
  restorableUntil: string | null;
}

const TONES: Record<StatusTone, string> = {
  neutral: 'bg-slate-100 text-slate-700',
  amber: 'bg-amber-100 text-amber-800',
  blue: 'bg-blue-100 text-blue-800',
  green: 'bg-emerald-100 text-emerald-800',
  red: 'bg-red-100 text-red-800',
};

const STAGE_TABS = [
  { key: 'any', label: 'All' },
  { key: 'draft', label: 'Draft' },
  { key: 'awaiting', label: 'Awaiting Signature' },
  { key: 'progress', label: 'In Progress' },
  { key: 'completed', label: 'Completed' },
];

function fmtBytes(n: number | null) {
  if (n === null) return null;
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
const fmtDate = (s: string) =>
  new Date(s).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export function LibraryClient(props: {
  nav: LibraryNav;
  folder: string | null;
  stage: string;
  q: string;
  sort: string;
  dir: string;
  page: number;
  pages: number;
  total: number;
  pageSize: number;
  view: 'list' | 'grid';
  docs: LibraryDoc[];
  loadError: boolean;
  navCounts: { all: number; recent: number; shared: number; starred: number } | null;
  stageCounts: Record<string, number>;
  folders: { id: string; name: string; count: number }[];
  canCreate: boolean;
  maxMb: number;
  tools: Record<
    'edit' | 'merge' | 'split' | 'convert' | 'protect' | 'organize' | 'compress',
    boolean
  >;
  initialSelected: string | null;
  /** `?doc=<id>`: open Document Details on arrival (links from Contacts, Home and elsewhere). */
  initialDetails?: string | null;
}) {
  const { docs, nav, folders, tools } = props;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rawChecked, setChecked] = useState<Set<string>>(new Set());
  // Only documents on screen can stay selected.
  const checked = useMemo(
    () => new Set([...rawChecked].filter((id) => docs.some((d) => d.id === id))),
    [rawChecked, docs],
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    props.initialSelected ?? docs[0]?.id ?? null,
  );
  const [notice, setNotice] = useState<BulkResult | null>(null);
  const [q, setQ] = useState(props.q);
  const [detailsId, setDetailsId] = useState<string | null>(props.initialDetails ?? null);
  const openDetails = (id: string | null) => {
    setDetailsId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('doc', id);
    else url.searchParams.delete('doc');
    window.history.replaceState(window.history.state, '', url);
  };
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const openPicker = useCallback(() => document.getElementById('library-upload')?.click(), []);
  const selected = docs.find((d) => d.id === selectedId) ?? null;

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const go = (patch: Record<string, string | null>, keepPage = false) => {
    // Any navigation carries the current search box and cancels a pending delayed search, so a
    // late search can never undo a folder or view change.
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
    sp.delete('selected');
    router.push(`/app/documents?${sp.toString()}`);
  };

  // Debounced search that keeps the current folder and filters.
  useEffect(() => {
    if (q === props.q) return;
    searchTimer.current = setTimeout(() => go({ q: q.trim() || null }), 350);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const run = (fn: () => Promise<BulkResult>) =>
    start(async () => {
      const r = await fn();
      setNotice(r);
      if (r.ok || (r.failed ?? 0) > 0) {
        setChecked(new Set());
        router.refresh();
      }
    });

  function setView(v: 'list' | 'grid') {
    document.cookie = `st_docs_v2_view=${v}; path=/; max-age=31536000; samesite=lax`;
    go({ view: v }, true);
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))
      return setNotice({ ok: false, message: 'Only PDF files can be uploaded right now.' });
    if (file.size > props.maxMb * 1024 * 1024)
      return setNotice({ ok: false, message: `The file is larger than ${props.maxMb} MB.` });
    setUploading(file.name);
    try {
      const res = await sendUpload('/api/documents', file, {
        title: file.name.replace(/\.pdf$/i, '').slice(0, 200) || 'Document',
        documentType: 'other',
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) throw new Error(body.error ?? 'Upload failed. Please try again.');
      setNotice({ ok: true, message: `Uploaded ${file.name}.` });
      router.push(`/app/documents?selected=${body.id}`);
      router.refresh();
    } catch (e) {
      setNotice({ ok: false, message: e instanceof Error ? e.message : 'Upload failed.' });
    } finally {
      setUploading(null);
    }
  }

  const actionBar: {
    icon: LucideIcon;
    label: string;
    href?: string;
    onClick?: () => void;
    on: boolean;
    gold?: boolean;
  }[] = [
    {
      icon: UploadCloud,
      label: 'Upload Document',
      onClick: openPicker,
      on: props.canCreate,
      gold: true,
    },
    {
      icon: Signature,
      label: 'Request eSignature',
      href: '/app/documents/new',
      on: props.canCreate,
    },
    { icon: PenLine, label: 'Edit PDF', href: '/app/tools/edit', on: tools.edit },
    { icon: Combine, label: 'Merge PDF', href: '/app/tools/merge', on: tools.merge },
    { icon: Scissors, label: 'Split PDF', href: '/app/tools/split', on: tools.split },
    { icon: Repeat, label: 'Convert PDF', href: '/app/tools/convert-to-pdf', on: tools.convert },
    { icon: Lock, label: 'Protect PDF', href: '/app/tools/protect', on: tools.protect },
    { icon: LayoutGrid, label: 'More Tools', href: '/app/tools', on: true },
  ];

  const navItems: { key: LibraryNav; label: string; icon: LucideIcon; count?: number }[] = [
    { key: 'all', label: 'All Documents', icon: FileText, count: props.navCounts?.all },
    { key: 'recent', label: 'Recent', icon: Clock, count: props.navCounts?.recent },
    { key: 'shared', label: 'Shared with Me', icon: Users, count: props.navCounts?.shared },
    { key: 'starred', label: 'Starred', icon: Star, count: props.navCounts?.starred },
    { key: 'trash', label: 'Trash', icon: Trash2 },
  ];

  const allChecked = docs.length > 0 && docs.every((d) => checked.has(d.id));
  const checkedDocs = docs.filter((d) => checked.has(d.id));

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="font-display text-3xl text-heading sm:text-4xl">Documents</h1>
        <p className="mt-1">
          All your documents in one place. Upload, organize, sign, edit, and more.
        </p>
      </header>

      <ul
        className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8"
        aria-label="Document actions"
      >
        {actionBar.map((a) => {
          const cls = cn(
            'flex h-full w-full flex-col items-center justify-center gap-2 rounded-2xl border px-2 py-4 text-center text-sm font-semibold text-heading transition focus-visible:outline-2 focus-visible:outline-primary',
            a.gold ? 'border-gold/60 bg-soft-gold/40' : 'border-border bg-white shadow-sm',
            a.on ? 'hover:border-gold' : 'cursor-not-allowed opacity-50',
          );
          const inner = (
            <>
              <a.icon className="size-6 text-primary" strokeWidth={1.5} aria-hidden />
              {uploading && a.label === 'Upload Document' ? 'Uploading…' : a.label}
              {!a.on && a.label !== 'Upload Document' && a.label !== 'Request eSignature' ? (
                <span className="text-[10px] font-normal text-slate-500">Coming soon</span>
              ) : null}
            </>
          );
          return (
            <li key={a.label}>
              {a.href && a.on ? (
                <Link href={a.href} className={cls}>
                  {inner}
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={!a.on || Boolean(uploading)}
                  onClick={a.onClick}
                  className={cls}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <input
        id="library-upload"
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        aria-label="Upload a PDF document"
        onChange={(e) => {
          void upload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {notice ? (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={cn(
            'flex items-center justify-between rounded-lg px-3 py-2 text-sm',
            notice.ok ? 'bg-success-bg text-success' : 'bg-error-bg text-error',
          )}
        >
          {notice.message}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}

      <div
        className={cn(
          'grid gap-5',
          selected
            ? 'xl:grid-cols-[220px_minmax(0,1fr)_300px]'
            : 'xl:grid-cols-[220px_minmax(0,1fr)]',
          'lg:grid-cols-[220px_minmax(0,1fr)]',
        )}
      >
        {/* Library navigation and folders */}
        <nav
          aria-label="Library"
          className="rounded-2xl border border-border bg-white p-4 shadow-card"
        >
          <h2 className="font-display text-lg text-heading">My Documents</h2>
          <ul className="mt-2 flex flex-col gap-0.5">
            {navItems.map((n) => {
              const active = nav === n.key && !props.folder;
              return (
                <li key={n.key}>
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() =>
                      go({ nav: n.key === 'all' ? null : n.key, folder: null, stage: null })
                    }
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm',
                      active ? 'bg-soft-gold/50 font-semibold text-heading' : 'hover:bg-cream',
                    )}
                  >
                    <n.icon className="size-4 text-primary" aria-hidden />
                    <span className="flex-1">{n.label}</span>
                    {n.count !== undefined ? (
                      <span className="text-xs text-slate-500">{n.count}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-5 flex items-center justify-between">
            <h2 className="font-display text-lg text-heading">My Folders</h2>
            <button
              type="button"
              aria-label="Create folder"
              onClick={() => setNewFolder('')}
              className="rounded-lg border border-border p-1 hover:bg-cream"
            >
              <FolderPlus className="size-4" aria-hidden />
            </button>
          </div>
          {newFolder !== null ? (
            <form
              className="mt-2 flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const name = newFolder;
                setNewFolder(null);
                run(() => createFolderAction(name));
              }}
            >
              <input
                autoFocus
                value={newFolder}
                onChange={(e) => setNewFolder(e.target.value)}
                maxLength={80}
                aria-label="Folder name"
                placeholder="Folder name"
                className="h-8 min-w-0 flex-1 rounded-md border border-border px-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-md bg-primary px-2 text-xs font-semibold text-white"
              >
                Add
              </button>
            </form>
          ) : null}
          {folders.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              Folders are private to you. Create one to organize documents.
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-0.5">
              {folders.map((f) => {
                const active = props.folder === f.id;
                return (
                  <li key={f.id} className="group flex items-center">
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => go({ folder: f.id, nav: null, stage: null })}
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm',
                        active ? 'bg-soft-gold/50 font-semibold text-heading' : 'hover:bg-cream',
                      )}
                    >
                      <Folder className="size-4 shrink-0 text-gold" aria-hidden />
                      <span className="flex-1 truncate">{f.name}</span>
                      <span className="text-xs text-slate-500">{f.count}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Rename ${f.name}`}
                      className="p-1 opacity-0 group-hover:opacity-100 focus:opacity-100"
                      onClick={() => {
                        const name = window.prompt('Rename folder', f.name);
                        if (name && name !== f.name) run(() => renameFolderAction(f.id, name));
                      }}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${f.name}`}
                      className="p-1 opacity-0 group-hover:opacity-100 focus:opacity-100"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete the folder “${f.name}”? Its documents stay in All Documents.`,
                          )
                        ) {
                          run(() => deleteFolderAction(f.id));
                          if (active) go({ folder: null });
                        }
                      }}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        {/* Library */}
        <section
          aria-label="Document list"
          className="min-w-0 rounded-2xl border border-border bg-white p-4 shadow-card"
        >
          {nav !== 'trash' ? (
            <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Status">
              {STAGE_TABS.map((t) => (
                <li key={t.key} className="shrink-0">
                  <button
                    type="button"
                    aria-pressed={props.stage === t.key}
                    onClick={() => go({ stage: t.key === 'any' ? null : t.key })}
                    className={cn(
                      'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap',
                      props.stage === t.key
                        ? 'border-primary bg-primary text-white'
                        : 'border-border hover:bg-cream',
                    )}
                  >
                    {t.label}
                    <span
                      className={cn(
                        'rounded-full px-1.5 text-xs',
                        props.stage === t.key ? 'bg-white/20' : 'bg-cream',
                      )}
                    >
                      {props.stageCounts[t.key] ?? 0}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-600">
              Deleted drafts can be restored until the date shown. Sent and signed documents are
              never deleted from here.
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search documents</span>
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
                aria-hidden
              />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search documents..."
                className="h-10 w-full rounded-lg border border-border pr-3 pl-9 text-sm"
              />
            </label>
            {nav !== 'trash' ? (
              <label className="text-sm">
                <span className="sr-only">Sort</span>
                <select
                  value={`${props.sort}:${props.dir}`}
                  onChange={(e) => {
                    const [s, d] = e.target.value.split(':');
                    go({ sort: s!, dir: d! });
                  }}
                  className="h-10 rounded-lg border border-border bg-white px-2"
                >
                  <option value="activity:desc">Sort: Last Updated</option>
                  <option value="activity:asc">Last Updated — Oldest</option>
                  <option value="title:asc">Name — A to Z</option>
                  <option value="title:desc">Name — Z to A</option>
                  <option value="created:desc">Date Created — Newest</option>
                  <option value="created:asc">Date Created — Oldest</option>
                </select>
              </label>
            ) : null}
            <div className="flex rounded-lg border border-border" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={props.view === 'list'}
                aria-label="List view"
                onClick={() => setView('list')}
                className={cn('p-2', props.view === 'list' && 'bg-primary text-white')}
              >
                <List className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-pressed={props.view === 'grid'}
                aria-label="Grid view"
                onClick={() => setView('grid')}
                className={cn('p-2', props.view === 'grid' && 'bg-primary text-white')}
              >
                <LayoutGrid className="size-4" aria-hidden />
              </button>
            </div>
          </div>

          {checked.size ? (
            <div
              className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-cream px-3 py-2 text-sm"
              role="region"
              aria-label="Bulk actions"
            >
              <span className="font-semibold">{checked.size} selected</span>
              {nav === 'trash' ? (
                <BulkBtn
                  icon={Undo2}
                  label="Restore"
                  onClick={() => run(() => restoreAction([...checked]))}
                />
              ) : (
                <>
                  <BulkBtn
                    icon={Star}
                    label="Star"
                    onClick={() => run(() => starAction([...checked], true))}
                  />
                  <BulkBtn
                    icon={Star}
                    label="Unstar"
                    onClick={() => run(() => starAction([...checked], false))}
                  />
                  <MoveMenu
                    folders={folders}
                    onMove={(f) => run(() => moveAction([...checked], f))}
                  />
                  {tools.merge && checkedDocs.length >= 2 ? (
                    <span className="text-xs text-slate-500">
                      Tip: merge from Document Tools → Merge PDF.
                    </span>
                  ) : null}
                  <BulkBtn
                    icon={Archive}
                    label="Archive"
                    onClick={() => run(() => archiveManyAction([...checked], true))}
                  />
                  {checkedDocs.every((d) => d.isDraft) ? (
                    <BulkBtn
                      icon={Trash2}
                      label="Move to Trash"
                      onClick={() =>
                        window.confirm('Move the selected drafts to Trash?') &&
                        run(() => trashAction([...checked]))
                      }
                    />
                  ) : null}
                </>
              )}
              <button
                type="button"
                onClick={() => setChecked(new Set())}
                className="ml-auto text-xs underline"
              >
                Clear selection
              </button>
            </div>
          ) : null}

          <div className={cn('mt-3', pending && 'opacity-60')} aria-busy={pending}>
            {props.loadError ? (
              <p role="alert" className="rounded-lg bg-error-bg px-3 py-4 text-sm text-error">
                Your documents could not be loaded.{' '}
                <button
                  type="button"
                  className="font-semibold underline"
                  onClick={() => router.refresh()}
                >
                  Retry
                </button>
              </p>
            ) : docs.length === 0 ? (
              <EmptyLibrary
                hasFilters={Boolean(props.q || props.stage !== 'any')}
                nav={nav}
                folder={Boolean(props.folder)}
                canCreate={props.canCreate}
                onUpload={openPicker}
              />
            ) : props.view === 'grid' ? (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {docs.map((d) => (
                  <li key={d.id}>
                    <div
                      className={cn(
                        'relative flex h-full flex-col rounded-xl border p-3',
                        selectedId === d.id
                          ? 'border-gold bg-ivory'
                          : 'border-border hover:border-gold/60',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked.has(d.id)}
                        onChange={(e) => toggle(d.id, e.target.checked)}
                        aria-label={`Select ${d.title}`}
                        className="absolute top-2 left-2 size-4"
                      />
                      {d.starred ? (
                        <Star
                          className="absolute top-2 right-2 size-4 fill-gold text-gold"
                          aria-label="Starred"
                        />
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setSelectedId(d.id)}
                        className="flex flex-col items-center gap-2 text-left"
                      >
                        <GridThumb doc={d} trash={nav === 'trash'} />
                        <span className="w-full truncate text-sm font-semibold text-heading">
                          {d.title}
                        </span>
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                        <span className="rounded border border-border px-1.5">{d.service}</span>
                        <span
                          className={cn('rounded-full px-1.5 font-semibold', TONES[d.status.tone])}
                        >
                          {d.status.label}
                        </span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <caption className="sr-only">Documents</caption>
                  <thead className="text-xs text-slate-600">
                    <tr className="border-b border-border">
                      <th scope="col" className="w-8 py-2">
                        <input
                          type="checkbox"
                          checked={allChecked}
                          onChange={(e) =>
                            setChecked(
                              e.target.checked ? new Set(docs.map((d) => d.id)) : new Set(),
                            )
                          }
                          aria-label="Select all on this page"
                          className="size-4"
                        />
                      </th>
                      <th scope="col" className="py-2 font-semibold">
                        Name
                      </th>
                      <th scope="col" className="py-2 font-semibold">
                        Service
                      </th>
                      <th scope="col" className="py-2 font-semibold">
                        Status
                      </th>
                      <th scope="col" className="py-2 font-semibold">
                        {nav === 'trash' ? 'Deleted' : 'Last Updated'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {docs.map((d) => (
                      <tr
                        key={d.id}
                        onClick={() => setSelectedId(d.id)}
                        className={cn(
                          'cursor-pointer',
                          selectedId === d.id ? 'bg-ivory' : 'hover:bg-ivory/50',
                        )}
                        aria-selected={selectedId === d.id}
                      >
                        <td className="py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={checked.has(d.id)}
                            onChange={(e) => toggle(d.id, e.target.checked)}
                            aria-label={`Select ${d.title}`}
                            className="size-4"
                          />
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-3">
                            <span
                              className="flex h-9 w-8 shrink-0 items-center justify-center rounded bg-red-50 text-[10px] font-bold text-red-700"
                              aria-hidden
                            >
                              PDF
                            </span>
                            <span className="min-w-0">
                              <button
                                type="button"
                                onClick={() => setSelectedId(d.id)}
                                className="flex items-center gap-1 truncate font-semibold text-heading hover:underline"
                              >
                                {d.title}
                                {d.starred ? (
                                  <Star
                                    className="size-3.5 fill-gold text-gold"
                                    aria-label="Starred"
                                  />
                                ) : null}
                              </button>
                              <span className="block text-xs text-slate-500">
                                {[
                                  fmtBytes(d.sizeBytes),
                                  d.pageCount
                                    ? `${d.pageCount} page${d.pageCount === 1 ? '' : 's'}`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="rounded-md border border-border px-2 py-0.5 text-xs whitespace-nowrap">
                            {d.service}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={cn(
                              'rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
                              TONES[d.status.tone],
                            )}
                          >
                            {d.status.label}
                          </span>
                        </td>
                        <td className="py-2.5 whitespace-nowrap text-slate-600">
                          {fmtDate(d.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {nav !== 'trash' && props.total > 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-slate-600">
                Showing {(props.page - 1) * props.pageSize + 1}–
                {Math.min(props.total, props.page * props.pageSize)} of {props.total} documents
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={props.page <= 1}
                  onClick={() => go({ page: String(props.page - 1) }, true)}
                  aria-label="Previous page"
                  className="rounded-lg border border-border p-1.5 disabled:opacity-40"
                >
                  <ChevronLeft className="size-4" aria-hidden />
                </button>
                <span className="px-2">
                  Page {props.page} of {props.pages}
                </span>
                <button
                  type="button"
                  disabled={props.page >= props.pages}
                  onClick={() => go({ page: String(props.page + 1) }, true)}
                  aria-label="Next page"
                  className="rounded-lg border border-border p-1.5 disabled:opacity-40"
                >
                  <ChevronRight className="size-4" aria-hidden />
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {/* Preview */}
        {selected ? (
          <Preview
            doc={selected}
            trash={nav === 'trash'}
            folders={folders}
            tools={tools}
            onClose={() => setSelectedId(null)}
            onDetails={() => openDetails(selected.id)}
            run={run}
          />
        ) : null}
      </div>
      <DocumentModal
        id={detailsId}
        ids={docs.map((d) => d.id)}
        onNavigate={(id) => {
          openDetails(id);
          if (docs.some((d) => d.id === id)) setSelectedId(id);
        }}
        onClose={() => openDetails(null)}
      />
    </div>
  );

  function toggle(id: string, on: boolean) {
    setChecked((c) => {
      const n = new Set(c);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  }
}

function BulkBtn({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1 text-xs font-semibold hover:border-gold"
    >
      <Icon className="size-3.5" aria-hidden /> {label}
    </button>
  );
}

function MoveMenu({
  folders,
  onMove,
}: {
  folders: { id: string; name: string }[];
  onMove: (folderId: string | null) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1 text-xs">
      <FolderInput className="size-3.5" aria-hidden />
      <span className="sr-only">Move to folder</span>
      <select
        defaultValue=""
        onChange={(e) => {
          const v = e.target.value;
          e.target.value = '';
          if (v) onMove(v === '__none' ? null : v);
        }}
        className="rounded-md border border-border bg-white px-1 py-1 text-xs font-semibold"
      >
        <option value="">Move to folder…</option>
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
        <option value="__none">Remove from folder</option>
      </select>
    </label>
  );
}

function GridThumb({ doc, trash }: { doc: LibraryDoc; trash: boolean }) {
  const { pdf } = usePdf(trash ? null : `/api/documents/${doc.id}/file`);
  return (
    <div className="flex h-36 w-full items-center justify-center overflow-hidden rounded-lg bg-cream">
      {pdf ? (
        <PageThumb pdf={pdf} page={0} width={100} label={`First page of ${doc.title}`} />
      ) : (
        <FileText className="size-8 text-slate-400" aria-hidden />
      )}
    </div>
  );
}

function Preview({
  doc,
  trash,
  folders,
  tools,
  onClose,
  onDetails,
  run,
}: {
  doc: LibraryDoc;
  trash: boolean;
  folders: { id: string; name: string }[];
  tools: Record<string, boolean>;
  onClose: () => void;
  onDetails: () => void;
  run: (fn: () => Promise<BulkResult>) => void;
}) {
  const { pdf, error } = usePdf(trash ? null : `/api/documents/${doc.id}/file`);
  const download =
    doc.canDownload && doc.requestId
      ? `/api/requests/${doc.requestId}/file?kind=package`
      : `/api/documents/${doc.id}/file`;
  const actions: {
    icon: LucideIcon;
    label: string;
    href?: string;
    onClick?: () => void;
    show: boolean;
  }[] = [
    {
      icon: Scissors,
      label: 'Organize or split',
      href: `/app/tools/organize?document=${doc.id}`,
      show: Boolean(tools.organize) && !trash,
    },
    {
      icon: Combine,
      label: 'Merge with other PDFs',
      href: `/app/tools/merge?document=${doc.id}`,
      show: Boolean(tools.merge) && !trash,
    },
    {
      icon: Download,
      label: doc.canDownload ? 'Download signed copy' : 'Download',
      href: download,
      show: !trash,
    },
    {
      icon: Star,
      label: doc.starred ? 'Remove from Starred' : 'Add to Starred',
      onClick: () => run(() => starAction([doc.id], !doc.starred)),
      show: !trash,
    },
    {
      icon: doc.archived ? ArchiveRestore : Archive,
      label: doc.archived ? 'Restore from Archived' : 'Archive',
      onClick: () => run(() => archiveManyAction([doc.id], !doc.archived)),
      show: !trash,
    },
    {
      icon: Trash2,
      label: 'Move to Trash',
      onClick: () =>
        window.confirm(`Move “${doc.title}” to Trash?`) && run(() => trashAction([doc.id])),
      show: doc.isDraft && !trash,
    },
    {
      icon: Undo2,
      label: 'Restore',
      onClick: () => run(() => restoreAction([doc.id])),
      show: trash,
    },
  ];
  return (
    <aside
      aria-label="Document preview"
      className="fixed inset-0 z-40 overflow-y-auto bg-white p-4 lg:static lg:col-span-full lg:rounded-2xl lg:border lg:border-border lg:shadow-card xl:col-span-1"
    >
      <div className="flex items-start gap-3">
        <span
          className="flex h-10 w-9 shrink-0 items-center justify-center rounded bg-red-50 text-[10px] font-bold text-red-700"
          aria-hidden
        >
          PDF
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold text-heading">{doc.title}</h2>
          <p className="text-xs text-slate-500">
            {[fmtBytes(doc.sizeBytes), doc.pageCount ? `${doc.pageCount} pages` : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="rounded p-1 hover:bg-cream"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="mt-3 flex min-h-48 items-center justify-center rounded-xl border border-border bg-cream/50 p-3">
        {trash ? (
          <p className="text-sm text-slate-600">
            In Trash
            {doc.restorableUntil
              ? ` until ${new Date(doc.restorableUntil).toLocaleDateString('en-US', { dateStyle: 'medium' })}`
              : ''}
            .
          </p>
        ) : error ? (
          <p className="text-sm text-slate-600">Preview unavailable.</p>
        ) : pdf ? (
          <PageThumb pdf={pdf} page={0} width={200} label={`First page of ${doc.title}`} />
        ) : (
          <p className="text-sm text-slate-500">Loading preview…</p>
        )}
      </div>
      {!trash ? (
        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            onClick={onDetails}
            className="flex h-11 items-center justify-center gap-2 rounded-lg bg-gold font-semibold text-primary hover:bg-soft-gold"
          >
            Open <ExternalLink className="size-4" aria-hidden />
          </button>
          {doc.isDraft && !doc.archived ? (
            <Link
              href={`/app/documents/${doc.id}/prepare/signers`}
              className="flex h-11 items-center justify-center gap-2 rounded-lg border border-gold font-semibold text-primary hover:bg-soft-gold/40"
            >
              <Signature className="size-4" aria-hidden /> Send for eSignature
            </Link>
          ) : (
            <p className="text-center text-xs text-slate-500">
              {doc.status.label === 'Completed'
                ? 'Signed documents never change. To send it again, use a tool to make a new copy.'
                : 'This document already has a signing request.'}
            </p>
          )}
        </div>
      ) : null}
      <ul className="mt-4 flex flex-col divide-y divide-border">
        {actions
          .filter((a) => a.show)
          .map((a) => (
            <li key={a.label}>
              {a.href ? (
                <Link
                  href={a.href}
                  className="flex items-center gap-3 py-2.5 text-sm hover:text-primary"
                >
                  <a.icon className="size-4 text-primary" aria-hidden /> {a.label}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={a.onClick}
                  className="flex w-full items-center gap-3 py-2.5 text-left text-sm hover:text-primary"
                >
                  <a.icon className="size-4 text-primary" aria-hidden /> {a.label}
                </button>
              )}
            </li>
          ))}
        {!trash && folders.length ? (
          <li className="py-2.5">
            <MoveMenu folders={folders} onMove={(f) => run(() => moveAction([doc.id], f))} />
          </li>
        ) : null}
      </ul>
    </aside>
  );
}

function EmptyLibrary({
  hasFilters,
  nav,
  folder,
  canCreate,
  onUpload,
}: {
  hasFilters: boolean;
  nav: LibraryNav;
  folder: boolean;
  canCreate: boolean;
  onUpload: () => void;
}) {
  if (hasFilters)
    return <p className="py-10 text-center text-sm">No documents match your search or filters.</p>;
  if (nav === 'trash') return <p className="py-10 text-center text-sm">Trash is empty.</p>;
  if (nav === 'starred')
    return <p className="py-10 text-center text-sm">Star documents to find them here quickly.</p>;
  if (nav === 'shared')
    return (
      <p className="py-10 text-center text-sm">
        No documents from other members of this workspace yet.
      </p>
    );
  if (folder)
    return (
      <p className="py-10 text-center text-sm">
        No documents in this folder yet. Select documents and use “Move to folder”.
      </p>
    );
  return (
    <div className="py-10 text-center">
      <UploadCloud className="mx-auto size-10 text-gold" strokeWidth={1.4} aria-hidden />
      <h2 className="mt-3 font-display text-2xl text-heading">Your Document Library Is Empty</h2>
      <p className="mx-auto mt-1 max-w-md text-sm">
        Upload your first document to edit, organize, convert, or send it for signature.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {canCreate ? (
          <button
            type="button"
            onClick={onUpload}
            className="h-10 rounded-lg bg-gold px-4 font-semibold text-primary"
          >
            Upload Document
          </button>
        ) : null}
        <Link
          href="/app/documents/new"
          className="inline-flex h-10 items-center rounded-lg border border-gold px-4 font-semibold text-primary"
        >
          Request eSignature
        </Link>
        <Link
          href="/app/tools"
          className="inline-flex h-10 items-center rounded-lg border border-gold px-4 font-semibold text-primary"
        >
          Browse Document Tools
        </Link>
      </div>
    </div>
  );
}
