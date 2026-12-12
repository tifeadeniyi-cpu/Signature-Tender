'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Expand,
  FileText,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Signature,
  SquareCheck,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  UserRound,
} from 'lucide-react';
import { PdfPageView, usePdf } from '@/app/sign/[token]/workspace/pdf';
import {
  SignatureStudio,
  type Adopted,
  type Font,
  type PurchasedDesign,
} from '@/app/sign/[token]/workspace/studio';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { continueToReviewAction, saveSelfSignDraftAction, savedDesignPngAction } from '../actions';

export type FieldType = 'signature' | 'initials' | 'date_signed' | 'name' | 'text' | 'checkbox';
export interface WField {
  key: string;
  type: FieldType;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  label: string | null;
  value: string | null;
  needsReview?: boolean;
}
export interface WMark {
  method: 'typed' | 'drawn' | 'uploaded' | 'saved';
  pngBase64: string;
  typedText?: string | null;
  font?: string | null;
  ink?: string | null;
  designId?: string | null;
}

const TOOLS: { type: FieldType; label: string; Icon: typeof Type; w: number; h: number }[] = [
  { type: 'signature', label: 'Signature', Icon: Signature, w: 0.3, h: 0.08 },
  { type: 'initials', label: 'Initials', Icon: Type, w: 0.1, h: 0.05 },
  { type: 'date_signed', label: 'Date', Icon: CalendarDays, w: 0.18, h: 0.035 },
  { type: 'name', label: 'Name', Icon: UserRound, w: 0.24, h: 0.035 },
  { type: 'text', label: 'Text', Icon: TextCursorInput, w: 0.24, h: 0.035 },
  { type: 'checkbox', label: 'Checkmark', Icon: SquareCheck, w: 0.03, h: 0.023 },
];
const toolOf = (t: FieldType) => TOOLS.find((x) => x.type === t)!;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const round = (v: number) => Math.round(v * 10000) / 10000;
const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : String(Math.random());

type Save = 'saved' | 'saving' | 'dirty' | 'error' | 'conflict';

