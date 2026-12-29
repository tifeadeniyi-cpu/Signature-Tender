'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import {
  Activity,
  Award,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderInput,
  Layers,
  Link2,
  Maximize2,
  Minus,
  MoreVertical,
  PenLine,
  Plus,
  Send,
  Share2,
  ShieldCheck,
  Star,
  StickyNote,
  User,
  Users,
  X,
} from 'lucide-react';
import type { DocumentDetails } from '@st/core';
import { DOCUMENT_TYPES } from '@st/core/document-types';
import type { DocumentSummary } from '@/lib/document-summary-types';
import { Modal } from '@/components/ui/modal';
import { Button, buttonClass } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { PageThumb, usePdf } from '@/app/app/tools/_components/pdf-thumbs';
import {
  ActivityPanel,
  EvidencePanel,
  SignersPanel,
  type ActionHandlers,
} from './drawer/drawer-panels';
import { StatusPill } from './drawer/drawer-ui';
import { remindAction } from '@/app/app/documents/drawer-actions';
import { cancelRequestAction } from '@/app/app/documents/actions';
import { moveAction, starAction, trashAction } from '@/app/app/documents/_library/actions';
import {
  addDocumentNoteAction,
  deleteDocumentNoteAction,
  documentDetailsAction,
  documentFoldersAction,
  documentNotesAction,
  editableCopyAction,
  linkDocumentAction,
  searchLinkableAction,
  unlinkDocumentAction,
  updateDocumentMetaAction,
  updateDocumentNoteAction,
  type DetailsResult,
} from '@/app/app/documents/_details/actions';

type Tab = 'overview' | 'signers' | 'activity' | 'related' | 'notes' | 'audit';
const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const dtFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const day = (v: string | null | undefined) => (v ? dayFmt.format(new Date(v)) : '—');
const size = (n: number) =>
  n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const TOOL_LABEL: Record<string, string> = {
  merge: 'Merge PDF',
  split: 'Split PDF',
  organize: 'Organize Pages',
  reorder: 'Reorder Pages',
  rotate: 'Rotate Pages',
  delete: 'Delete Pages',
  extract: 'Extract Pages',
  compress: 'Compress PDF',
};
const typeLabel = (v: string) => DOCUMENT_TYPES.find((t) => t.value === v)?.label ?? v;

/**
 * The central Document Details view. Reads the authorised summary (signers, activity, evidence,
 * files) and the details (versions, related records, notes) separately, so one failing section
 * never closes the dialog. Completed agreements are read-only; changes go to an editable copy.
 */
