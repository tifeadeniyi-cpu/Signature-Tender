'use client';
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  Eye,
  FileSignature,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react';
import { Alert } from '@/components/ui/feedback';
import { Button, buttonClass } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';
import {
  archiveDesignAction,
  deleteDesignAction,
  duplicateDesignAction,
  renameDesignAction,
  setDefaultDesignAction,
  studioDownloadLinkAction,
} from '@/app/(marketing)/signature-studio/actions';
import type { LibraryItem } from './library';

type Filter = 'all' | 'drafts' | 'purchased' | 'typed' | 'drawn' | 'uploaded' | 'archived';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['drafts', 'Drafts'],
  ['purchased', 'Purchased'],
  ['typed', 'Typed'],
  ['drawn', 'Drawn'],
  ['uploaded', 'Uploaded'],
  ['archived', 'Archived'],
];
const TYPE_LABEL = {
  type: 'Typed',
  draw: 'Drawn',
  upload: 'Uploaded',
  design: 'Custom design',
} as const;
const FORMAT_LABEL = { png: 'PNG', svg: 'SVG', pdf: 'PDF', jpeg: 'JPG' } as const;

function statusOf(d: LibraryItem) {
  if (d.archivedAt) return 'Archived';
  if (d.status === 'purchased' && d.access === 'active')
    return 'Purchased · Available for download';
  if (d.status === 'purchased') return 'Purchased · Access ended';
  return 'Saved draft';
}