export function SignatureWorkspace({
  documentId,
  filename,
  pageCount,
  sizeLabel,
  name,
  fonts,
  purchased,
  initial,
}: {
  documentId: string;
  filename: string;
  pageCount: number;
  sizeLabel: string;
  name: string;
  fonts: Font[];
  purchased: Record<'signature' | 'initials', PurchasedDesign[]>;
  initial: { revision: number; fields: WField[]; signature: WMark | null; initials: WMark | null };
}) {
  const { pdf, sizes, error: pdfError, retry } = usePdf(`/api/documents/${documentId}/file`);
  const [fields, setFields] = useState<WField[]>(initial.fields);
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);
  const [marks, setMarks] = useState<{ signature: WMark | null; initials: WMark | null }>({
    signature: initial.signature,
    initials: initial.initials,
  });
  const [past, setPast] = useState<WField[][]>([]);
  const [future, setFuture] = useState<WField[][]>([]);
  const [tool, setTool] = useState<FieldType | null>('signature');
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);
  const [panelKind, setPanelKind] = useState<'signature' | 'initials'>('signature');
  const [save, setSave] = useState<Save>('saved');
  const [message, setMessage] = useState<string | null>(null);
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [continuing, startContinue] = useTransition();
  const revision = useRef(initial.revision);
  const pending = useRef<{ fields?: WField[]; signature?: WMark | null; initials?: WMark | null }>(
    {},
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const [viewerWidth, setViewerWidth] = useState(720);
  const drag = useRef<{
    key: string;
    mode: 'move' | 'resize';
    sx: number;
    sy: number;
    orig: WField;
    rect: DOMRect;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    const el = viewer.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setViewerWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- autosave (debounced; only confirmed saves show "All changes saved") ----
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (inFlight.current) await inFlight.current;
    const body = pending.current;
    if (!Object.keys(body).length) return true;
    pending.current = {};
    setSave('saving');
    const p = (async () => {
      const r = await saveSelfSignDraftAction(documentId, { revision: revision.current, ...body });
      if (r.ok) {
        revision.current = r.revision;
        setSave(Object.keys(pending.current).length ? 'dirty' : 'saved');
        return true;
      }
      pending.current = { ...body, ...pending.current };
      setSave(r.conflict ? 'conflict' : 'error');
      setMessage(r.message);
      return false;
    })();
    inFlight.current = p;
    const ok = await p;
    inFlight.current = null;
    return ok;
  }, [documentId]);

  const queue = useCallback(
    (part: typeof pending.current) => {
      pending.current = { ...pending.current, ...part };
      setSave('dirty');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 800);
    },
    [flush],
  );

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const commit = useCallback(
    (next: WField[], record = true) => {
      if (record) {
        setPast((p) => [...p.slice(-49), fields]);
        setFuture([]);
      }
      setFields(next);
      queue({ fields: next });
    },
    [fields, queue],
  );

  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [fields, ...f]);
    setFields(prev);
    queue({ fields: prev });
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, fields]);
    setFields(next);
    queue({ fields: next });
  };

  // ---- placement ----
  function place(type: FieldType, px: number, py: number) {
    const t = toolOf(type);
    const f: WField = {
      key: newKey(),
      type,
      page,
      x: round(clamp(px - t.w / 2, 0, 1 - t.w)),
      y: round(clamp(py - t.h / 2, 0, 1 - t.h)),
      width: t.w,
      height: t.h,
      required: type !== 'checkbox',
      label: type === 'text' ? 'Text' : null,
      value: type === 'name' ? name : type === 'checkbox' ? 'true' : null,
    };
    commit([...fields, f]);
    setSelected(f.key);
    if (type === 'signature' || type === 'initials') setPanelKind(type);
  }
  const update = (key: string, patch: Partial<WField>, record = true) =>
    commit(
      fields.map((f) => (f.key === key ? { ...f, ...patch, needsReview: false } : f)),
      record,
    );
  const remove = (key: string) => {
    commit(fields.filter((f) => f.key !== key));
    setSelected(null);
  };

  function onPagePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!tool || e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    place(tool, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  }
  function startDrag(e: React.PointerEvent, f: WField, mode: 'move' | 'resize') {
    e.stopPropagation();
    const pageEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-pdf-page]');
    if (!pageEl) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelected(f.key);
    drag.current = {
      key: f.key,
      mode,
      sx: e.clientX,
      sy: e.clientY,
      orig: f,
      rect: pageEl.getBoundingClientRect(),
      moved: false,
    };
  }
  function onDragMove(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / d.rect.width;
    const dy = (e.clientY - d.sy) / d.rect.height;
    if (!d.moved && Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) < 3) return;
    if (!d.moved) setPast((p) => [...p.slice(-49), fields]);
    d.moved = true;
    const o = d.orig;
    const patch =
      d.mode === 'move'
        ? { x: round(clamp(o.x + dx, 0, 1 - o.width)), y: round(clamp(o.y + dy, 0, 1 - o.height)) }
        : {
            width: round(clamp(o.width + dx, 0.02, 1 - o.x)),
            height: round(clamp(o.height + dy, 0.015, 1 - o.y)),
          };
    setFields((all) =>
      all.map((f) => (f.key === d.key ? { ...f, ...patch, needsReview: false } : f)),
    );
  }
  function onDragEnd() {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) {
      setFuture([]);
      queue({ fields: fieldsRef.current });
    }
  }
  function onFieldKey(e: React.KeyboardEvent, f: WField) {
    const step = e.shiftKey ? 0.02 : 0.005;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(f.key);
    } else if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key]!;
      update(f.key, {
        x: round(clamp(f.x + dx, 0, 1 - f.width)),
        y: round(clamp(f.y + dy, 0, 1 - f.height)),
      });
    }
  }

  // ---- signature appearance ----
  const markData = (m: WMark | null) => (m ? `data:image/png;base64,${m.pngBase64}` : null);
  async function adopt(kind: 'signature' | 'initials', a: Adopted | { designId: string }) {
    setStudioError(null);
    let mark: WMark;
    if ('designId' in a) {
      setStudioBusy(true);
      const r = await savedDesignPngAction(a.designId, kind);
      setStudioBusy(false);
      if (!r.ok) return setStudioError(r.message);
      mark = { method: 'saved', pngBase64: r.pngBase64, designId: a.designId };
    } else {
      mark = {
        method: a.method,
        pngBase64: a.pngBase64,
        typedText: a.typedText ?? null,
        font: a.font ?? null,
      };
    }
    setMarks((m) => ({ ...m, [kind]: mark }));
    queue({ [kind]: mark });
  }

  const sel = fields.find((f) => f.key === selected) ?? null;
  const box = sizes[page - 1];
  const scale = box ? (fit ? Math.max(0.3, (viewerWidth - 32) / box.width) : zoom) : 1;
  const counts = useMemo(() => {
    const c: Partial<Record<FieldType, number>> = {};
    for (const f of fields) c[f.type] = (c[f.type] ?? 0) + 1;
    return c;
  }, [fields]);
  const needSig = Boolean(counts.signature) && !marks.signature;
  const needInit = Boolean(counts.initials) && !marks.initials;

  async function goNext() {
    setMessage(null);
    if (!counts.signature) return setMessage('Place at least one signature field on the document.');
    if (needSig) return setMessage('Create your signature in the panel, then continue.');
    if (needInit) return setMessage('Create your initials in the panel, then continue.');
    if (!(await flush())) return;
    startContinue(async () => {
      const r = await continueToReviewAction(documentId, revision.current);
      if (r && !r.ok) {
        setMessage(r.message);
        if (r.conflict) setSave('conflict');
      }
    });
  }

  const statusText =
    save === 'saving'
      ? 'Saving…'
      : save === 'dirty'
        ? 'Unsaved changes'
        : save === 'error'
          ? 'Save failed'
          : save === 'conflict'
            ? 'Changed in another window'
            : 'All changes saved';

  return (
    <div className="flex flex-col gap-4" data-testid="self-sign-workspace">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-white px-4 py-3 shadow-card">
        <div className="flex items-center gap-3">
          <FileText className="size-6 text-primary" aria-hidden />
          <div>
            <p className="font-semibold text-heading">{filename}</p>
            <p className="text-xs">
              PDF · {pageCount} page{pageCount === 1 ? '' : 's'} · {sizeLabel}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span
            role="status"
            aria-live="polite"
            className={cn(
              'text-xs',
              save === 'error' || save === 'conflict' ? 'text-error' : 'text-slate-text',
            )}
          >
            {statusText}
          </span>
          {save === 'error' ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => void flush()}>
              Retry save
            </Button>
          ) : save === 'conflict' ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => location.reload()}>
              Reload
            </Button>
          ) : null}
          <Link
            href={`/app/sign/self/${documentId}/upload`}
            className="text-sm font-semibold text-primary underline"
          >
            Replace File
          </Link>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div
            role="toolbar"
            aria-label="Fields and view"
            className="flex flex-wrap items-center gap-1 rounded-2xl border border-border bg-white p-2 shadow-card"
          >
            {TOOLS.map((t) => (
              <button
                key={t.type}
                type="button"
                aria-pressed={tool === t.type}
                onClick={() => setTool(tool === t.type ? null : t.type)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold',
                  tool === t.type ? 'bg-navy text-white' : 'text-heading hover:bg-slate-100',
                )}
              >
                <t.Icon className="size-4" aria-hidden /> {t.label}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={tool === null}
              onClick={() => setTool(null)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold',
                tool === null ? 'bg-navy text-white' : 'text-heading hover:bg-slate-100',
              )}
            >
              <MousePointer2 className="size-4" aria-hidden /> Select/Move
            </button>
            <span className="mx-1 h-6 w-px bg-border" aria-hidden />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={undo}
              disabled={!past.length}
              aria-label="Undo"
            >
              <Undo2 className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={redo}
              disabled={!future.length}
              aria-label="Redo"
            >
              <Redo2 className="size-4" aria-hidden />
            </Button>
            <span className="mx-1 h-6 w-px bg-border" aria-hidden />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Zoom out"
              onClick={() => {
                setFit(false);
                setZoom((z) => Math.max(0.5, Math.round(((fit ? scale : z) - 0.25) * 4) / 4));
              }}
            >
              <Minus className="size-4" aria-hidden />
            </Button>
            <span className="w-12 text-center text-xs tabular-nums">
              {Math.round(scale * 100)}%
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Zoom in"
              onClick={() => {
                setFit(false);
                setZoom((z) => Math.min(3, Math.round(((fit ? scale : z) + 0.25) * 4) / 4));
              }}
            >
              <Plus className="size-4" aria-hidden />
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setFit(true)}>
              Fit to width
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Full screen"
              onClick={() =>
                void viewer.current?.parentElement?.requestFullscreen?.().catch(() => {})
              }
            >
              <Expand className="size-4" aria-hidden />
            </Button>
          </div>
          {tool ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-text">
              Click the page to place a {toolOf(tool).label.toLowerCase()} field, or
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => place(tool, 0.5, 0.5)}
              >
                Place on page {page}
              </Button>
            </p>
          ) : null}

          <div className="flex min-w-0 gap-3">
            <nav
              aria-label="Pages"
              className="hidden max-h-[75vh] w-28 shrink-0 flex-col gap-2 overflow-y-auto md:flex"
            >
              {pdf
                ? sizes.map((b, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-current={page === i + 1 ? 'page' : undefined}
                      onClick={() => setPage(i + 1)}
                      className={cn(
                        'rounded-lg border-2 p-1',
                        page === i + 1 ? 'border-gold' : 'border-transparent',
                      )}
                    >
                      <PdfPageView
                        pdf={pdf}
                        pageNumber={i + 1}
                        box={b}
                        scale={96 / b.width}
                        thumbnail
                      />
                      <span className="mt-1 block text-xs">Page {i + 1}</span>
                    </button>
                  ))
                : null}
            </nav>
            <div
              ref={viewer}
              className="flex min-w-0 flex-1 justify-center overflow-auto rounded-2xl bg-slate-100 p-4"
              style={{ maxHeight: '75vh' }}
              onPointerMove={onDragMove}
              onPointerUp={onDragEnd}
              onPointerCancel={onDragEnd}
            >
              {pdfError ? (
                <div className="flex flex-col items-center gap-2">
                  <Alert tone="error">{pdfError}</Alert>
                  <Button type="button" variant="secondary" onClick={retry}>
                    Try again
                  </Button>
                </div>
              ) : pdf && box ? (
                <PdfPageView key={page} pdf={pdf} pageNumber={page} box={box} scale={scale}>
                  <div
                    className={cn('absolute inset-0', tool ? 'cursor-crosshair' : 'cursor-default')}
                    onPointerDown={onPagePointerDown}
                    data-testid="page-surface"
                  >
                    {fields
                      .filter((f) => f.page === page)
                      .map((f) => {
                        const img =
                          f.type === 'signature'
                            ? markData(marks.signature)
                            : f.type === 'initials'
                              ? markData(marks.initials)
                              : null;
                        const isSel = selected === f.key;
                        return (
                          <div
                            key={f.key}
                            role="button"
                            tabIndex={0}
                            aria-label={`${toolOf(f.type).label} field on page ${f.page}${f.required ? ', required' : ''}${f.needsReview ? ', check placement' : ''}`}
                            aria-pressed={isSel}
                            onPointerDown={(e) => startDrag(e, f, 'move')}
                            onFocus={() => setSelected(f.key)}
                            onKeyDown={(e) => onFieldKey(e, f)}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelected(f.key);
                              if (f.type === 'signature' || f.type === 'initials')
                                setPanelKind(f.type);
                            }}
                            className={cn(
                              'absolute flex touch-none select-none items-center justify-center overflow-hidden rounded border-2 text-[10px] font-semibold',
                              isSel
                                ? 'border-blue-700 bg-blue-50/70'
                                : 'border-gold bg-soft-gold/40',
                              f.needsReview && 'border-amber-500 border-dashed',
                            )}
                            style={{
                              left: `${f.x * 100}%`,
                              top: `${f.y * 100}%`,
                              width: `${f.width * 100}%`,
                              height: `${f.height * 100}%`,
                            }}
                          >
                            {img ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={img}
                                alt=""
                                className="size-full object-contain"
                                draggable={false}
                              />
                            ) : f.type === 'checkbox' ? (
                              <span aria-hidden>{f.value === 'true' ? '✓' : ''}</span>
                            ) : f.type === 'date_signed' ? (
                              <span className="text-slate-text">Date signed</span>
                            ) : f.type === 'text' || f.type === 'name' ? (
                              <span className="truncate px-1 text-heading">
                                {f.value || f.label || toolOf(f.type).label}
                              </span>
                            ) : (
                              <span className="text-slate-text">{toolOf(f.type).label}</span>
                            )}
                            {isSel ? (
                              <span
                                aria-hidden
                                onPointerDown={(e) => startDrag(e, f, 'resize')}
                                className="absolute bottom-0 right-0 size-3 cursor-se-resize bg-blue-700"
                              />
                            ) : null}
                          </div>
                        );
                      })}
                  </div>
                </PdfPageView>
              ) : (
                <div className="h-[60vh] w-full max-w-2xl animate-pulse rounded bg-white" />
              )}
            </div>
          </div>
          <div className="flex items-center justify-center gap-3 text-sm">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <span>
              Page {page} of {sizes.length || pageCount}
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={page >= (sizes.length || pageCount)}
              onClick={() => setPage((p) => p + 1)}
              aria-label="Next page"
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>

        <aside className="flex flex-col gap-4" aria-label="Signature and field details">
          <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
            <h2 className="font-display text-xl text-heading">Add Your Signature</h2>
            <div role="tablist" aria-label="Mark" className="mt-2 flex gap-1">
              {(['signature', 'initials'] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  type="button"
                  aria-selected={panelKind === k}
                  onClick={() => setPanelKind(k)}
                  className={cn(
                    'rounded-lg px-3 py-1.5 text-sm font-semibold',
                    panelKind === k ? 'bg-navy text-white' : 'bg-slate-100 text-heading',
                  )}
                >
                  {k === 'signature' ? 'Signature' : 'Initials'}
                  {marks[k] ? ' ✓' : ''}
                </button>
              ))}
            </div>
            <div className="mt-3">
              <SignatureStudio
                variant="prepare"
                key={`${panelKind}-${marks[panelKind]?.pngBase64.length ?? 0}`}
                kind={panelKind}
                name={name}
                fonts={fonts}
                adopted={
                  marks[panelKind]
                    ? { id: `${panelKind}-mark`, dataUrl: markData(marks[panelKind])! }
                    : undefined
                }
                activeField={sel && sel.type === panelKind ? { id: sel.key, applied: true } : null}
                unappliedCount={0}
                onAdopt={(a) => void adopt(panelKind, a)}
                purchased={purchased[panelKind] ?? []}
                onApply={() => {}}
                busy={studioBusy}
                error={studioError}
                autoAdvance={false}
                onAutoAdvance={() => {}}
              />
            </div>
            <p className="mt-3 text-xs text-slate-text">
              Your {panelKind} appears in every {panelKind} field. Nothing is signed until you
              confirm on Review &amp; Sign.
            </p>
          </section>

          {sel ? (
            <section
              className="rounded-2xl border border-border bg-white p-4 shadow-card"
              aria-labelledby="field-title"
            >
              <div className="flex items-center justify-between">
                <h2 id="field-title" className="font-semibold text-heading">
                  {toolOf(sel.type).label} field · page {sel.page}
                </h2>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => remove(sel.key)}
                  aria-label="Delete field"
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
              {sel.type === 'text' || sel.type === 'name' ? (
                <>
                  <label className="mt-2 flex flex-col gap-1 text-sm">
                    <span>Label</span>
                    <input
                      value={sel.label ?? ''}
                      maxLength={120}
                      onChange={(e) => update(sel.key, { label: e.target.value || null }, false)}
                      className="rounded-lg border border-border px-2 py-1"
                    />
                  </label>
                  <label className="mt-2 flex flex-col gap-1 text-sm">
                    <span>Value</span>
                    <input
                      value={sel.value ?? ''}
                      maxLength={500}
                      onChange={(e) => update(sel.key, { value: e.target.value }, false)}
                      className="rounded-lg border border-border px-2 py-1"
                    />
                  </label>
                </>
              ) : sel.type === 'checkbox' ? (
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={sel.value === 'true'}
                    onChange={(e) =>
                      update(sel.key, { value: e.target.checked ? 'true' : 'false' })
                    }
                  />
                  Checked
                </label>
              ) : sel.type === 'date_signed' ? (
                <p className="mt-2 text-sm">
                  Filled with the date you sign, from the signing record.
                </p>
              ) : null}
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={sel.required}
                  onChange={(e) => update(sel.key, { required: e.target.checked })}
                />
                Required
              </label>
              <p className="mt-2 text-xs text-slate-text">
                Drag to move, drag the corner to resize, or use the arrow keys. Delete removes it.
              </p>
            </section>
          ) : null}

          <section className="rounded-2xl border border-border bg-white p-4 text-sm shadow-card">
            <h2 className="font-semibold text-heading">Fields on this document</h2>
            <ul className="mt-2 flex flex-col gap-1">
              {TOOLS.filter((t) => counts[t.type]).map((t) => (
                <li key={t.type} className="flex justify-between">
                  <span>{t.label}</span>
                  <span className="tabular-nums">{counts[t.type]}</span>
                </li>
              ))}
              {!fields.length ? (
                <li className="text-slate-text">
                  No fields yet. Choose Signature and click the page.
                </li>
              ) : null}
            </ul>
          </section>
        </aside>
      </div>

      {message ? <Alert tone="error">{message}</Alert> : null}
      <div className="flex justify-between">
        <Link href={`/app/sign/self/${documentId}/upload`} className={buttonClass('secondary')}>
          Back
        </Link>
        <Button type="button" variant="gold" loading={continuing} onClick={() => void goNext()}>
          Continue
        </Button>
      </div>
    </div>
  );
}