export function DocumentModal({
  id,
  ids = [],
  onNavigate,
  onClose,
}: {
  id: string | null;
  /** The current filtered list, for Previous / Next. */
  ids?: string[];
  onNavigate?: (id: string) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('overview');
  const [shownId, setShownId] = useState(id);
  const [summary, setSummary] = useState<{
    id: string;
    data?: DocumentSummary;
    error?: string;
  } | null>(null);
  const [details, setDetails] = useState<{
    id: string;
    data?: DocumentDetails;
    error?: string;
  } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [message, setMessage] = useState<ActionHandlers['message']>(null);
  const [reminding, startRemind] = useTransition();
  const [cancelling, startCancel] = useTransition();
  const [pending, start] = useTransition();
  const [person, setPerson] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  if (shownId !== id) {
    setShownId(id);
    setTab('overview');
    setVersion(null);
    setEditing(false);
    setNotice(null);
    setMessage(null);
    setPerson(null);
  }
  useEffect(() => {
    if (!id) return;
    let live = true;
    const ctrl = new AbortController();
    fetch(`/api/documents/${id}/summary`, { signal: ctrl.signal, cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          (DocumentSummary & { error?: string }) | null;
        if (!live) return;
        setSummary(
          res.ok && body && !body.error
            ? { id, data: body }
            : {
                id,
                error:
                  res.status === 404
                    ? 'This document is not available, or you no longer have access to it.'
                    : (body?.error ?? 'We could not load this document.'),
              },
        );
      })
      .catch((e: unknown) => {
        if (live && (e as Error).name !== 'AbortError')
          setSummary({ id, error: 'We could not reach Signature Tender. Check your connection.' });
      });
    void documentDetailsAction(id).then((r) => {
      if (live) setDetails(r.ok ? { id, data: r.data } : { id, error: r.message });
    });
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [id, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const s = summary?.id === id ? summary.data : undefined;
  const d = details?.id === id ? details.data : undefined;
  const failed = (summary?.id === id && summary.error) || (details?.id === id && details.error);

  const act = (
    fn: () => Promise<DetailsResult<unknown> | { ok: boolean; message?: string }>,
    after?: (r: unknown) => void,
  ) =>
    start(async () => {
      const r = await fn();
      setNotice({
        ok: r.ok,
        text: r.ok
          ? ((r as { message?: string }).message ?? 'Saved.')
          : (r as { message: string }).message,
      });
      if (r.ok) {
        after?.(r);
        reload();
        router.refresh();
      }
    });
  const handlers: ActionHandlers = {
    reminding,
    cancelling,
    message,
    remind: () =>
      startRemind(async () => {
        if (!s?.requestId) return;
        const r = await remindAction(s.id, s.requestId);
        setMessage({ ok: Boolean(r?.ok), text: r?.message ?? 'Something went wrong.' });
        if (r?.ok) reload();
      }),
    cancel: (reason) =>
      startCancel(async () => {
        if (!s?.requestId) return;
        const fd = new FormData();
        fd.set('reason', reason);
        const r = await cancelRequestAction(s.id, s.requestId, null, fd);
        setMessage({ ok: Boolean(r?.ok), text: r?.message ?? 'Something went wrong.' });
        if (r?.ok) {
          reload();
          router.refresh();
        }
      }),
  };

  const idx = id ? ids.indexOf(id) : -1;
  const go = (to: string | undefined) => {
    if (!to || !onNavigate) return;
    if (editing && !window.confirm('Leave without saving your changes to the details?')) return;
    onNavigate(to);
  };
  const relatedCount = d
    ? d.related.contacts.length +
      (d.template ? 1 : 0) +
      d.related.organizations.length +
      d.related.documents.length
    : 0;
  const tabs: { key: Tab; label: string; icon: typeof FileText; count?: number }[] = [
    { key: 'overview', label: 'Overview', icon: Layers },
    { key: 'signers', label: 'Signers', icon: Users, count: s?.signers.length },
    { key: 'activity', label: 'Activity', icon: Activity },
    { key: 'related', label: 'Related Records', icon: Link2, count: d ? relatedCount : undefined },
    { key: 'notes', label: 'Notes', icon: StickyNote, count: d?.notesCount },
  ];

  return (
    <Modal
      open={Boolean(id)}
      onClose={onClose}
      onCancel={() =>
        !editing || window.confirm('Leave without saving your changes to the details?')
      }
      title="Document Details"
      titleId="document-details-title"
      size="xl"
      navy
      headerExtra={
        onNavigate ? (
          <>
            <button
              type="button"
              aria-label="Previous document"
              disabled={idx <= 0}
              onClick={() => go(ids[idx - 1])}
              className="rounded-full border border-white/30 p-1.5 hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next document"
              disabled={idx < 0 || idx >= ids.length - 1}
              onClick={() => go(ids[idx + 1])}
              className="rounded-full border border-white/30 p-1.5 hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </>
        ) : null
      }
    >
      {failed && !(s && d) ? (
        <div className="p-10 text-center">
          <p role="alert" className="text-error">
            {failed}
          </p>
          <Button type="button" variant="secondary" className="mt-3" onClick={reload}>
            Retry
          </Button>
        </div>
      ) : !s || !d ? (
        <div className="flex flex-col gap-4 p-6" aria-busy="true" aria-label="Loading document">
          <Skeleton className="h-16" />
          <div className="grid gap-4 lg:grid-cols-[minmax(280px,30%)_1fr]">
            <Skeleton className="h-[460px]" />
            <Skeleton className="h-[460px]" />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5 p-4 sm:p-6">
          <IdentityHeader
            s={s}
            d={d}
            pending={pending}
            act={act}
            onTab={setTab}
            onEdit={() => {
              setTab('overview');
              setEditing(true);
            }}
            onCopied={(newId) => onNavigate?.(newId)}
          />
          {notice ? (
            <div
              role={notice.ok ? 'status' : 'alert'}
              className={cn(
                'flex items-center justify-between rounded-lg px-3 py-2 text-sm',
                notice.ok ? 'bg-success-bg text-success' : 'bg-error-bg text-error',
              )}
            >
              {notice.text}
              <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ) : null}
          <div className="grid gap-5 lg:grid-cols-[minmax(280px,30%)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <Preview docId={d.document.id} d={d} versionId={version} />
              <Versions d={d} selected={version} onSelect={setVersion} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <div
                role="tablist"
                aria-label="Document sections"
                className="flex gap-2 overflow-x-auto pb-1"
              >
                {tabs.map((t) => (
                  <button
                    key={t.key}
                    role="tab"
                    id={`dtab-${t.key}`}
                    aria-selected={tab === t.key}
                    aria-controls="dpanel"
                    onClick={() => setTab(t.key)}
                    className={cn(
                      'flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold',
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
              </div>
              <div id="dpanel" role="tabpanel" aria-labelledby={`dtab-${tab}`}>
                {tab === 'overview' ? (
                  <Overview
                    s={s}
                    d={d}
                    editing={editing}
                    setEditing={setEditing}
                    relatedCount={relatedCount}
                    onTab={setTab}
                    pending={pending}
                    act={act}
                    onCopied={(newId) => onNavigate?.(newId)}
                  />
                ) : tab === 'signers' ? (
                  <SignersPanel
                    d={s}
                    h={handlers}
                    onActivity={(name) => {
                      setPerson(name);
                      setTab('activity');
                    }}
                  />
                ) : tab === 'activity' ? (
                  <ActivityPanel d={s} person={person} clearPerson={() => setPerson(null)} />
                ) : tab === 'audit' ? (
                  <EvidencePanel
                    d={s}
                    go={(t) =>
                      setTab(
                        t === 'signers' ? 'signers' : t === 'activity' ? 'activity' : 'overview',
                      )
                    }
                  />
                ) : tab === 'related' ? (
                  <Related
                    d={d}
                    pending={pending}
                    act={act}
                    onOpenDocument={(x) =>
                      onNavigate ? go(x) : router.push(`/app/documents?doc=${x}`)
                    }
                  />
                ) : (
                  <Notes docId={d.document.id} onChanged={reload} />
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

type Act = (
  fn: () => Promise<DetailsResult<unknown> | { ok: boolean; message?: string }>,
  after?: (r: unknown) => void,
) => void;

function primaryAction(s: DocumentSummary, d: DocumentDetails) {
  const docId = d.document.id;
  if (d.finalized && s.urls.signedDownload)
    return {
      label: 'View Completed Agreement',
      href: s.urls.documentView ?? s.urls.signedDownload,
      icon: Award,
    };
  if (d.isDraft)
    return {
      label: d.signers.length ? 'Continue Preparing' : 'Send for Signature',
      href: s.urls.edit ?? `/app/documents/${docId}/prepare/signers`,
      icon: Send,
    };
  if (['in_progress', 'pending'].includes(s.status))
    return { label: 'View Signing Progress', href: null, icon: Users };
  return { label: 'Open Document Page', href: s.urls.page, icon: ExternalLink };
}

function IdentityHeader({
  s,
  d,
  pending,
  act,
  onTab,
  onEdit,
  onCopied,
}: {
  s: DocumentSummary;
  d: DocumentDetails;
  pending: boolean;
  act: Act;
  onTab: (t: Tab) => void;
  onEdit: () => void;
  onCopied: (id: string) => void;
}) {
  const p = primaryAction(s, d);
  const download = s.urls.signedDownload ?? `/api/documents/${d.document.id}/file?download=1`;
  const meta: [typeof FileText, string][] = [
    [Layers, typeLabel(d.document.documentType)],
    [FileText, `${d.document.pageCount ?? '—'} pages`],
    [Copy, d.document.reference],
    [
      User,
      `Created ${day(d.document.createdAt)} by ${d.owner.isYou ? 'You' : (d.owner.name ?? 'someone else')}`,
    ],
  ];
  if (d.document.completedAt) meta.push([Calendar, `Completed ${day(d.document.completedAt)}`]);
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="flex min-w-0 gap-4">
        <span className="grid size-14 shrink-0 place-items-center rounded-xl bg-cream" aria-hidden>
          <FileText className="size-8 text-error" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-2xl text-heading sm:text-3xl">{d.document.title}</h3>
            <button
              type="button"
              aria-pressed={d.starred}
              aria-label={d.starred ? 'Remove from starred' : 'Add to starred'}
              disabled={pending}
              onClick={() =>
                act(async () =>
                  starAction([d.document.id], !d.starred).then((r) => ({
                    ok: r.ok,
                    message: r.message,
                  })),
                )
              }
              className="rounded p-1 hover:bg-cream"
            >
              <Star
                className={cn('size-5', d.starred ? 'fill-gold text-gold' : 'text-gold')}
                aria-hidden
              />
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <StatusPill status={s.status} label={s.statusLabel} />
            {s.isTest ? (
              <span className="rounded-full bg-cream px-2 py-0.5 text-xs font-semibold">
                Test request
              </span>
            ) : null}
            {meta.map(([Icon, text]) => (
              <span key={text} className="inline-flex items-center gap-1.5">
                <Icon className="size-4 text-slate-500" aria-hidden />
                {text}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {p.href ? (
          <a href={p.href} className={buttonClass('gold', 'md')}>
            <p.icon className="size-4" aria-hidden />
            {p.label}
          </a>
        ) : (
          <Button type="button" variant="gold" onClick={() => onTab('signers')}>
            <p.icon className="size-4" aria-hidden />
            {p.label}
          </Button>
        )}
        <a href={download} className={buttonClass('secondary', 'md')}>
          <Download className="size-4" aria-hidden /> Download
        </a>
        <ShareButton docId={d.document.id} />
        <MoreMenu
          s={s}
          d={d}
          pending={pending}
          act={act}
          onTab={onTab}
          onEdit={onEdit}
          onCopied={onCopied}
        />
      </div>
    </div>
  );
}

/** Copies the in-app link. Opening it still requires access to the document. */
function ShareButton({ docId }: { docId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={buttonClass('secondary', 'md')}
      onClick={() => {
        void navigator.clipboard?.writeText(`${window.location.origin}/app/documents/${docId}`);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      }}
      aria-live="polite"
    >
      <Share2 className="size-4" aria-hidden /> {copied ? 'Link copied' : 'Share'}
    </button>
  );
}

function MoreMenu({
  s,
  d,
  pending,
  act,
  onTab,
  onEdit,
  onCopied,
}: {
  s: DocumentSummary;
  d: DocumentDetails;
  pending: boolean;
  act: Act;
  onTab: (t: Tab) => void;
  onEdit: () => void;
  onCopied: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const item =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-cream disabled:opacity-40';
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-lg border border-border p-2.5 hover:bg-cream"
      >
        <MoreVertical className="size-5" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-64 rounded-xl border border-border bg-white p-1 shadow-lg"
          onClick={() => setOpen(false)}
        >
          {d.canManage ? (
            <button role="menuitem" type="button" className={item} onClick={onEdit}>
              <PenLine className="size-4" aria-hidden />
              Edit Details
            </button>
          ) : null}
          {d.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              disabled={pending}
              onClick={() =>
                act(
                  () => editableCopyAction(d.document.id),
                  (r) => onCopied((r as { data: { id: string } }).data.id),
                )
              }
            >
              <Copy className="size-4" aria-hidden />
              {d.finalized ? 'Create Editable Copy' : 'Duplicate'}
            </button>
          ) : null}
          <button
            role="menuitem"
            type="button"
            className={item}
            onClick={() => document.getElementById('doc-move-to')?.click()}
          >
            <FolderInput className="size-4" aria-hidden />
            Move to Folder
          </button>
          <button
            role="menuitem"
            type="button"
            className={item}
            onClick={() =>
              document.getElementById('doc-versions')?.scrollIntoView({ behavior: 'smooth' })
            }
          >
            <Layers className="size-4" aria-hidden />
            View Versions
          </button>
          {s.requestId ? (
            <button role="menuitem" type="button" className={item} onClick={() => onTab('audit')}>
              <ShieldCheck className="size-4" aria-hidden />
              View Audit Trail
            </button>
          ) : null}
          {s.evidence.certificateDownloadUrl ? (
            <a role="menuitem" className={item} href={s.evidence.certificateDownloadUrl}>
              <Award className="size-4" aria-hidden />
              Download Certificate
            </a>
          ) : null}
          <a role="menuitem" className={item} href={s.urls.page}>
            <ExternalLink className="size-4" aria-hidden />
            Open Full Page
          </a>
          {d.isDraft && d.canEdit ? (
            <button
              role="menuitem"
              type="button"
              className={cn(item, 'text-error')}
              disabled={pending}
              onClick={() => {
                if (window.confirm('Move this draft to trash? You can restore it from Trash.'))
                  act(async () =>
                    trashAction([d.document.id]).then((r) => ({ ok: r.ok, message: r.message })),
                  );
              }}
            >
              <X className="size-4" aria-hidden />
              Move to Trash
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Preview({
  docId,
  d,
  versionId,
}: {
  docId: string;
  d: DocumentDetails;
  versionId: string | null;
}) {
  const latest =
    d.request?.signedFileId ?? d.versions.filter((v) => v.kind === 'original').at(-1)?.id ?? null;
  const fileId = versionId ?? latest;
  const src = fileId
    ? `/api/documents/${docId}/versions/${fileId}?view=1`
    : `/api/documents/${docId}/file`;
  const { pdf, error } = usePdf(src);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [shownSrc, setShownSrc] = useState(src);
  if (shownSrc !== src) {
    setShownSrc(src);
    setPage(0);
  }
  const box = useRef<HTMLDivElement>(null);
  const pages = pdf?.numPages ?? d.document.pageCount ?? 0;
  const v = d.versions.find((x) => x.id === fileId);
  return (
    <section
      ref={box}
      aria-label="Document preview"
      className="flex flex-col overflow-hidden rounded-2xl border border-border bg-white shadow-card"
    >
      {versionId && versionId !== latest ? (
        <p className="bg-soft-gold/50 px-3 py-1.5 text-xs font-semibold text-heading">
          Previewing {v?.label ?? 'an earlier version'} (not the current version)
        </p>
      ) : null}
      <div className="grid min-h-[360px] place-items-start justify-center overflow-auto bg-cream/40 p-4">
        {error ? (
          <p role="alert" className="self-center p-6 text-center text-sm">
            This file can&apos;t be previewed here. Use Download to open it.
          </p>
        ) : !pdf ? (
          <Skeleton className="h-[360px] w-[260px]" />
        ) : (
          <div className="shadow-lg">
            <PageThumb
              key={`${src}:${page}:${zoom}`}
              pdf={pdf}
              page={page}
              width={Math.round(2.6 * zoom)}
              label={`Page ${page + 1} of ${pages}`}
            />
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-sm">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous page"
            disabled={page <= 0}
            onClick={() => setPage((p) => p - 1)}
            className="rounded p-1.5 hover:bg-cream disabled:opacity-30"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <span aria-live="polite" className="min-w-14 text-center">
            {pages ? `${page + 1} of ${pages}` : '—'}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={page >= pages - 1}
            onClick={() => setPage((p) => p + 1)}
            className="rounded p-1.5 hover:bg-cream disabled:opacity-30"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= 60}
            onClick={() => setZoom((z) => z - 20)}
            className="rounded p-1.5 hover:bg-cream disabled:opacity-30"
          >
            <Minus className="size-4" aria-hidden />
          </button>
          <span className="min-w-11 text-center">{zoom}%</span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= 200}
            onClick={() => setZoom((z) => z + 20)}
            className="rounded p-1.5 hover:bg-cream disabled:opacity-30"
          >
            <Plus className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Full screen"
            onClick={() => void box.current?.requestFullscreen?.()}
            className="rounded p-1.5 hover:bg-cream"
          >
            <Maximize2 className="size-4" aria-hidden />
          </button>
        </div>
      </div>
    </section>
  );
}

function Versions({
  d,
  selected,
  onSelect,
}: {
  d: DocumentDetails;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const rows = [...d.versions].reverse();
  return (
    <section
      id="doc-versions"
      className="rounded-2xl border border-border bg-white p-4 shadow-card"
    >
      <h4 className="font-display text-lg text-heading">Versions ({d.versions.length})</h4>
      {d.finalized ? (
        <p className="mt-1 text-xs">
          This agreement has been finalized and cannot be modified. Create an editable copy to make
          changes.
        </p>
      ) : d.versions.length <= 1 ? (
        <p className="mt-1 text-xs">This is the original document version.</p>
      ) : null}
      <ul className="mt-2 flex flex-col gap-1.5">
        {rows.map((v, i) => {
          const active = (selected ?? rows[0]?.id) === v.id;
          return (
            <li
              key={v.id}
              className={cn(
                'flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm',
                active ? 'bg-soft-gold/50' : 'hover:bg-cream',
              )}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full border border-border text-xs font-semibold">
                v{rows.length - i}
              </span>
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                aria-pressed={active}
                onClick={() => onSelect(i === 0 ? null : v.id)}
              >
                <span className="block truncate font-semibold text-heading">{v.label}</span>
                <span className="block text-xs text-slate-500">
                  {day(v.createdAt)}
                  {v.pageCount ? ` · ${v.pageCount} pages` : ''} · {size(v.sizeBytes)}
                </span>
              </button>
              <a
                href={`/api/documents/${d.document.id}/versions/${v.id}`}
                aria-label={`Download ${v.label}`}
                className="rounded p-1.5 hover:bg-white"
              >
                <Download className="size-4" aria-hidden />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Overview({
  s,
  d,
  editing,
  setEditing,
  relatedCount,
  onTab,
  pending,
  act,
  onCopied,
}: {
  s: DocumentSummary;
  d: DocumentDetails;
  editing: boolean;
  setEditing: (v: boolean) => void;
  relatedCount: number;
  onTab: (t: Tab) => void;
  pending: boolean;
  act: Act;
  onCopied: (id: string) => void;
}) {
  const required = s.signers.filter((x) => x.status !== 'copy');
  const done = s.actionableDone;
  const pct = s.actionableCount ? Math.round((done / s.actionableCount) * 100) : 0;
  const cards: {
    label: string;
    value: string;
    sub: string;
    icon: typeof FileText;
    tint: string;
    to: () => void;
  }[] = [
    {
      label: 'Status',
      value: s.statusLabel,
      sub: d.document.completedAt
        ? `Signed on ${day(d.document.completedAt)}`
        : s.sentAt
          ? `Sent ${day(s.sentAt)}`
          : 'Not sent yet',
      icon: ShieldCheck,
      tint: 'bg-emerald-50 text-emerald-700',
      to: () => onTab('activity'),
    },
    d.toolOrigin && !s.signers.length
      ? {
          label: 'Processing',
          value: TOOL_LABEL[d.toolOrigin] ?? 'Document Tools',
          sub: 'Created with Document Tools',
          icon: Layers,
          tint: 'bg-violet-50 text-violet-700',
          to: () => onTab('activity'),
        }
      : {
          label: 'Signers',
          value: `${s.actionableCount} Signer${s.actionableCount === 1 ? '' : 's'}`,
          sub: s.actionableCount
            ? done === s.actionableCount
              ? 'All signed'
              : `${done} of ${s.actionableCount} done`
            : 'Not sent for signature',
          icon: Users,
          tint: 'bg-violet-50 text-violet-700',
          to: () => onTab('signers'),
        },
    {
      label: 'Pages',
      value: `${d.document.pageCount ?? '—'} Pages`,
      sub: 'PDF',
      icon: FileText,
      tint: 'bg-blue-50 text-blue-700',
      to: () =>
        document
          .getElementById('doc-versions')
          ?.previousElementSibling?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: 'Linked Records',
      value: `${relatedCount} Linked Records`,
      sub:
        [
          d.related.contacts.length && `${d.related.contacts.length} Contacts`,
          d.template && '1 Template',
          d.related.organizations.length &&
            `${d.related.organizations.length} Organization${d.related.organizations.length === 1 ? '' : 's'}`,
          d.related.documents.length && `${d.related.documents.length} Documents`,
        ]
          .filter(Boolean)
          .join(' · ') || 'None yet',
      icon: Link2,
      tint: 'bg-amber-50 text-amber-700',
      to: () => onTab('related'),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Summary">
        {cards.map((c) => (
          <li key={c.label}>
            <button
              type="button"
              onClick={c.to}
              aria-label={`${c.label}: ${c.value}. ${c.sub}. Open`}
              className="flex h-full w-full items-center gap-3 rounded-xl border border-border bg-white p-3 text-left shadow-card hover:border-gold focus-visible:ring-2 focus-visible:ring-gold"
            >
              <span className={cn('grid size-11 shrink-0 place-items-center rounded-full', c.tint)}>
                <c.icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-heading">{c.value}</span>
                <span className="block truncate text-xs text-slate-500">{c.sub}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <div className="grid gap-4 xl:grid-cols-2">
        {editing ? (
          <EditDetails d={d} onDone={() => setEditing(false)} act={act} pending={pending} />
        ) : (
          <Information d={d} onEdit={() => setEditing(true)} />
        )}
        <div className="flex flex-col gap-4">
          {s.signers.length ? (
            <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
              <div className="flex items-baseline justify-between">
                <h4 className="font-display text-xl text-heading">Signing Summary</h4>
                {s.actionableCount ? (
                  <span className="text-sm">
                    {done} of {s.actionableCount} Signed ({pct}%)
                  </span>
                ) : null}
              </div>
              {s.actionableCount ? (
                <div
                  className="mt-2 h-2 overflow-hidden rounded-full bg-cream"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Signing progress"
                >
                  <div className="h-full rounded-full bg-gold" style={{ width: `${pct}%` }} />
                </div>
              ) : null}
              <ul className="mt-3 flex flex-col divide-y divide-border">
                {required.map((x) => (
                  <li key={x.id}>
                    <button
                      type="button"
                      onClick={() => onTab('signers')}
                      className="flex w-full items-center gap-3 py-2 text-left text-sm hover:bg-cream/50"
                    >
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-white"
                        aria-hidden
                      >
                        {x.name
                          .split(/\s+/)
                          .map((p) => p[0])
                          .slice(0, 2)
                          .join('')
                          .toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-heading">{x.name}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {x.email} · {x.roleLabel}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-semibold',
                          x.status === 'signed' || x.status === 'approved'
                            ? 'bg-success-bg text-success'
                            : x.status === 'declined'
                              ? 'bg-error-bg text-error'
                              : 'bg-soft-gold/60 text-heading',
                        )}
                      >
                        {x.statusLabel}
                      </span>
                      <span className="hidden w-28 text-right text-xs sm:block">
                        {x.doneAt ? dtFmt.format(new Date(x.doneAt)) : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="rounded-2xl border border-border bg-white p-4 text-sm shadow-card">
              <h4 className="font-display text-xl text-heading">Signing Summary</h4>
              <p className="mt-2">This document has not been sent for signature.</p>
              {d.isDraft && d.canEdit ? (
                <a
                  href={`/app/documents/${d.document.id}/prepare/signers`}
                  className={cn(buttonClass('gold', 'sm'), 'mt-3')}
                >
                  <Send className="size-4" aria-hidden /> Send for Signature
                </a>
              ) : null}
            </section>
          )}
          <QuickActions s={s} d={d} pending={pending} act={act} onTab={onTab} onCopied={onCopied} />
          <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
            <div className="flex items-center justify-between">
              <h4 className="font-display text-xl text-heading">Related Records</h4>
              <button
                type="button"
                className="text-sm font-semibold text-primary underline"
                onClick={() => onTab('related')}
              >
                View All
              </button>
            </div>
            <ul className="mt-2 flex flex-col divide-y divide-border text-sm">
              {(
                [
                  [
                    User,
                    `Contacts (${d.related.contacts.length})`,
                    d.related.contacts.map((c) => c.name).join(', ') || 'None',
                  ],
                  [
                    Layers,
                    `Template (${d.template ? 1 : 0})`,
                    d.template?.name ?? 'Not created from a template',
                  ],
                  [
                    Building2,
                    `Organization (${d.related.organizations.length})`,
                    d.related.organizations.map((o) => o.name).join(', ') || 'None',
                  ],
                  [
                    Link2,
                    `Other Documents (${d.related.documents.length})`,
                    d.related.documents.map((x) => x.title).join(', ') || 'No linked documents',
                  ],
                ] as [typeof User, string, string][]
              ).map(([Icon, l, v]) => (
                <li key={l}>
                  <button
                    type="button"
                    onClick={() => onTab('related')}
                    className="flex w-full items-center gap-3 py-2 text-left hover:bg-cream/50"
                  >
                    <Icon className="size-4 text-slate-500" aria-hidden />
                    <span className="w-44 shrink-0 font-semibold text-heading">{l}</span>
                    <span className="min-w-0 flex-1 truncate">{v}</span>
                    <ChevronRight className="size-4 text-slate-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

function Information({ d, onEdit }: { d: DocumentDetails; onEdit: () => void }) {
  const rows: [typeof User, string, ReactNode, string?][] = [
    [User, 'Document Name', d.document.title],
    [Copy, 'Document ID', d.document.reference, d.document.reference],
    [
      Layers,
      'Category',
      <span key="c" className="rounded-full bg-soft-gold px-2.5 py-0.5 text-xs font-semibold">
        {typeLabel(d.document.documentType)}
      </span>,
    ],
    [
      Layers,
      'Template',
      d.template ? (
        <Link
          key="t"
          href={`/app/templates/${d.template.id}`}
          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
        >
          {d.template.name}
          {d.template.version ? ` (v${d.template.version})` : ''}
          <ExternalLink className="size-3.5" aria-hidden />
        </Link>
      ) : (
        '—'
      ),
    ],
    [FileText, 'Description', d.document.description ?? '—'],
    [User, 'Owner', d.owner.isYou ? 'You' : (d.owner.name ?? '—')],
    [Building2, 'Workspace', d.document.workspaceName],
    [FolderInput, 'Folder', d.folder?.name ?? 'None'],
    ...(d.toolOrigin
      ? ([[Layers, 'Created with', TOOL_LABEL[d.toolOrigin] ?? 'Document Tools']] as [
          typeof User,
          string,
          ReactNode,
        ][])
      : []),
    [Calendar, 'Created', dtFmt.format(new Date(d.document.createdAt))],
    [Calendar, 'Last Updated', dtFmt.format(new Date(d.document.updatedAt))],
    ...(d.document.completedAt
      ? ([[Calendar, 'Completed', dtFmt.format(new Date(d.document.completedAt))]] as [
          typeof User,
          string,
          ReactNode,
        ][])
      : []),
  ];
  return (
    <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
      <div className="flex items-center justify-between">
        <h4 className="font-display text-xl text-heading">Document Information</h4>
        {d.canManage ? (
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary"
          >
            <PenLine className="size-4" aria-hidden />
            Edit Details
          </button>
        ) : null}
      </div>
      <dl className="mt-2 divide-y divide-border">
        {rows.map(([Icon, l, v, copy]) => (
          <div key={l} className="flex items-start gap-3 py-2 text-sm">
            <Icon className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden />
            <dt className="w-32 shrink-0 font-semibold text-heading">{l}</dt>
            <dd className="min-w-0 flex-1 break-words">{v}</dd>
            {copy ? (
              <button
                type="button"
                aria-label={`Copy ${l}`}
                onClick={() => void navigator.clipboard?.writeText(copy)}
                className="rounded p-1 hover:bg-cream"
              >
                <Copy className="size-4" aria-hidden />
              </button>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

function EditDetails({
  d,
  onDone,
  act,
  pending,
}: {
  d: DocumentDetails;
  onDone: () => void;
  act: Act;
  pending: boolean;
}) {
  const [f, setF] = useState({
    title: d.document.title,
    description: d.document.description ?? '',
    documentType: d.document.documentType,
  });
  const inp = 'mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm';
  return (
    <form
      className="flex flex-col gap-3 rounded-2xl border border-gold bg-white p-4 shadow-card"
      onSubmit={(e) => {
        e.preventDefault();
        act(() => updateDocumentMetaAction(d.document.id, f), onDone);
      }}
    >
      <h4 className="font-display text-xl text-heading">Edit Details</h4>
      {d.finalized ? (
        <p className="rounded-lg bg-cream px-3 py-2 text-xs">
          These are library details only. The signed PDF, its signatures, certificate and audit
          trail are not changed.
        </p>
      ) : null}
      <label className="text-sm font-semibold text-heading">
        Document Name
        <input
          required
          maxLength={200}
          className={inp}
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
        />
      </label>
      <label className="text-sm font-semibold text-heading">
        Description
        <textarea
          maxLength={500}
          rows={3}
          className={inp}
          value={f.description}
          onChange={(e) => setF({ ...f, description: e.target.value })}
        />
      </label>
      <label className="text-sm font-semibold text-heading">
        Category
        <select
          className={inp}
          value={f.documentType}
          onChange={(e) => setF({ ...f, documentType: e.target.value })}
        >
          {DOCUMENT_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="gold" loading={pending}>
          Save Details
        </Button>
      </div>
    </form>
  );
}

function QuickActions({
  s,
  d,
  pending,
  act,
  onTab,
  onCopied,
}: {
  s: DocumentSummary;
  d: DocumentDetails;
  pending: boolean;
  act: Act;
  onTab: (t: Tab) => void;
  onCopied: (id: string) => void;
}) {
  const [folders, setFolders] = useState<{ id: string; name: string }[] | null>(null);
  const [moving, setMoving] = useState(false);
  return (
    <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
      <h4 className="font-display text-xl text-heading">Quick Actions</h4>
      <div className="mt-3 flex flex-wrap gap-2">
        {s.evidence.certificateViewUrl ? (
          <a
            href={s.evidence.certificateViewUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonClass('secondary', 'sm')}
          >
            <Award className="size-4" aria-hidden />
            View Certificate
          </a>
        ) : null}
        {s.requestId ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => onTab('audit')}>
            <ShieldCheck className="size-4" aria-hidden />
            Audit Trail
          </Button>
        ) : null}
        {d.canManage ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() =>
              act(
                () => editableCopyAction(d.document.id),
                (r) => onCopied((r as { data: { id: string } }).data.id),
              )
            }
          >
            <Copy className="size-4" aria-hidden />
            {d.finalized ? 'Create Editable Copy' : 'Duplicate'}
          </Button>
        ) : null}
        <Button
          id="doc-move-to"
          type="button"
          size="sm"
          variant="secondary"
          aria-expanded={moving}
          onClick={() => {
            setMoving((m) => !m);
            if (!folders)
              void documentFoldersAction().then((r) =>
                setFolders(r.ok ? r.data.map((x) => ({ id: x.id, name: x.name })) : []),
              );
          }}
        >
          <FolderInput className="size-4" aria-hidden />
          Move to
        </Button>
        {d.isDraft && d.canEdit ? (
          <a
            href={`/app/documents/${d.document.id}/prepare/signers`}
            className={buttonClass('secondary', 'sm')}
          >
            <Send className="size-4" aria-hidden />
            Send for Signature
          </a>
        ) : null}
      </div>
      {moving ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span>
            Current folder: <strong>{d.folder?.name ?? 'None'}</strong>
          </span>
          {folders === null ? (
            <Skeleton className="h-8 w-40" />
          ) : (
            <select
              aria-label="Destination folder"
              defaultValue=""
              className="h-9 rounded-lg border border-border px-2"
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                act(
                  async () =>
                    moveAction([d.document.id], v === 'none' ? null : v).then((r) => ({
                      ok: r.ok,
                      message: r.message,
                    })),
                  () => setMoving(false),
                );
              }}
            >
              <option value="">Choose a folder…</option>
              <option value="none">No folder</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
          {folders?.length === 0 ? (
            <span className="text-xs text-slate-500">Create folders on the Documents page.</span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Related({
  d,
  pending,
  act,
  onOpenDocument,
}: {
  d: DocumentDetails;
  pending: boolean;
  act: Act;
  onOpenDocument: (id: string) => void;
}) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<{
    term: string;
    rows: {
      id: string;
      title: string;
      status: string;
      document_type: string;
      updated_at: string;
      owner: string;
    }[];
  } | null>(null);
  const t = term.trim();
  useEffect(() => {
    if (t.length < 2) return;
    const h = setTimeout(
      () =>
        void searchLinkableAction(d.document.id, t).then((r) =>
          setHits({ term: t, rows: r.ok ? r.data : [] }),
        ),
      250,
    );
    return () => clearTimeout(h);
  }, [t, d.document.id]);
  const rows =
    hits?.term === t
      ? hits.rows.filter((r) => !d.related.documents.some((x) => x.id === r.id))
      : [];
  const section = (title: string, icon: typeof User, children: ReactNode) => {
    const Icon = icon;
    return (
      <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
        <h4 className="flex items-center gap-2 font-display text-lg text-heading">
          <Icon className="size-5" aria-hidden />
          {title}
        </h4>
        <div className="mt-2 text-sm">{children}</div>
      </section>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-slate-500">
        Linking a record never gives anyone access to this document, and only records you can open
        are listed.
      </p>
      {section(
        `Contacts (${d.related.contacts.length})`,
        User,
        d.related.contacts.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {d.related.contacts.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2">
                <Link
                  href={`/app/contacts?open=${c.id}`}
                  className="font-semibold text-primary hover:underline"
                >
                  {c.name}
                </Link>
                <span className="text-slate-500">{c.email}</span>
                <span className="ml-auto text-xs">{c.roles.join(', ')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No saved contacts are linked to this document.</p>
        ),
      )}
      {section(
        `Template (${d.template ? 1 : 0})`,
        Layers,
        d.template ? (
          <p>
            <Link
              href={`/app/templates/${d.template.id}`}
              className="font-semibold text-primary hover:underline"
            >
              {d.template.name}
            </Link>
            {d.template.version ? (
              <span className="text-slate-500">
                {' '}
                · created from version {d.template.version}; later template edits do not change this
                document
              </span>
            ) : null}
          </p>
        ) : (
          <p>Not created from a template.</p>
        ),
      )}
      {section(
        `Organizations (${d.related.organizations.length})`,
        Building2,
        d.related.organizations.length ? (
          <ul className="flex flex-col gap-1">
            {d.related.organizations.map((o) => (
              <li key={o.id}>
                <Link
                  href="/app/contacts?tab=organizations"
                  className="font-semibold text-primary hover:underline"
                >
                  {o.name}
                </Link>{' '}
                <span className="text-slate-500">via {o.via}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No organizations through this document&apos;s contacts.</p>
        ),
      )}
      {section(
        `Other Documents (${d.related.documents.length})`,
        Link2,
        <>
          {d.related.documents.length ? (
            <ul className="flex flex-col divide-y divide-border">
              {d.related.documents.map((x) => (
                <li key={x.linkId} className="flex items-center gap-3 py-2">
                  <button
                    type="button"
                    className="font-semibold text-primary hover:underline"
                    onClick={() => onOpenDocument(x.id)}
                  >
                    {x.title}
                  </button>
                  <span className="text-xs text-slate-500">{x.status.replace(/_/g, ' ')}</span>
                  {d.canManage ? (
                    <button
                      type="button"
                      aria-label={`Remove link to ${x.title}`}
                      disabled={pending}
                      onClick={() => act(() => unlinkDocumentAction(x.linkId))}
                      className="ml-auto rounded p-1 hover:bg-cream"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p>No linked documents.</p>
          )}
          {d.canManage ? (
            <div className="mt-3">
              <label className="text-sm font-semibold text-heading">
                Link Existing Document
                <input
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder="Search your documents..."
                  className="mt-1 h-10 w-full rounded-lg border border-border px-3"
                />
              </label>
              {t.length >= 2 ? (
                <ul className="mt-1 flex flex-col gap-1">
                  {rows.length ? (
                    rows.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            act(
                              () => linkDocumentAction(d.document.id, r.id),
                              () => setTerm(''),
                            )
                          }
                          className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-left hover:bg-cream"
                        >
                          <span className="font-semibold text-heading">{r.title}</span>
                          <span className="text-xs text-slate-500">
                            {typeLabel(r.document_type)} · {r.status.replace(/_/g, ' ')} · {r.owner}{' '}
                            · {day(r.updated_at)}
                          </span>
                        </button>
                      </li>
                    ))
                  ) : (
                    <li className="text-xs text-slate-500">No matching documents.</li>
                  )}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>,
      )}
    </div>
  );
}

function Notes({ docId, onChanged }: { docId: string; onChanged: () => void }) {
  type Note = {
    id: string;
    body: string;
    author: string;
    mine: boolean;
    createdAt: string;
    updatedAt: string;
  };
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [edit, setEdit] = useState<{ id: string; body: string } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    void documentNotesAction(docId).then(
      (r) => live && (r.ok ? setNotes(r.data) : setError(r.message)),
    );
    return () => {
      live = false;
    };
  }, [docId, nonce]);
  const run = (fn: () => Promise<DetailsResult<unknown>>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.message);
      setError(null);
      after?.();
      setNonce((n) => n + 1);
      onChanged();
    });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-slate-500">
        Notes are internal. They are visible to people who can open this document, never to signers,
        and never written into the PDF.
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            () => addDocumentNoteAction(docId, draft),
            () => setDraft(''),
          );
        }}
      >
        <label htmlFor="doc-note" className="text-sm font-semibold text-heading">
          Add Note
        </label>
        <textarea
          id="doc-note"
          rows={3}
          maxLength={4000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="rounded-lg border border-border p-2 text-sm"
        />
        <Button type="submit" size="sm" className="self-end" disabled={pending || !draft.trim()}>
          Add Note
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      ) : null}
      {!notes ? (
        <Skeleton className="h-24" />
      ) : notes.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm">
          No notes have been added.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {notes.map((n) => (
            <li key={n.id} className="rounded-xl border border-border p-3 text-sm">
              {edit?.id === n.id ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      () => updateDocumentNoteAction(n.id, edit.body),
                      () => setEdit(null),
                    );
                  }}
                >
                  <textarea
                    aria-label="Edit note"
                    rows={3}
                    value={edit.body}
                    onChange={(e) => setEdit({ id: n.id, body: e.target.value })}
                    className="rounded-lg border border-border p-2"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(null)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={pending}>
                      Save
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="whitespace-pre-wrap text-heading">{n.body}</p>
                  <div className="mt-2 flex items-center gap-3 text-xs text-slate-500">
                    <span>
                      {n.author} · {dtFmt.format(new Date(n.createdAt))}
                      {n.updatedAt !== n.createdAt ? ' (edited)' : ''}
                    </span>
                    {n.mine ? (
                      <>
                        <button
                          type="button"
                          className="font-semibold text-primary"
                          onClick={() => setEdit({ id: n.id, body: n.body })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="font-semibold text-error"
                          onClick={() => {
                            if (window.confirm('Delete this note?'))
                              run(() => deleteDocumentNoteAction(n.id));
                          }}
                        >
                          Delete
                        </button>
                      </>
                    ) : null}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
