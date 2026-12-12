'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  GripVertical,
  Redo2,
  RotateCcw,
  RotateCw,
  Signature,
  Trash2,
  Undo2,
  UploadCloud,
  X,
  Save,
  Undo,
} from 'lucide-react';
import { sendUpload } from '@/lib/upload-client';
import type { ToolSessionView } from '@/lib/document-tools';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/feedback';
import { PdfPages } from '@/components/documents/pdf-pages';
import { cn } from '@/lib/cn';
import { PageThumb, usePdf } from './pdf-thumbs';
import {
  NeedCredits,
  NeedCreditsError,
  ToolCost,
  newRunId,
  postRun,
  useToolQuote,
  type Payment,
} from './tool-billing';
import { NextTools } from './next-tools';

export type Tool = 'merge' | 'split' | 'organize' | 'compress';
type Mode = 'reorder' | 'rotate' | 'delete' | 'extract' | 'page_numbers' | undefined;
type Rot = 0 | 90 | 180 | 270;
interface PageItem {
  page: number;
  rotate: Rot;
  deleted: boolean;
}
interface Compression {
  originalBytes: number;
  outputBytes: number;
  reductionPercent: number;
  noGain: boolean;
  qualityWarning: string | null;
}
export interface DocOption {
  id: string;
  title: string;
}

const COPY: Record<Tool, { title: string; intro: string; apply: string }> = {
  merge: {
    title: 'Merge PDF',
    intro: 'Add two or more PDFs, put them in order, then merge them into one file.',
    apply: 'Merge PDFs',
  },
  split: {
    title: 'Split PDF',
    intro: 'Split by page ranges, into single pages, or pull out the pages you select.',
    apply: 'Split PDF',
  },
  organize: {
    title: 'Organize Pages',
    intro: 'Drag pages to reorder them, rotate or delete them, then apply your changes.',
    apply: 'Apply changes',
  },
  compress: {
    title: 'Compress PDF',
    intro: 'Make a PDF smaller. Text stays sharp; large photos can be reduced.',
    apply: 'Compress PDF',
  },
};

const MODE_HINT: Record<string, string> = {
  rotate: 'Select pages, then rotate them left or right. Or rotate every page at once.',
  delete:
    'Select the pages you do not need and delete them. You can restore pages until you apply.',
  extract: 'Select the pages you want, then choose “Extract selected” to make a new PDF.',
  reorder: 'Drag pages, or focus a page and press Alt + arrow keys to move it.',
};

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong. Please try again.');
  return body;
}

function pagesFrom(session: ToolSessionView | null): PageItem[] {
  const n = session?.inputs[0]?.pageCount ?? 0;
  const saved = (session?.draft as { pages?: PageItem[] } | undefined)?.pages;
  if (
    Array.isArray(saved) &&
    saved.length > 0 &&
    saved.every((p) => Number.isInteger(p.page) && p.page < n)
  )
    return saved;
  return Array.from({ length: n }, (_, page) => ({ page, rotate: 0 as Rot, deleted: false }));
}