/** My Signatures: saved drafts and purchased designs, kept clearly apart. */
export function MySignatures({ items, editHref }: { items: LibraryItem[]; editHref: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [view, setView] = useState<LibraryItem | null>(null);
  const [renaming, setRenaming] = useState<LibraryItem | null>(null);
  const [deleting, setDeleting] = useState<LibraryItem | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      setMessage(
        r.ok ? { ok: true, text: done } : { ok: false, text: r.message ?? 'Something went wrong.' },
      );
    });

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return items
      .filter((d) => (filter === 'archived' ? !!d.archivedAt : !d.archivedAt))
      .filter((d) => {
        switch (filter) {
          case 'drafts':
            return d.status === 'draft';
          case 'purchased':
            return d.status === 'purchased';
          case 'typed':
            return d.method === 'type' || d.method === 'design';
          case 'drawn':
            return d.method === 'draw';
          case 'uploaded':
            return d.method === 'upload';
          default:
            return true;
        }
      })
      .filter((d) => !term || d.name.toLowerCase().includes(term));
  }, [items, filter, q]);

  async function download(d: LibraryItem, f: 'png' | 'svg' | 'pdf' | 'jpeg') {
    const r = await studioDownloadLinkAction(d.id, f, 'white');
    if (!r.ok) return setMessage({ ok: false, text: r.message });
    window.location.assign(r.url);
  }

  if (items.length === 0)
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-white px-6 py-16 text-center"
        data-testid="library-empty"
      >
        <h2 className="font-display text-2xl text-heading">Your Signature Library Is Empty</h2>
        <p className="max-w-md text-sm text-slate-text">
          Designs you save and signatures you buy appear here.
        </p>
        <Link href={editHref} className={buttonClass('primary', 'md')}>
          Create Signature
        </Link>
      </div>
    );

  return (
    <div className="flex flex-col gap-4" data-testid="my-signatures">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter signatures">
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn(
                'rounded-full border px-3 py-1 text-sm',
                filter === id
                  ? 'border-gold bg-soft-gold/60 font-semibold text-heading'
                  : 'border-border bg-white text-slate-text',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative lg:w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-text"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name"
            aria-label="Search signatures by name"
            className="h-10 w-full rounded-lg border border-border bg-white pl-9 pr-3 text-sm"
          />
        </div>
      </div>
      {message ? <Alert tone={message.ok ? 'success' : 'error'}>{message.text}</Alert> : null}
      {list.length === 0 ? <p className="text-sm text-slate-text">No signatures match.</p> : null}
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((d) => {
          const owned = d.status === 'purchased' && d.access === 'active';
          return (
            <li
              key={d.id}
              className="flex flex-col rounded-2xl border border-border bg-white p-4 shadow-card"
            >
              <div
                role="img"
                aria-label={`${d.name} preview`}
                className="flex h-28 items-center justify-center rounded-lg bg-ivory/60 p-2 [&>svg]:h-auto [&>svg]:max-h-24 [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: d.svg }}
              />
              <div className="mt-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-heading">{d.name}</p>
                  <p className="text-xs text-slate-text">
                    {TYPE_LABEL[d.method ?? 'type']} ·{' '}
                    {d.kind === 'initials' ? 'Initials' : 'Signature'}
                  </p>
                </div>
                {d.isDefault ? (
                  <span className="shrink-0 rounded-full bg-soft-gold px-2 py-0.5 text-xs font-semibold text-primary">
                    Used in signing
                  </span>
                ) : null}
              </div>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-xs text-slate-text">
                <dt>Status</dt>
                <dd className={cn('text-heading', owned && 'font-semibold')}>{statusOf(d)}</dd>
                <dt>Created</dt>
                <dd>{d.createdAt ? new Date(d.createdAt).toLocaleDateString() : '—'}</dd>
                <dt>Updated</dt>
                <dd>{new Date(d.updatedAt).toLocaleDateString()}</dd>
                <dt>Formats</dt>
                <dd>
                  {d.formats?.length
                    ? d.formats.map((f) => FORMAT_LABEL[f]).join(', ')
                    : 'After purchase'}
                </dd>
              </dl>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <IconAction label="View" onClick={() => setView(d)}>
                  <Eye className="size-4" aria-hidden />
                </IconAction>
                <Link
                  href={`${editHref}?design=${d.id}`}
                  className={buttonClass('secondary', 'sm')}
                  aria-label={`Edit ${d.name}`}
                >
                  <Pencil className="size-4" aria-hidden />{' '}
                  {d.status === 'draft' ? 'Edit' : 'Edit a copy'}
                </Link>
                <IconAction
                  label="Duplicate"
                  onClick={() =>
                    run(() => duplicateDesignAction(d.id), 'Duplicated as a new draft.')
                  }
                  disabled={pending}
                >
                  <Copy className="size-4" aria-hidden />
                </IconAction>
                <IconAction label="Rename" onClick={() => setRenaming(d)}>
                  <span className="text-xs font-semibold">Aa</span>
                </IconAction>
                {owned && d.formats?.length ? (
                  <IconAction label="Download" onClick={() => void download(d, d.formats![0]!)}>
                    <Download className="size-4" aria-hidden />
                  </IconAction>
                ) : null}
                {owned && !d.archivedAt && !d.isDefault ? (
                  <IconAction
                    label="Use in signing"
                    onClick={() =>
                      run(() => setDefaultDesignAction(d.id), 'Set as your signature for signing.')
                    }
                    disabled={pending}
                  >
                    <FileSignature className="size-4" aria-hidden />
                  </IconAction>
                ) : null}
                <IconAction
                  label={d.archivedAt ? 'Restore' : 'Archive'}
                  onClick={() =>
                    run(
                      () => archiveDesignAction(d.id, !d.archivedAt),
                      d.archivedAt ? 'Restored.' : 'Archived.',
                    )
                  }
                  disabled={pending}
                >
                  {d.archivedAt ? (
                    <ArchiveRestore className="size-4" aria-hidden />
                  ) : (
                    <Archive className="size-4" aria-hidden />
                  )}
                </IconAction>
                <IconAction label="Delete" onClick={() => setDeleting(d)}>
                  <Trash2 className="size-4" aria-hidden />
                </IconAction>
              </div>
            </li>
          );
        })}
      </ul>

      <Modal open={!!view} onClose={() => setView(null)} title={view?.name ?? ''} size="md">
        {view ? (
          <div className="flex flex-col gap-3">
            <div
              className="rounded-xl border border-border bg-white p-4 [&>svg]:h-auto [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: view.svg }}
            />
            <p className="text-sm text-slate-text">{statusOf(view)}</p>
            {view.status === 'purchased' && view.access === 'active' ? (
              <div className="flex flex-wrap gap-2">
                {view.formats?.map((f) => (
                  <Button
                    key={f}
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void download(view, f)}
                  >
                    <Download className="size-4" aria-hidden /> {FORMAT_LABEL[f]}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-text">
                This is a saved draft. Buy it in the editor to download it.
              </p>
            )}
          </div>
        ) : null}
      </Modal>
      <Modal open={!!renaming} onClose={() => setRenaming(null)} title="Rename signature" size="sm">
        {renaming ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get('name'));
              const id = renaming.id;
              setRenaming(null);
              run(() => renameDesignAction(id, name), 'Renamed.');
            }}
          >
            <input
              name="name"
              defaultValue={renaming.name}
              maxLength={60}
              aria-label="Signature name"
              autoFocus
              className="h-10 rounded-lg border border-border px-3"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </div>
          </form>
        ) : null}
      </Modal>
      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this signature?"
        size="sm"
      >
        {deleting ? (
          <div className="flex flex-col gap-3 text-sm">
            <p>
              {deleting.status === 'draft'
                ? 'The draft is deleted.'
                : 'It leaves My Signatures. Your purchase record and receipt are kept.'}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const id = deleting.id;
                  setDeleting(null);
                  run(() => deleteDesignAction(id), 'Deleted.');
                }}
              >
                Delete
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function IconAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={buttonClass('secondary', 'sm')}
    >
      {children}
    </button>
  );
}