export function ToolWorkspace({
  tool,
  mode,
  slug,
  name,
  initial,
  maxMb,
  documents,
  startDocumentId,
}: {
  tool: Tool;
  mode: Mode;
  slug: string;
  name: string;
  initial: ToolSessionView | null;
  maxMb: number;
  documents: DocOption[];
  startDocumentId: string | null;
}) {
  const router = useRouter();
  const [session, setSession] = useState<ToolSessionView | null>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [compression, setCompression] = useState<Compression | null>(null);
  const [view, setView] = useState<'edit' | 'result'>(initial?.output ? 'result' : 'edit');
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'idle'>('idle');
  const draft = (initial?.draft ?? {}) as Record<string, unknown>;
  // Split settings
  const [splitMode, setSplitMode] = useState<'ranges' | 'every' | 'every_n' | 'select'>(
    (draft.splitMode as 'ranges') ?? 'ranges',
  );
  const [ranges, setRanges] = useState<string>((draft.ranges as string) ?? '');
  const [everyN, setEveryN] = useState<number>((draft.n as number) ?? 2);
  // Compress settings
  const [level, setLevel] = useState<'low' | 'balanced' | 'high'>(
    (draft.level as 'balanced') ?? 'balanced',
  );
  // Organize / split-select pages
  const [pages, setPages] = useState<PageItem[]>(() => pagesFrom(initial));
  const [past, setPast] = useState<PageItem[][]>([]);
  const [future, setFuture] = useState<PageItem[][]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [lastClicked, setLastClicked] = useState<number | null>(null);
  const started = useRef(false);
  const [paymentChoice, setPayment] = useState<Payment | null>(null);
  const [needCredits, setNeedCredits] = useState(false);
  const { quote, refresh: refreshQuote } = useToolQuote(
    session?.id ?? null,
    `${session?.inputs.length ?? 0}:${session?.output?.operationId ?? ''}`,
  );
  const payment: Payment =
    paymentChoice ?? (quote && !quote.charged && quote.oneTimeCents ? 'pay_once' : 'credits');

  const first = session?.inputs[0] ?? null;
  const thumbSrc =
    session && first && (tool === 'organize' || tool === 'split')
      ? `/api/tools/sessions/${session.id}/inputs/${first.id}`
      : null;
  const { pdf, error: pdfError } = usePdf(thumbSrc);

  // Reset the page list when the file changes.
  const firstId = first?.id ?? null;
  const prevFirst = useRef(firstId);
  useEffect(() => {
    if (prevFirst.current !== firstId) {
      prevFirst.current = firstId;
      setPages(pagesFrom(session));
      setPast([]);
      setFuture([]);
      setSelected(new Set());
    }
  }, [firstId, session]);

  const ensureSession = useCallback(async (): Promise<ToolSessionView> => {
    if (session) return session;
    const s = await json<ToolSessionView>(
      await fetch('/api/tools/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool }),
      }),
    );
    setSession(s);
    // Update the address without a server round trip, so uploads in flight are not interrupted.
    window.history.replaceState(null, '', `/app/tools/${slug}?session=${s.id}`);
    return s;
  }, [session, tool, slug]);

  async function addFiles(files: File[]) {
    setError(null);
    const pdfs = files.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    if (pdfs.length < files.length) setError('Only PDF files can be added.');
    if (!pdfs.length) return;
    const tooBig = pdfs.find((f) => f.size > maxMb * 1024 * 1024);
    if (tooBig) return setError(`${tooBig.name} is larger than ${maxMb} MB.`);
    const list = tool === 'merge' ? pdfs : pdfs.slice(0, 1);
    try {
      let s = await ensureSession();
      for (const [i, f] of list.entries()) {
        setBusy(`Uploading ${list.length > 1 ? `${i + 1} of ${list.length}` : f.name}…`);
        s = await json<ToolSessionView>(
          await sendUpload(`/api/tools/sessions/${s.id}/inputs`, f, {}),
        );
        setSession(s);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed.');
    } finally {
      setBusy(null);
    }
  }

  async function addDocument(documentId: string) {
    if (!documentId) return;
    setError(null);
    setBusy('Copying document…');
    try {
      const s = await ensureSession();
      const next = await json<ToolSessionView>(
        await fetch(`/api/tools/sessions/${s.id}/inputs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ documentId }),
        }),
      );
      setSession(next);
      setNotice(
        'A copy of the document was added. The original, and any signed copy, stays unchanged.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the document.');
    } finally {
      setBusy(null);
    }
  }

  // Start from a document when opened with ?document=
  useEffect(() => {
    if (startDocumentId && !initial && !started.current) {
      started.current = true;
      void addDocument(startDocumentId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDocumentId]);

  async function removeFile(fileId: string) {
    if (!session) return;
    setBusy('Removing…');
    try {
      setSession(
        await json<ToolSessionView>(
          await fetch(`/api/tools/sessions/${session.id}/inputs/${fileId}`, { method: 'DELETE' }),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the file.');
    } finally {
      setBusy(null);
    }
  }

  async function moveFile(index: number, delta: number) {
    if (!session) return;
    const ids = session.inputs.map((f) => f.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    const optimistic = {
      ...session,
      inputs: ids.map((id) => session.inputs.find((f) => f.id === id)!),
    };
    setSession(optimistic);
    try {
      setSession(
        await json<ToolSessionView>(
          await fetch(`/api/tools/sessions/${session.id}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ order: ids }),
          }),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the order.');
    }
  }

  // Autosave tool settings (never the document itself).
  const draftPayload = useMemo(
    () =>
      tool === 'organize'
        ? { pages }
        : tool === 'split'
          ? { splitMode, ranges, n: everyN, selected: [...selected] }
          : tool === 'compress'
            ? { level }
            : {},
    [tool, pages, splitMode, ranges, everyN, selected, level],
  );
  const firstSave = useRef(true);
  useEffect(() => {
    if (!session?.id) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    setSaveState('saving');
    const t = setTimeout(() => {
      void fetch(`/api/tools/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ draft: { ...session.draft, ...draftPayload } }),
      })
        .then((r) => setSaveState(r.ok ? 'saved' : 'idle'))
        .catch(() => setSaveState('idle'));
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPayload, session?.id]);

  // ---------- organize editing with undo/redo ----------
  function commit(next: PageItem[]) {
    setPast((p) => [...p.slice(-49), pages]);
    setFuture([]);
    setPages(next);
  }
  function undo() {
    const prev = past.at(-1);
    if (!prev) return;
    setFuture((f) => [pages, ...f]);
    setPast((p) => p.slice(0, -1));
    setPages(prev);
  }
  function redo() {
    const next = future[0];
    if (!next) return;
    setPast((p) => [...p, pages]);
    setFuture((f) => f.slice(1));
    setPages(next);
  }
  function rotate(indexes: number[], by: 90 | -90) {
    const set = new Set(indexes);
    commit(
      pages.map((p, i) =>
        set.has(i) ? { ...p, rotate: ((((p.rotate + by) % 360) + 360) % 360) as Rot } : p,
      ),
    );
  }
  function setDeleted(indexes: number[], deleted: boolean) {
    const set = new Set(indexes);
    commit(pages.map((p, i) => (set.has(i) ? { ...p, deleted } : p)));
    setSelected(new Set());
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= pages.length || from === to) return;
    const next = [...pages];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    commit(next);
    setSelected(new Set([to]));
  }
  function moveSelectedTo(to: number) {
    const sel = [...selected].sort((a, b) => a - b);
    if (!sel.length) return;
    const moving = sel.map((i) => pages[i]!);
    const rest = pages.filter((_, i) => !selected.has(i));
    const before = sel.filter((i) => i < to).length;
    const at = Math.max(0, Math.min(rest.length, to - before));
    const next = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    commit(next);
    setSelected(new Set(moving.map((_, k) => at + k)));
  }
  function clickPage(i: number, e: React.MouseEvent | React.KeyboardEvent) {
    setSelected((cur) => {
      const next = new Set(e.metaKey || e.ctrlKey ? cur : []);
      if (e.shiftKey && lastClicked !== null) {
        const [a, b] = [Math.min(lastClicked, i), Math.max(lastClicked, i)];
        for (let k = a; k <= b; k++) next.add(k);
      } else if ((e.metaKey || e.ctrlKey) && cur.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
    setLastClicked(i);
  }
  const dragFrom = useRef<number | null>(null);

  // ---------- run ----------
  function runParams(extractOnly = false): unknown {
    if (tool === 'merge') return { order: session?.inputs.map((f) => f.id) };
    if (tool === 'compress') return { level };
    if (tool === 'split') {
      if (splitMode === 'select') return { mode: 'select', pages: [...selected] };
      if (splitMode === 'every_n') return { mode: 'every_n', n: everyN };
      if (splitMode === 'every') return { mode: 'every' };
      return { mode: 'ranges', ranges };
    }
    const kept = pages
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => !p.deleted && (!extractOnly || selected.has(i)));
    return { pages: kept.map(({ p }) => ({ page: p.page, rotate: p.rotate })) };
  }

  async function run(extractOnly = false) {
    if (!session) return;
    setError(null);
    setNotice(null);
    setBusy('Processing…');
    try {
      const res = await postRun<{ session: ToolSessionView; compression: Compression | null }>(
        session.id,
        runParams(extractOnly),
        payment,
        newRunId(),
      );
      setSession(res.session);
      setCompression(res.compression);
      setView('result');
      refreshQuote();
    } catch (e) {
      if (e instanceof NeedCreditsError) setNeedCredits(true);
      else setError(e instanceof Error ? e.message : 'Processing failed.');
    } finally {
      setBusy(null);
    }
  }

  async function save(send: boolean, part?: number) {
    if (!session) return;
    setError(null);
    setBusy(send ? 'Preparing for signature…' : 'Saving to Documents…');
    try {
      const res = await json<{ documentId: string; created: boolean }>(
        await fetch(`/api/tools/sessions/${session.id}/save`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(part === undefined ? {} : { part }),
        }),
      );
      router.push(
        send
          ? `/app/documents/${res.documentId}/prepare/signers`
          : `/app/documents/${res.documentId}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the document.');
      setBusy(null);
    }
  }

  async function startOver() {
    if (session && !confirmStartOver()) return;
    if (session)
      await fetch(`/api/tools/sessions/${session.id}`, { method: 'DELETE' }).catch(() => null);
    setSession(null);
    setPages([]);
    setCompression(null);
    setView('edit');
    window.history.replaceState(null, '', `/app/tools/${slug}`);
  }
  function confirmStartOver() {
    return window.confirm('Remove these files and start over? Saved documents are kept.');
  }

  const copy = COPY[tool];
  const hasFiles = Boolean(session?.inputs.length);
  const keptCount = pages.filter((p) => !p.deleted).length;
  const canRun =
    hasFiles &&
    !busy &&
    (tool === 'merge'
      ? (session?.inputs.length ?? 0) >= 2
      : tool === 'organize'
        ? keptCount > 0
        : tool === 'split'
          ? splitMode === 'select'
            ? selected.size > 0
            : splitMode === 'ranges'
              ? ranges.trim().length > 0
              : true
          : true);
  const output = session?.output ?? null;
  const parts = output?.parts ?? null;

  return (
    <div className="flex flex-col gap-4">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-white px-4 py-3 shadow-card">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/app/tools"
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="size-4" aria-hidden /> Document Tools
          </Link>
          <span className="text-slate-300" aria-hidden>
            /
          </span>
          <div className="min-w-0">
            <h1 className="truncate font-display text-xl leading-tight">{name}</h1>
            {session ? (
              <p className="truncate text-xs text-slate-500">
                {session.title} ·{' '}
                {saveState === 'saving'
                  ? 'Saving…'
                  : session.lastSavedAt || saveState === 'saved'
                    ? 'All changes saved'
                    : 'Not saved yet'}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tool === 'organize' && view === 'edit' ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={undo}
                disabled={!past.length}
                aria-label="Undo"
              >
                <Undo2 className="size-4" aria-hidden /> Undo
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={redo}
                disabled={!future.length}
                aria-label="Redo"
              >
                <Redo2 className="size-4" aria-hidden /> Redo
              </Button>
            </>
          ) : null}
          {output ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setView(view === 'result' ? 'edit' : 'result')}
              >
                {view === 'result' ? 'Back to editing' : 'View result'}
              </Button>
              <a
                href={`/api/tools/sessions/${session!.id}/output?${parts && parts.length > 1 ? 'zip=1' : 'download=1'}`}
                className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-white px-3 text-sm font-semibold text-heading hover:bg-blush"
              >
                <Download className="size-4" aria-hidden /> Download
              </a>
            </>
          ) : null}
          {session ? (
            <Button variant="ghost" size="sm" onClick={startOver}>
              Start over
            </Button>
          ) : null}
        </div>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert tone="info">{notice}</Alert> : null}
      {busy ? (
        <Alert tone="info">
          <span aria-live="polite">{busy}</span>
        </Alert>
      ) : null}

      {session ? (
        <NeedCredits
          open={needCredits}
          onClose={() => setNeedCredits(false)}
          quote={quote}
          sessionId={session.id}
          slug={slug}
        />
      ) : null}
      {view === 'result' && output && session ? (
        <ResultView
          session={session}
          tool={tool}
          compression={compression}
          busy={Boolean(busy)}
          onSave={save}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          {/* Left panel */}
          <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">
            <div>
              <h2 className="font-display text-lg">{copy.title}</h2>
              <p className="mt-1 text-sm">{mode ? MODE_HINT[mode] : copy.intro}</p>
            </div>

            {tool === 'split' && hasFiles ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-semibold text-heading">How to split</legend>
                {(
                  [
                    ['ranges', 'By page ranges'],
                    ['every', 'Every page as its own file'],
                    ['every_n', 'Every few pages'],
                    ['select', 'Extract selected pages'],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="split"
                      checked={splitMode === v}
                      onChange={() => setSplitMode(v)}
                    />
                    {l}
                  </label>
                ))}
                {splitMode === 'ranges' ? (
                  <label className="mt-2 flex flex-col gap-1 text-sm">
                    <span className="font-medium text-heading">Ranges</span>
                    <input
                      value={ranges}
                      onChange={(e) => setRanges(e.target.value)}
                      placeholder={`e.g. 1-3, 4, 5-${first?.pageCount ?? 'end'}`}
                      className="h-10 rounded-lg border border-border px-3"
                    />
                    <span className="text-xs text-slate-500">Each range becomes its own PDF.</span>
                  </label>
                ) : null}
                {splitMode === 'every_n' ? (
                  <label className="mt-2 flex items-center gap-2 text-sm">
                    Every
                    <input
                      type="number"
                      min={1}
                      max={first?.pageCount ?? 1000}
                      value={everyN}
                      onChange={(e) => setEveryN(Math.max(1, Number(e.target.value) || 1))}
                      className="h-10 w-20 rounded-lg border border-border px-2"
                    />
                    pages
                  </label>
                ) : null}
                {splitMode === 'select' ? (
                  <p className="text-xs text-slate-500">
                    Click pages to select them ({selected.size} selected). Shift-click selects a
                    run.
                  </p>
                ) : null}
              </fieldset>
            ) : null}

            {tool === 'compress' && hasFiles ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-semibold text-heading">
                  Compression level
                </legend>
                {(
                  [
                    ['low', 'Low compression', 'Higher quality. Rebuilds the file only.'],
                    ['balanced', 'Balanced', 'Re-encodes large photos. Recommended.'],
                    ['high', 'High compression', 'Smaller file. Photos lose detail.'],
                  ] as const
                ).map(([v, l, d]) => (
                  <label
                    key={v}
                    className={cn(
                      'flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm',
                      level === v ? 'border-gold bg-ivory' : 'border-border',
                    )}
                  >
                    <input
                      type="radio"
                      name="level"
                      className="mt-1"
                      checked={level === v}
                      onChange={() => setLevel(v)}
                    />
                    <span>
                      <span className="block font-medium text-heading">{l}</span>
                      <span className="text-xs text-slate-500">{d}</span>
                    </span>
                  </label>
                ))}
                <p className="text-xs text-slate-500">
                  Not every PDF gets smaller. If it would not shrink, you keep the original.
                </p>
              </fieldset>
            ) : null}

            {tool === 'organize' && hasFiles ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm font-semibold text-heading">
                  {selected.size ? `${selected.size} selected` : 'No pages selected'}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!selected.size}
                    onClick={() => rotate([...selected], -90)}
                  >
                    <RotateCcw className="size-4" aria-hidden /> Left
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!selected.size}
                    onClick={() => rotate([...selected], 90)}
                  >
                    <RotateCw className="size-4" aria-hidden /> Right
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      rotate(
                        pages.map((_, i) => i),
                        90,
                      )
                    }
                  >
                    Rotate all
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setSelected(new Set(pages.map((_, i) => i)))}
                  >
                    Select all
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!selected.size}
                    onClick={() => setDeleted([...selected], true)}
                  >
                    <Trash2 className="size-4" aria-hidden /> Delete
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!selected.size}
                    onClick={() => setDeleted([...selected], false)}
                  >
                    <Undo className="size-4" aria-hidden /> Restore
                  </Button>
                </div>
                <p className="text-xs text-slate-500">
                  {keptCount} of {pages.length} pages will be kept. Keys: Space selects, Alt +
                  arrows move, R rotates, Delete removes.
                </p>
              </div>
            ) : null}

            {tool === 'merge' && hasFiles ? (
              <p className="text-sm">
                {session!.inputs.length} files ·{' '}
                {session!.inputs.reduce((s, f) => s + f.pageCount, 0)} pages in total
              </p>
            ) : null}

            {hasFiles ? (
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <ToolCost quote={quote} payment={payment} onPayment={setPayment} />
                <Button
                  onClick={() => run(false)}
                  disabled={!canRun}
                  loading={busy === 'Processing…'}
                >
                  {copy.apply} <ArrowRight className="size-4" aria-hidden />
                </Button>
                {tool === 'organize' ? (
                  <Button
                    variant="secondary"
                    onClick={() => run(true)}
                    disabled={!selected.size || Boolean(busy)}
                  >
                    Extract selected ({selected.size})
                  </Button>
                ) : null}
                {tool === 'merge' && (session?.inputs.length ?? 0) < 2 ? (
                  <p className="text-xs text-slate-500">Add at least one more PDF.</p>
                ) : null}
                <p className="text-xs text-slate-500">
                  Your original files are never changed. Results are kept for 24 hours unless you
                  save them to Documents.
                </p>
              </div>
            ) : null}
          </aside>

          {/* Main workspace */}
          <section
            className="min-h-[420px] rounded-2xl border border-border bg-cream/50 p-4 sm:p-5"
            aria-label="Workspace"
          >
            {!hasFiles ? (
              <Dropzone
                multiple={tool === 'merge'}
                maxMb={maxMb}
                onFiles={addFiles}
                documents={documents}
                onDocument={addDocument}
                disabled={Boolean(busy)}
              />
            ) : tool === 'merge' || tool === 'compress' ? (
              <div className="flex flex-col gap-3">
                <ol className="flex flex-col gap-2">
                  {session!.inputs.map((f, i) => (
                    <li
                      key={f.id}
                      className="flex items-center gap-3 rounded-xl border border-border bg-white p-3"
                    >
                      {tool === 'merge' ? (
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-gold">
                          {i + 1}
                        </span>
                      ) : (
                        <FileText className="size-5 text-primary" aria-hidden />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-heading">{f.name}</p>
                        <p className="text-xs text-slate-500">
                          {f.pageCount} page{f.pageCount === 1 ? '' : 's'} · {fmtBytes(f.sizeBytes)}
                          {f.sourceDocumentId ? ' · copy of a document' : ''}
                        </p>
                      </div>
                      {tool === 'merge' ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Move ${f.name} up`}
                            disabled={i === 0 || Boolean(busy)}
                            onClick={() => moveFile(i, -1)}
                          >
                            <ChevronLeft className="size-4 rotate-90" aria-hidden />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Move ${f.name} down`}
                            disabled={i === session!.inputs.length - 1 || Boolean(busy)}
                            onClick={() => moveFile(i, 1)}
                          >
                            <ChevronRight className="size-4 rotate-90" aria-hidden />
                          </Button>
                        </>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${f.name}`}
                        disabled={Boolean(busy)}
                        onClick={() => removeFile(f.id)}
                      >
                        <X className="size-4" aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ol>
                {tool === 'merge' ? (
                  <Dropzone
                    compact
                    multiple
                    maxMb={maxMb}
                    onFiles={addFiles}
                    documents={documents}
                    onDocument={addDocument}
                    disabled={Boolean(busy)}
                  />
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="truncate text-sm font-medium text-heading">
                    {first!.name} · {first!.pageCount} pages
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeFile(first!.id)}
                    disabled={Boolean(busy)}
                  >
                    Replace file
                  </Button>
                </div>
                {pdfError ? <Alert tone="error">{pdfError}</Alert> : null}
                {!pdf ? (
                  <p className="text-sm">Loading pages…</p>
                ) : tool === 'split' ? (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
                    {Array.from({ length: first!.pageCount }, (_, i) => {
                      const on = selected.has(i);
                      return (
                        <li key={i}>
                          <button
                            type="button"
                            onClick={(e) => (splitMode === 'select' ? clickPage(i, e) : undefined)}
                            aria-pressed={splitMode === 'select' ? on : undefined}
                            className={cn(
                              'flex w-full flex-col items-center gap-1 rounded-xl border-2 bg-white p-2',
                              on && splitMode === 'select' ? 'border-gold' : 'border-transparent',
                              splitMode === 'select' ? 'cursor-pointer' : 'cursor-default',
                            )}
                          >
                            <PageThumb pdf={pdf} page={i} label={`Page ${i + 1}`} width={120} />
                            <span className="text-xs">Page {i + 1}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <ul
                    className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3"
                    aria-label="Pages. Drag to reorder."
                  >
                    {pages.map((p, i) => {
                      const on = selected.has(i);
                      return (
                        <li
                          key={`${p.page}-${i}`}
                          draggable
                          onDragStart={(e) => {
                            dragFrom.current = i;
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            const from = dragFrom.current;
                            dragFrom.current = null;
                            if (from === null) return;
                            if (selected.has(from) && selected.size > 1) moveSelectedTo(i);
                            else move(from, i);
                          }}
                          className={cn(
                            'group relative flex flex-col items-center gap-1 rounded-xl border-2 bg-white p-2',
                            on ? 'border-gold' : 'border-transparent',
                            p.deleted && 'opacity-40',
                          )}
                        >
                          <button
                            type="button"
                            aria-pressed={on}
                            aria-label={`Page ${p.page + 1}${p.rotate ? `, rotated ${p.rotate} degrees` : ''}${p.deleted ? ', marked for deletion' : ''}, position ${i + 1}`}
                            onClick={(e) => clickPage(i, e)}
                            onKeyDown={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                clickPage(i, { ...e, metaKey: true } as React.KeyboardEvent);
                              } else if (
                                e.altKey &&
                                (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
                              ) {
                                e.preventDefault();
                                move(i, i - 1);
                                requestAnimationFrame(() =>
                                  (
                                    document.querySelector(
                                      `[data-page-pos="${i - 1}"]`,
                                    ) as HTMLElement | null
                                  )?.focus(),
                                );
                              } else if (
                                e.altKey &&
                                (e.key === 'ArrowRight' || e.key === 'ArrowDown')
                              ) {
                                e.preventDefault();
                                move(i, i + 1);
                                requestAnimationFrame(() =>
                                  (
                                    document.querySelector(
                                      `[data-page-pos="${i + 1}"]`,
                                    ) as HTMLElement | null
                                  )?.focus(),
                                );
                              } else if (e.key.toLowerCase() === 'r') {
                                rotate(selected.size ? [...selected] : [i], e.shiftKey ? -90 : 90);
                              } else if (e.key === 'Delete' || e.key === 'Backspace') {
                                setDeleted(selected.size ? [...selected] : [i], !p.deleted);
                              }
                            }}
                            data-page-pos={i}
                            className="cursor-grab rounded focus-visible:outline-2 focus-visible:outline-primary"
                          >
                            <PageThumb
                              pdf={pdf}
                              page={p.page}
                              rotate={p.rotate}
                              label={`Page ${p.page + 1}`}
                              width={128}
                            />
                          </button>
                          <div className="flex w-full items-center justify-between text-xs">
                            <span className="flex items-center gap-1">
                              <GripVertical className="size-3 text-slate-400" aria-hidden />
                              {p.page + 1}
                            </span>
                            <span className="flex gap-1">
                              <button
                                type="button"
                                aria-label={`Rotate page ${p.page + 1} left`}
                                className="rounded p-1 hover:bg-cream"
                                onClick={() => rotate([i], -90)}
                              >
                                <RotateCcw className="size-3.5" aria-hidden />
                              </button>
                              <button
                                type="button"
                                aria-label={`Rotate page ${p.page + 1} right`}
                                className="rounded p-1 hover:bg-cream"
                                onClick={() => rotate([i], 90)}
                              >
                                <RotateCw className="size-3.5" aria-hidden />
                              </button>
                              <button
                                type="button"
                                aria-label={
                                  p.deleted
                                    ? `Restore page ${p.page + 1}`
                                    : `Delete page ${p.page + 1}`
                                }
                                className="rounded p-1 hover:bg-cream"
                                onClick={() => setDeleted([i], !p.deleted)}
                              >
                                {p.deleted ? (
                                  <Undo className="size-3.5" aria-hidden />
                                ) : (
                                  <Trash2 className="size-3.5" aria-hidden />
                                )}
                              </button>
                            </span>
                          </div>
                          {p.deleted ? (
                            <span className="absolute top-2 left-2">
                              <Badge tone="error">Deleted</Badge>
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function ResultView({
  session,
  tool,
  compression,
  busy,
  onSave,
}: {
  session: ToolSessionView;
  tool: Tool;
  compression: Compression | null;
  busy: boolean;
  onSave: (send: boolean, part?: number) => void;
}) {
  const out = session.output!;
  const parts = out.parts;
  const [part, setPart] = useState(0);
  const src = `/api/tools/sessions/${session.id}/output${parts ? `?part=${part}` : ''}`;
  const lastRun = (session.draft as { lastRun?: { level?: string } }).lastRun;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="rounded-2xl border border-border bg-cream/50 p-4" aria-label="Preview">
        <div className="max-h-[75vh] overflow-auto">
          <PdfPages key={src} src={src} maxWidth={720} />
        </div>
      </section>
      <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">
        <div>
          <Badge tone="success">Ready</Badge>
          <h2 className="mt-2 font-display text-lg">Your PDF is ready</h2>
          <p className="mt-1 text-sm">
            {parts
              ? `${parts.length} files created.`
              : `${out.name} · ${out.pageCount} page${out.pageCount === 1 ? '' : 's'} · ${fmtBytes(out.sizeBytes)}`}
          </p>
        </div>

        {tool === 'compress' && compression ? (
          <div className="rounded-xl bg-ivory p-3 text-sm">
            <dl className="grid grid-cols-2 gap-y-1">
              <dt>Original</dt>
              <dd className="text-right font-medium">{fmtBytes(compression.originalBytes)}</dd>
              <dt>Result</dt>
              <dd className="text-right font-medium">
                {fmtBytes(compression.noGain ? compression.originalBytes : compression.outputBytes)}
              </dd>
              <dt>Reduction</dt>
              <dd className="text-right font-medium">
                {compression.noGain ? '0%' : `${compression.reductionPercent}%`}
              </dd>
            </dl>
            {compression.noGain ? (
              <p className="mt-2 text-xs">
                This PDF could not be made smaller at the {lastRun?.level ?? 'chosen'} level, so the
                original is kept unchanged. Try a higher level, or it may already be optimized.
              </p>
            ) : null}
            {compression.qualityWarning ? (
              <p className="mt-2 text-xs text-warning">{compression.qualityWarning}</p>
            ) : null}
          </div>
        ) : null}

        {parts ? (
          <ul className="flex max-h-72 flex-col divide-y divide-border overflow-auto rounded-xl border border-border">
            {parts.map((p, i) => (
              <li
                key={p.id}
                className={cn('flex items-center gap-2 p-2 text-sm', i === part && 'bg-ivory')}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left hover:underline"
                  onClick={() => setPart(i)}
                >
                  {p.name}
                </button>
                <a
                  href={`/api/tools/sessions/${session.id}/output?part=${i}&download=1`}
                  aria-label={`Download ${p.name}`}
                  className="rounded p-1 text-primary hover:bg-cream"
                >
                  <Download className="size-4" aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="flex flex-col gap-2">
          <a
            href={`/api/tools/sessions/${session.id}/output?${parts ? 'zip=1' : 'download=1'}`}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-heading hover:bg-blush"
          >
            <Download className="size-4" aria-hidden /> {parts ? 'Download all (.zip)' : 'Download'}
          </a>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onSave(false, parts ? part : undefined)}
          >
            <Save className="size-4" aria-hidden /> Save {parts ? 'this file ' : ''}to Documents
          </Button>
          <Button disabled={busy} onClick={() => onSave(true, parts ? part : undefined)}>
            <Signature className="size-4" aria-hidden /> Send for Signature
          </Button>
          <p className="text-xs text-slate-500">
            Saving creates a new, unsigned document. Sending uses the normal signing steps and your
            signing credits.
          </p>
        </div>
        <NextTools sessionId={session.id} current={session.slug} part={parts ? part : undefined} />
      </aside>
    </div>
  );
}

function Dropzone({
  multiple,
  maxMb,
  onFiles,
  documents,
  onDocument,
  disabled,
  compact = false,
}: {
  multiple: boolean;
  maxMb: number;
  onFiles: (files: File[]) => void;
  documents: DocOption[];
  onDocument: (id: string) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          if (!disabled) onFiles([...e.dataTransfer.files]);
        }}
        className={cn(
          'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed text-center transition-colors',
          compact ? 'px-4 py-5' : 'px-6 py-14',
          drag ? 'border-primary bg-primary-surface' : 'border-border bg-white',
        )}
      >
        {!compact ? <UploadCloud className="size-10 text-primary" aria-hidden /> : null}
        <p className="text-sm">
          {compact ? 'Add more PDFs' : multiple ? 'Drop PDF files here' : 'Drop a PDF here'}, or
        </p>
        <Button
          variant={compact ? 'secondary' : 'primary'}
          size={compact ? 'sm' : 'md'}
          onClick={() => input.current?.click()}
          disabled={disabled}
        >
          Choose {multiple ? 'files' : 'a file'}
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple={multiple}
          className="sr-only"
          onChange={(e) => {
            onFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {!compact ? (
          <p className="text-xs text-slate-500">
            PDF only, up to {maxMb} MB per file. Password-protected PDFs are not supported.
          </p>
        ) : null}
      </div>
      {documents.length ? (
        <label className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-3">
          <span className="font-medium text-heading">Or use one of your documents</span>
          <select
            className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-white px-3"
            defaultValue=""
            disabled={disabled}
            onChange={(e) => {
              onDocument(e.target.value);
              e.target.value = '';
            }}
          >
            <option value="">Choose a document…</option>
            {documents.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
