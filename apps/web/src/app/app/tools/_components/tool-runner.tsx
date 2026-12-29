'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Highlighter,
  ImagePlus,
  Minus,
  MousePointer2,
  PenLine,
  Save,
  Search,
  Signature,
  Square,
  SquareCheck,
  Trash2,
  Type,
  Undo2,
  UploadCloud,
  X,
} from 'lucide-react';
import { sendUpload } from '@/lib/upload-client';
import type { ToolSessionView } from '@/lib/document-tools';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/feedback';
import { PdfPages } from '@/components/documents/pdf-pages';
import { cn } from '@/lib/cn';
import { usePdf } from './pdf-thumbs';
import { PageCanvas, boxStyle, type Box } from './page-editor';
import {
  NeedCredits,
  NeedCreditsError,
  PayOnceButton,
  ToolCost,
  newRunId,
  postRun,
  useToolQuote,
  type Payment,
} from './tool-billing';
import { NextTools } from './next-tools';
import type { DocOption } from './tool-workspace';

export type RunnerTool =
  'create' | 'to_pdf' | 'from_pdf' | 'ocr' | 'edit' | 'protect' | 'watermark' | 'redact' | 'ai';

export interface RunnerDef {
  tool: RunnerTool;
  slug: string;
  name: string;
  description: string;
  mode?: string;
  aiAction?: string;
  accepts: ('pdf' | 'image' | 'office')[];
  multiple: boolean;
  beta: boolean;
}

const ACCEPT: Record<string, string> = {
  pdf: 'application/pdf,.pdf',
  image: 'image/png,image/jpeg,.png,.jpg,.jpeg',
  office: '.doc,.docx,.xls,.xlsx,.ppt,.pptx',
};
const ACCEPT_LABEL: Record<string, string> = {
  pdf: 'PDF',
  image: 'JPG or PNG',
  office: 'Word, Excel or PowerPoint',
};
const LANGS = [
  'English',
  'Spanish',
  'French',
  'Portuguese',
  'German',
  'Italian',
  'Dutch',
  'Arabic',
  'Chinese (Simplified)',
  'Japanese',
  'Korean',
  'Hindi',
  'Yoruba',
  'Igbo',
  'Hausa',
  'Swahili',
];

type EditKind =
  'select' | 'text' | 'rect' | 'ellipse' | 'line' | 'highlight' | 'ink' | 'check' | 'image';
type EditObj = Box & {
  id: string;
  type: Exclude<EditKind, 'select'>;
  text?: string;
  size?: number;
  color?: string;
  bold?: boolean;
  points?: [number, number][];
  imageBase64?: string;
};

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong. Please try again.');
  return body;
}
async function toBase64(f: File) {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000)
    s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
const uid = () => Math.random().toString(36).slice(2, 10);

export function ToolRunner({
  def,
  initial,
  maxMb,
  documents,
  startDocumentId,
  paidReturn,
}: {
  def: RunnerDef;
  initial: ToolSessionView | null;
  maxMb: number;
  documents: DocOption[];
  startDocumentId: string | null;
  paidReturn: boolean;
}) {
  const router = useRouter();
  const { tool } = def;
  const [session, setSession] = useState<ToolSessionView | null>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    paidReturn ? 'Payment confirmed. You can run the tool now.' : null,
  );
  const [view, setView] = useState<'edit' | 'result'>(initial?.output ? 'result' : 'edit');
  const [result, setResult] = useState<{ mock: boolean; text: string | null } | null>(
    initial?.output
      ? { mock: Boolean((initial.draft as { mock?: boolean }).mock), text: null }
      : null,
  );
  const [paymentChoice, setPayment] = useState<Payment | null>(null);
  const [needCredits, setNeedCredits] = useState(false);
  const started = useRef(false);

  // ----- settings -----
  const [pageSize, setPageSize] = useState<'letter' | 'a4' | 'fit'>('letter');
  const [orientation, setOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [margin, setMargin] = useState(36);
  const [fit, setFit] = useState<'contain' | 'cover' | 'actual'>('contain');
  const [format, setFormat] = useState<'docx' | 'xlsx' | 'pptx' | 'png' | 'jpeg' | 'txt'>('docx');
  const [dpi, setDpi] = useState(150);
  const [language, setLanguage] = useState('en-US');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [perm, setPerm] = useState({
    allowPrint: true,
    allowCopy: false,
    allowModify: false,
    allowAnnotate: false,
  });
  const [wm, setWm] = useState({
    kind: 'text' as 'text' | 'image',
    text: 'CONFIDENTIAL',
    size: 48,
    color: '#0D1B33',
    opacity: 0.25,
    rotation: -45,
    position: 'center',
    imageBase64: '' as string,
    imageWidth: 0.4,
  });
  const [pn, setPn] = useState({
    position: 'bottom_center',
    format: 'page_n_of_total',
    start: 1,
    size: 10,
  });
  const [scope, setScope] = useState<{ mode: 'all' | 'range'; range: string }>({
    mode: 'all',
    range: '',
  });
  const [consent, setConsent] = useState(false);
  const [question, setQuestion] = useState('');
  const [instructions, setInstructions] = useState('');
  const [tone, setTone] = useState<'clearer' | 'formal' | 'friendly' | 'concise'>('clearer');
  const [aiLang, setAiLang] = useState('Spanish');
  const [docType, setDocType] = useState('');
  // Edit / redact
  const [pageNo, setPageNo] = useState(1);
  const [kind, setKind] = useState<EditKind>('text');
  const [objects, setObjects] = useState<EditObj[]>([]);
  const [history, setHistory] = useState<EditObj[][]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [areas, setAreas] = useState<(Box & { id: string })[]>([]);
  const [terms, setTerms] = useState('');
  const [confirmRedact, setConfirmRedact] = useState(false);
  const pendingImage = useRef<string | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  const first = session?.inputs[0] ?? null;
  const locked = tool === 'protect' && first ? first.pageCount === 0 : false;
  const needsCanvas = tool === 'edit' || tool === 'redact';
  const { pdf } = usePdf(
    session && first && needsCanvas ? `/api/tools/sessions/${session.id}/inputs/${first.id}` : null,
  );

  const params = useMemo((): unknown => {
    const sc = scope.mode === 'all' ? { mode: 'all' } : { mode: 'range', range: scope.range };
    switch (tool) {
      case 'create':
      case 'to_pdf':
        return { page: { pageSize, orientation, margin, fit } };
      case 'from_pdf':
        return { format, dpi };
      case 'ocr':
        return { language };
      case 'protect':
        return locked ? { mode: 'unlock', password } : { mode: 'protect', password, ...perm };
      case 'watermark':
        return def.mode === 'page_numbers'
          ? { op: 'page_numbers', ...pn, scope: sc }
          : {
              op: 'watermark',
              ...wm,
              ...(wm.kind === 'text' ? { imageBase64: undefined } : {}),
              scope: sc,
            };
      case 'edit':
        return {
          objects: objects.map(({ id: _id, ...o }) => o),
        };
      case 'redact':
        return {
          areas: areas.map(({ id: _id, ...a }) => a),
          terms: terms
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          confirm: confirmRedact,
        };
      case 'ai':
        return {
          consent,
          ...(question ? { question } : {}),
          ...(instructions ? { instructions } : {}),
          ...(def.aiAction === 'rewrite' ? { tone } : {}),
          ...(def.aiAction === 'translate' ? { language: aiLang } : {}),
          ...(docType ? { documentType: docType } : {}),
        };
    }
  }, [
    tool,
    def,
    pageSize,
    orientation,
    margin,
    fit,
    format,
    dpi,
    language,
    locked,
    password,
    perm,
    wm,
    pn,
    scope,
    objects,
    areas,
    terms,
    confirmRedact,
    consent,
    question,
    instructions,
    tone,
    aiLang,
    docType,
  ]);

  const { quote, refresh: refreshQuote } = useToolQuote(
    session?.id ?? null,
    `${session?.inputs.length ?? 0}:${session?.output?.operationId ?? ''}:${tool === 'from_pdf' ? format : ''}`,
    tool === 'from_pdf' ? { format } : undefined,
  );
  const payment: Payment =
    paymentChoice ??
    (quote && (!quote.charged || quote.paidOnce) && quote.oneTimeCents ? 'pay_once' : 'credits');

  const ensureSession = useCallback(async (): Promise<ToolSessionView> => {
    if (session) return session;
    const s = await json<ToolSessionView>(
      await fetch('/api/tools/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: def.slug }),
      }),
    );
    setSession(s);
    window.history.replaceState(null, '', `/app/tools/${def.slug}?session=${s.id}`);
    return s;
  }, [session, def.slug]);

  async function addFiles(files: File[]) {
    setError(null);
    if (!files.length) return;
    const tooBig = files.find((f) => f.size > maxMb * 1024 * 1024);
    if (tooBig) return setError(`${tooBig.name} is larger than ${maxMb} MB.`);
    const list = def.multiple ? files : files.slice(0, 1);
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
      setSession(
        await json<ToolSessionView>(
          await fetch(`/api/tools/sessions/${s.id}/inputs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ documentId }),
          }),
        ),
      );
      setNotice(
        'A copy of the document was added. The original, and any signed copy, stays unchanged.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the document.');
    } finally {
      setBusy(null);
    }
  }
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
      setObjects([]);
      setAreas([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove the file.');
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    let s = session;
    if (!s && def.aiAction === 'generate') s = await ensureSession().catch(() => null);
    if (!s) return;
    setError(null);
    setNotice(null);
    setBusy(tool === 'ai' ? 'Analyzing…' : 'Processing…');
    try {
      const res = await postRun<{ session: ToolSessionView; mock: boolean; text: string | null }>(
        s.id,
        params,
        payment,
        newRunId(),
      );
      setSession(res.session);
      setResult({ mock: res.mock, text: res.text });
      setView('result');
      setPassword('');
      setPassword2('');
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
      const res = await json<{ documentId: string }>(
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
    if (session && !window.confirm('Remove these files and start over? Saved documents are kept.'))
      return;
    if (session)
      await fetch(`/api/tools/sessions/${session.id}`, { method: 'DELETE' }).catch(() => null);
    setSession(null);
    setObjects([]);
    setAreas([]);
    setResult(null);
    setView('edit');
    window.history.replaceState(null, '', `/app/tools/${def.slug}`);
  }

  async function findInText() {
    if (!session) return;
    const list = terms
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (!list.length) return;
    setBusy('Searching…');
    try {
      const r = await json<{ hits: Box[] }>(
        await fetch(`/api/tools/sessions/${session.id}/find`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ terms: list }),
        }),
      );
      setAreas((a) => [
        ...a,
        ...r.hits.map((h) => ({
          page: h.page,
          x: h.x,
          y: h.y,
          width: h.width,
          height: h.height,
          id: uid(),
        })),
      ]);
      setNotice(
        r.hits.length
          ? `Marked ${r.hits.length} match${r.hits.length === 1 ? '' : 'es'} for redaction. Review them on each page.`
          : 'No matches in the text. Scanned pages need areas drawn by hand.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Search failed.');
    } finally {
      setBusy(null);
    }
  }

  // ----- edit objects -----
  function commitObjects(next: EditObj[]) {
    setHistory((h) => [...h.slice(-49), objects]);
    setObjects(next);
  }
  function addObject(b: Omit<Box, 'page'>) {
    if (kind === 'select' || kind === 'ink') return;
    if (kind === 'image' && !pendingImage.current) {
      imageInput.current?.click();
      return;
    }
    const o: EditObj = {
      id: uid(),
      type: kind,
      page: pageNo,
      ...b,
      ...(kind === 'text'
        ? { text: 'Text', size: 12, color: '#0D1B33', height: Math.max(b.height, 0.03) }
        : {}),
      ...(kind === 'check' ? { width: 0.03, height: 0.03 * 0.77 } : {}),
      ...(kind === 'image' ? { imageBase64: pendingImage.current! } : {}),
    };
    commitObjects([...objects, o]);
    setSel(o.id);
  }
  const selected = objects.find((o) => o.id === sel) ?? null;
  function patchSelected(p: Partial<EditObj>) {
    if (!selected) return;
    setObjects(objects.map((o) => (o.id === selected.id ? { ...o, ...p } : o)));
  }

  const pageCount = first?.pageCount ?? 0;
  const hasFiles = Boolean(session?.inputs.length);
  const noInput = def.aiAction === 'generate';
  const pwOk = locked ? password.length > 0 : password.length >= 6 && password === password2;
  const canRun =
    !busy &&
    (noInput || hasFiles) &&
    quote?.providerMode !== 'unavailable' &&
    (tool !== 'protect' || pwOk) &&
    (tool !== 'edit' || objects.length > 0) &&
    (tool !== 'redact' || (areas.length > 0 && confirmRedact)) &&
    (tool !== 'ai' ||
      (consent &&
        (def.aiAction !== 'chat' || question.trim()) &&
        (def.aiAction !== 'generate' || instructions.trim()))) &&
    (def.aiAction !== 'compare' || (session?.inputs.length ?? 0) === 2) &&
    (tool !== 'watermark' ||
      def.mode === 'page_numbers' ||
      (wm.kind === 'text' ? wm.text.trim() : wm.imageBase64)) &&
    (payment !== 'pay_once' || quote?.paidOnce || quote?.charged);
  const payOnceRequired =
    payment === 'pay_once' &&
    quote?.oneTimeCents &&
    !quote.paidOnce &&
    quote.providerMode !== 'mock';

  const output = session?.output ?? null;
  const accept = def.accepts.map((a) => ACCEPT[a]).join(',') || ACCEPT.pdf!;
  const acceptText = (def.accepts.length ? def.accepts : ['pdf'])
    .map((a) => ACCEPT_LABEL[a])
    .join(', ');

  return (
    <div className="flex flex-col gap-4">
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
            <h1 className="flex items-center gap-2 truncate font-display text-xl leading-tight">
              {def.name} {def.beta ? <Badge tone="neutral">Beta</Badge> : null}
            </h1>
            {session ? <p className="truncate text-xs text-slate-500">{session.title}</p> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {output ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setView(view === 'result' ? 'edit' : 'result')}
            >
              {view === 'result' ? 'Back to settings' : 'View result'}
            </Button>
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
          slug={def.slug}
        />
      ) : null}

      {view === 'result' && output && session ? (
        <RunnerResult
          session={session}
          def={def}
          result={result}
          busy={Boolean(busy)}
          onSave={save}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">
            <div>
              <h2 className="font-display text-lg">{def.name}</h2>
              <p className="mt-1 text-sm">{def.description}</p>
            </div>

            {tool === 'create' || tool === 'to_pdf' ? (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-semibold text-heading">Page options</legend>
                <Select
                  label="Page size"
                  value={pageSize}
                  onChange={(v) => setPageSize(v as 'letter')}
                  options={[
                    ['letter', 'Letter'],
                    ['a4', 'A4'],
                    ['fit', 'Fit to image'],
                  ]}
                />
                <Select
                  label="Orientation"
                  value={orientation}
                  onChange={(v) => setOrientation(v as 'auto')}
                  options={[
                    ['auto', 'Automatic'],
                    ['portrait', 'Portrait'],
                    ['landscape', 'Landscape'],
                  ]}
                />
                <Select
                  label="Margins"
                  value={String(margin)}
                  onChange={(v) => setMargin(Number(v))}
                  options={[
                    ['0', 'None'],
                    ['18', 'Small'],
                    ['36', 'Medium'],
                    ['72', 'Large'],
                  ]}
                />
                <Select
                  label="Image fit"
                  value={fit}
                  onChange={(v) => setFit(v as 'contain')}
                  options={[
                    ['contain', 'Fit whole image'],
                    ['cover', 'Fill page'],
                    ['actual', 'Actual size'],
                  ]}
                />
                <p className="text-xs text-slate-500">
                  Page options apply to images. Office files keep their own layout.
                </p>
              </fieldset>
            ) : null}

            {tool === 'from_pdf' ? (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-semibold text-heading">Convert to</legend>
                {(
                  [
                    ['docx', 'Word (.docx)'],
                    ['xlsx', 'Excel (.xlsx)'],
                    ['pptx', 'PowerPoint (.pptx)'],
                    ['png', 'PNG images'],
                    ['jpeg', 'JPG images'],
                    ['txt', 'Plain text'],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="format"
                      checked={format === v}
                      onChange={() => setFormat(v)}
                    />{' '}
                    {l}
                  </label>
                ))}
                {format === 'png' || format === 'jpeg' ? (
                  <Select
                    label="Resolution"
                    value={String(dpi)}
                    onChange={(v) => setDpi(Number(v))}
                    options={[
                      ['72', '72 dpi (screen)'],
                      ['150', '150 dpi'],
                      ['300', '300 dpi (print)'],
                    ]}
                  />
                ) : null}
              </fieldset>
            ) : null}

            {tool === 'ocr' ? (
              <Select
                label="Document language"
                value={language}
                onChange={setLanguage}
                options={[
                  ['en-US', 'English'],
                  ['es-ES', 'Spanish'],
                  ['fr-FR', 'French'],
                  ['de-DE', 'German'],
                  ['pt-BR', 'Portuguese'],
                  ['it-IT', 'Italian'],
                  ['nl-NL', 'Dutch'],
                ]}
              />
            ) : null}

            {tool === 'protect' && hasFiles ? (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-semibold text-heading">
                  {locked ? 'Unlock this PDF' : 'Set a password'}
                </legend>
                <label className="flex flex-col gap-1">
                  <span>{locked ? 'Current password' : 'Password (at least 6 characters)'}</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="h-10 rounded-lg border border-border px-3"
                  />
                </label>
                {!locked ? (
                  <>
                    <label className="flex flex-col gap-1">
                      <span>Confirm password</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={password2}
                        onChange={(e) => setPassword2(e.target.value)}
                        className="h-10 rounded-lg border border-border px-3"
                      />
                    </label>
                    {password2 && password !== password2 ? (
                      <p className="text-xs text-error">The passwords do not match.</p>
                    ) : null}
                    <p className="mt-1 font-medium text-heading">Allow people who open it to:</p>
                    {(
                      [
                        ['allowPrint', 'Print'],
                        ['allowCopy', 'Copy text'],
                        ['allowModify', 'Edit'],
                        ['allowAnnotate', 'Comment'],
                      ] as const
                    ).map(([k, l]) => (
                      <label key={k} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={perm[k]}
                          onChange={(e) => setPerm({ ...perm, [k]: e.target.checked })}
                        />{' '}
                        {l}
                      </label>
                    ))}
                    <p className="text-xs text-slate-500">
                      AES-256 encryption. We never store the password; if it is lost, the file
                      cannot be opened.
                    </p>
                  </>
                ) : null}
              </fieldset>
            ) : null}

            {tool === 'watermark' && def.mode !== 'page_numbers' ? (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-semibold text-heading">Watermark</legend>
                <div className="flex gap-3">
                  {(['text', 'image'] as const).map((k) => (
                    <label key={k} className="flex items-center gap-1">
                      <input
                        type="radio"
                        name="wmkind"
                        checked={wm.kind === k}
                        onChange={() => setWm({ ...wm, kind: k })}
                      />{' '}
                      {k === 'text' ? 'Text' : 'Image'}
                    </label>
                  ))}
                </div>
                {wm.kind === 'text' ? (
                  <>
                    <label className="flex flex-col gap-1">
                      <span>Text</span>
                      <input
                        value={wm.text}
                        maxLength={120}
                        onChange={(e) => setWm({ ...wm, text: e.target.value })}
                        className="h-10 rounded-lg border border-border px-3"
                      />
                    </label>
                    <Range
                      label="Size"
                      min={12}
                      max={120}
                      value={wm.size}
                      onChange={(v) => setWm({ ...wm, size: v })}
                    />
                    <label className="flex items-center gap-2">
                      Color{' '}
                      <input
                        type="color"
                        value={wm.color}
                        onChange={(e) => setWm({ ...wm, color: e.target.value.toUpperCase() })}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setWm({ ...wm, imageBase64: await toBase64(f) });
                      }}
                    />
                    <Range
                      label="Width"
                      min={10}
                      max={100}
                      value={Math.round(wm.imageWidth * 100)}
                      suffix="%"
                      onChange={(v) => setWm({ ...wm, imageWidth: v / 100 })}
                    />
                  </>
                )}
                <Range
                  label="Opacity"
                  min={5}
                  max={100}
                  value={Math.round(wm.opacity * 100)}
                  suffix="%"
                  onChange={(v) => setWm({ ...wm, opacity: v / 100 })}
                />
                <Range
                  label="Rotation"
                  min={-90}
                  max={90}
                  value={wm.rotation}
                  suffix="°"
                  onChange={(v) => setWm({ ...wm, rotation: v })}
                />
                <Select
                  label="Position"
                  value={wm.position}
                  onChange={(v) => setWm({ ...wm, position: v })}
                  options={[
                    ['center', 'Center'],
                    ['top_left', 'Top left'],
                    ['top_right', 'Top right'],
                    ['bottom_left', 'Bottom left'],
                    ['bottom_right', 'Bottom right'],
                  ]}
                />
                <ScopePicker scope={scope} onChange={setScope} pages={pageCount} />
              </fieldset>
            ) : null}

            {tool === 'watermark' && def.mode === 'page_numbers' ? (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-semibold text-heading">Page numbers</legend>
                <Select
                  label="Position"
                  value={pn.position}
                  onChange={(v) => setPn({ ...pn, position: v })}
                  options={[
                    ['bottom_center', 'Bottom center'],
                    ['bottom_right', 'Bottom right'],
                    ['bottom_left', 'Bottom left'],
                    ['top_center', 'Top center'],
                    ['top_right', 'Top right'],
                    ['top_left', 'Top left'],
                  ]}
                />
                <Select
                  label="Format"
                  value={pn.format}
                  onChange={(v) => setPn({ ...pn, format: v })}
                  options={[
                    ['n', '1'],
                    ['page_n', 'Page 1'],
                    ['n_of_total', '1 of 10'],
                    ['page_n_of_total', 'Page 1 of 10'],
                  ]}
                />
                <label className="flex items-center justify-between gap-2">
                  Start at{' '}
                  <input
                    type="number"
                    min={1}
                    value={pn.start}
                    onChange={(e) =>
                      setPn({ ...pn, start: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="h-9 w-20 rounded-lg border border-border px-2"
                  />
                </label>
                <Range
                  label="Size"
                  min={6}
                  max={24}
                  value={pn.size}
                  onChange={(v) => setPn({ ...pn, size: v })}
                />
                <ScopePicker scope={scope} onChange={setScope} pages={pageCount} />
              </fieldset>
            ) : null}

            {tool === 'edit' && hasFiles ? (
              <div className="flex flex-col gap-2 text-sm">
                <p className="font-semibold text-heading">Add to the page</p>
                <div className="grid grid-cols-5 gap-1" role="toolbar" aria-label="Edit tools">
                  {(
                    [
                      ['select', MousePointer2, 'Select'],
                      ['text', Type, 'Text'],
                      ['rect', Square, 'Rectangle'],
                      ['ellipse', Circle, 'Ellipse'],
                      ['line', Minus, 'Line'],
                      ['highlight', Highlighter, 'Highlight'],
                      ['ink', PenLine, 'Draw'],
                      ['check', SquareCheck, 'Checkmark'],
                      ['image', ImagePlus, 'Image'],
                    ] as const
                  ).map(([k, Icon, l]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={kind === k}
                      title={l}
                      onClick={() => {
                        setKind(k);
                        if (k === 'image') imageInput.current?.click();
                      }}
                      className={cn(
                        'flex flex-col items-center gap-0.5 rounded-lg border p-1.5 text-[11px]',
                        kind === k ? 'border-gold bg-ivory text-heading' : 'border-border',
                      )}
                    >
                      <Icon className="size-4" aria-hidden /> {l}
                    </button>
                  ))}
                </div>
                <input
                  ref={imageInput}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      pendingImage.current = await toBase64(f);
                      setNotice('Now drag on the page where the image should go.');
                    }
                    e.target.value = '';
                  }}
                />
                {selected ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-border p-2">
                    <p className="font-medium text-heading">Selected: {selected.type}</p>
                    {selected.type === 'text' ? (
                      <>
                        <textarea
                          value={selected.text}
                          onChange={(e) => patchSelected({ text: e.target.value })}
                          rows={3}
                          className="rounded-lg border border-border p-2"
                          aria-label="Text"
                        />
                        <Range
                          label="Size"
                          min={6}
                          max={72}
                          value={selected.size ?? 12}
                          onChange={(v) => patchSelected({ size: v })}
                        />
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(selected.bold)}
                            onChange={(e) => patchSelected({ bold: e.target.checked })}
                          />{' '}
                          Bold
                        </label>
                      </>
                    ) : null}
                    {selected.type !== 'image' ? (
                      <label className="flex items-center gap-2">
                        Color{' '}
                        <input
                          type="color"
                          value={
                            selected.color ??
                            (selected.type === 'highlight' ? '#FDE047' : '#0D1B33')
                          }
                          onChange={(e) => patchSelected({ color: e.target.value.toUpperCase() })}
                        />
                      </label>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        commitObjects(objects.filter((o) => o.id !== selected.id));
                        setSel(null);
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden /> Remove
                    </Button>
                  </div>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!history.length}
                  onClick={() => {
                    setObjects(history.at(-1)!);
                    setHistory(history.slice(0, -1));
                  }}
                >
                  <Undo2 className="size-4" aria-hidden /> Undo
                </Button>
                <p className="text-xs text-slate-500">
                  Edit PDF adds text, shapes, images and drawings on top of your pages. It does not
                  change text that is already in the PDF.
                </p>
              </div>
            ) : null}

            {tool === 'redact' && hasFiles ? (
              <div className="flex flex-col gap-2 text-sm">
                <p className="font-semibold text-heading">Mark what to remove</p>
                <p className="text-xs">Drag on the page to mark an area, or search for words.</p>
                <div className="flex gap-2">
                  <input
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                    placeholder="Words, separated by commas"
                    className="h-9 min-w-0 flex-1 rounded-lg border border-border px-2"
                    aria-label="Words to find"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={findInText}
                    disabled={!terms.trim() || Boolean(busy)}
                  >
                    <Search className="size-4" aria-hidden /> Find
                  </Button>
                </div>
                <p>
                  {areas.length} area{areas.length === 1 ? '' : 's'} marked
                  {areas.length ? (
                    <button
                      type="button"
                      className="ml-2 text-xs font-semibold text-primary"
                      onClick={() => setAreas([])}
                    >
                      Clear all
                    </button>
                  ) : null}
                </p>
                <label className="flex items-start gap-2 rounded-lg border border-warning/40 bg-ivory p-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={confirmRedact}
                    onChange={(e) => setConfirmRedact(e.target.checked)}
                  />
                  <span className="text-xs">
                    I understand redaction is permanent. Marked content is removed from the new
                    file, and redacted pages become images whose text can no longer be selected or
                    searched. The original stays unchanged.
                  </span>
                </label>
              </div>
            ) : null}

            {tool === 'ai' ? (
              <div className="flex flex-col gap-2 text-sm">
                {def.aiAction === 'chat' ? (
                  <label className="flex flex-col gap-1">
                    <span className="font-medium text-heading">Your question</span>
                    <textarea
                      rows={3}
                      maxLength={1000}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      className="rounded-lg border border-border p-2"
                    />
                  </label>
                ) : null}
                {def.aiAction === 'generate' ? (
                  <>
                    <label className="flex flex-col gap-1">
                      <span className="font-medium text-heading">Document type</span>
                      <input
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        placeholder="e.g. Service agreement"
                        className="h-10 rounded-lg border border-border px-3"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-medium text-heading">What should it say?</span>
                      <textarea
                        rows={5}
                        maxLength={4000}
                        value={instructions}
                        onChange={(e) => setInstructions(e.target.value)}
                        className="rounded-lg border border-border p-2"
                      />
                    </label>
                  </>
                ) : null}
                {def.aiAction === 'rewrite' ? (
                  <Select
                    label="Make it"
                    value={tone}
                    onChange={(v) => setTone(v as 'clearer')}
                    options={[
                      ['clearer', 'Clearer'],
                      ['formal', 'More formal'],
                      ['friendly', 'Friendlier'],
                      ['concise', 'More concise'],
                    ]}
                  />
                ) : null}
                {def.aiAction === 'translate' ? (
                  <Select
                    label="Translate into"
                    value={aiLang}
                    onChange={setAiLang}
                    options={LANGS.map((l) => [l, l] as [string, string])}
                  />
                ) : null}
                {def.aiAction === 'compare' ? (
                  <p className="text-xs">Add two PDFs: the earlier version first.</p>
                ) : null}
                <label className="flex items-start gap-2 rounded-lg border border-border bg-ivory p-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    data-testid="ai-consent"
                  />
                  <span className="text-xs">
                    Send the text of{' '}
                    {def.aiAction === 'generate' ? 'my instructions' : 'this document'} to our AI
                    provider (OpenAI) to produce this result. Results are for your review and are
                    not legal advice.
                  </span>
                </label>
              </div>
            ) : null}

            {session || noInput ? (
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                {session ? (
                  <ToolCost quote={quote} payment={payment} onPayment={setPayment} />
                ) : null}
                {payOnceRequired && session ? (
                  <PayOnceButton
                    sessionId={session.id}
                    slug={def.slug}
                    cents={quote!.oneTimeCents!}
                  />
                ) : (
                  <Button
                    onClick={run}
                    disabled={!canRun}
                    loading={Boolean(busy) && busy !== 'Searching…'}
                  >
                    {tool === 'redact'
                      ? 'Apply redaction'
                      : tool === 'protect'
                        ? locked
                          ? 'Unlock PDF'
                          : 'Protect PDF'
                        : tool === 'ai'
                          ? 'Run'
                          : def.name}{' '}
                    <ArrowRight className="size-4" aria-hidden />
                  </Button>
                )}
                <p className="text-xs text-slate-500">
                  Your original files are never changed. Results are kept for 24 hours unless you
                  save them.
                </p>
              </div>
            ) : null}
          </aside>

          <section className="flex min-w-0 flex-col gap-4">
            {!noInput && (!hasFiles || def.multiple) ? (
              <Drop
                accept={accept}
                acceptText={acceptText}
                multiple={def.multiple}
                maxMb={maxMb}
                compact={hasFiles}
                disabled={Boolean(busy)}
                onFiles={addFiles}
                documents={def.accepts.includes('pdf') ? documents : []}
                onDocument={addDocument}
              />
            ) : null}
            {hasFiles ? (
              <ul className="flex flex-col divide-y divide-border rounded-2xl border border-border bg-white">
                {session!.inputs.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 p-3 text-sm">
                    <span className="min-w-0 flex-1 truncate font-medium text-heading">
                      {f.name}
                    </span>
                    <span className="text-xs text-slate-500">
                      {f.contentType === 'application/pdf'
                        ? f.pageCount
                          ? `${f.pageCount} page${f.pageCount === 1 ? '' : 's'} · `
                          : 'Protected · '
                        : ''}
                      {fmtBytes(f.sizeBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeFile(f.id)}
                      aria-label={`Remove ${f.name}`}
                      className="rounded p-1 text-slate-500 hover:bg-cream"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            {needsCanvas && pdf && hasFiles ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-cream/50 p-4">
                <div className="flex items-center gap-2 text-sm">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pageNo <= 1}
                    onClick={() => setPageNo(pageNo - 1)}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="size-4" aria-hidden />
                  </Button>
                  Page {pageNo} of {pageCount}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pageNo >= pageCount}
                    onClick={() => setPageNo(pageNo + 1)}
                    aria-label="Next page"
                  >
                    <ChevronRight className="size-4" aria-hidden />
                  </Button>
                </div>
                <div className="max-w-full overflow-auto">
                  <PageCanvas
                    pdf={pdf}
                    page={pageNo}
                    label={`Page ${pageNo}`}
                    drawMode={
                      tool === 'redact'
                        ? 'box'
                        : kind === 'select'
                          ? 'none'
                          : kind === 'ink'
                            ? 'path'
                            : 'box'
                    }
                    onDraw={(b) =>
                      tool === 'redact'
                        ? setAreas((a) => [...a, { ...b, page: pageNo, id: uid() }])
                        : addObject(b)
                    }
                    onPath={(points) => {
                      const o: EditObj = {
                        id: uid(),
                        type: 'ink',
                        page: pageNo,
                        x: 0,
                        y: 0,
                        width: 1,
                        height: 1,
                        points,
                      };
                      commitObjects([...objects, o]);
                    }}
                  >
                    {tool === 'redact'
                      ? areas
                          .filter((a) => a.page === pageNo)
                          .map((a) => (
                            <div
                              key={a.id}
                              className="group absolute bg-black/80 outline outline-2 outline-error"
                              style={boxStyle(a)}
                              data-testid="redact-area"
                            >
                              <button
                                type="button"
                                aria-label="Remove this area"
                                onClick={() => setAreas(areas.filter((x) => x.id !== a.id))}
                                className="absolute -top-3 -right-3 hidden rounded-full bg-white p-0.5 text-error shadow group-hover:block"
                              >
                                <X className="size-3" aria-hidden />
                              </button>
                            </div>
                          ))
                      : objects
                          .filter((o) => o.page === pageNo)
                          .map((o) =>
                            o.type === 'ink' ? (
                              <svg
                                key={o.id}
                                className="pointer-events-none absolute inset-0"
                                viewBox="0 0 1 1"
                                preserveAspectRatio="none"
                                width="100%"
                                height="100%"
                              >
                                <polyline
                                  points={o.points!.map((p) => p.join(',')).join(' ')}
                                  fill="none"
                                  stroke={o.color ?? '#0D1B33'}
                                  strokeWidth={0.003}
                                />
                              </svg>
                            ) : (
                              <button
                                key={o.id}
                                type="button"
                                onClick={() => setSel(o.id)}
                                aria-label={`${o.type} object`}
                                className={cn(
                                  'absolute overflow-hidden text-left leading-tight',
                                  sel === o.id
                                    ? 'outline outline-2 outline-gold'
                                    : 'outline outline-1 outline-primary/30',
                                  o.type === 'highlight' && 'bg-yellow-300/40',
                                  o.type === 'ellipse' && 'rounded-full border-2',
                                  o.type === 'rect' && 'border-2',
                                )}
                                style={{
                                  ...boxStyle(o),
                                  color: o.color,
                                  borderColor: o.color ?? '#0D1B33',
                                  fontSize: o.size ? `${o.size}px` : undefined,
                                  fontWeight: o.bold ? 700 : 400,
                                }}
                              >
                                {o.type === 'text' ? (
                                  o.text
                                ) : o.type === 'check' ? (
                                  '✓'
                                ) : o.type === 'line' ? (
                                  <span
                                    className="absolute inset-0"
                                    style={{
                                      background: `linear-gradient(to top right, transparent calc(50% - 1px), ${o.color ?? '#0D1B33'}, transparent calc(50% + 1px))`,
                                    }}
                                  />
                                ) : o.type === 'image' ? (
                                  <span className="text-[10px]">Image</span>
                                ) : null}
                              </button>
                            ),
                          )}
                  </PageCanvas>
                </div>
              </div>
            ) : null}

            {!needsCanvas &&
            hasFiles &&
            first?.contentType === 'application/pdf' &&
            first.pageCount > 0 ? (
              <div className="max-h-[60vh] overflow-auto rounded-2xl border border-border bg-cream/50 p-4">
                <PdfPages
                  key={first.id}
                  src={`/api/tools/sessions/${session!.id}/inputs/${first.id}`}
                  maxWidth={560}
                />
              </div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}

function RunnerResult({
  session,
  def,
  result,
  busy,
  onSave,
}: {
  session: ToolSessionView;
  def: RunnerDef;
  result: { mock: boolean; text: string | null } | null;
  busy: boolean;
  onSave: (send: boolean, part?: number) => void;
}) {
  const out = session.output!;
  const parts = out.parts;
  const [part, setPart] = useState(0);
  const current = parts ? parts[part]! : out;
  const src = `/api/tools/sessions/${session.id}/output${parts ? `?part=${part}` : ''}`;
  const isPdf = current.contentType === 'application/pdf';
  const isImage = current.contentType.startsWith('image/');
  const protectedPdf =
    def.tool === 'protect' &&
    (session.draft as { lastRun?: { mode?: string } }).lastRun?.mode === 'protect';
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section
        className="flex flex-col gap-3 rounded-2xl border border-border bg-cream/50 p-4"
        aria-label="Preview"
      >
        {result?.mock ? (
          <Alert tone="warning">
            Sample output from a development stand-in. The real processing service is not connected
            here, so this is not a real {def.tool === 'ai' ? 'AI result' : 'conversion'}.
          </Alert>
        ) : null}
        {result?.text ? (
          <div className="rounded-xl bg-white p-5 text-sm leading-relaxed" data-testid="ai-result">
            <p className="mb-3 text-xs text-slate-500">
              AI-generated for your review. It may be incomplete or wrong and is not legal advice.
            </p>
            {result.text.split('\n').map((l, i) =>
              l.startsWith('# ') ? (
                <h3 key={i} className="mt-3 font-semibold text-heading">
                  {l.slice(2)}
                </h3>
              ) : l.startsWith('- ') ? (
                <p key={i} className="pl-4">
                  • {l.slice(2)}
                </p>
              ) : (
                <p key={i}>{l}</p>
              ),
            )}
          </div>
        ) : protectedPdf ? (
          <p className="rounded-xl bg-white p-5 text-sm">
            This PDF is now password-protected, so it cannot be previewed here. Download it and open
            it with the password.
          </p>
        ) : isPdf ? (
          <div className="max-h-[75vh] overflow-auto">
            <PdfPages key={src} src={src} maxWidth={720} />
          </div>
        ) : isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={current.name}
            className="mx-auto max-h-[75vh] rounded-lg bg-white shadow-card"
          />
        ) : (
          <p className="rounded-xl bg-white p-5 text-sm">{current.name} is ready to download.</p>
        )}
      </section>
      <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">
        <div>
          <Badge tone={result?.mock ? 'warning' : 'success'}>
            {result?.mock ? 'Sample' : 'Ready'}
          </Badge>
          <h2 className="mt-2 font-display text-lg">Your result is ready</h2>
          <p className="mt-1 text-sm">
            {parts ? `${parts.length} files created.` : `${out.name} · ${fmtBytes(out.sizeBytes)}`}
          </p>
        </div>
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
            href={`/api/tools/sessions/${session.id}/output?${parts && parts.length > 1 ? 'zip=1' : 'download=1'}`}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-heading hover:bg-blush"
          >
            <Download className="size-4" aria-hidden />{' '}
            {parts && parts.length > 1 ? 'Download all (.zip)' : 'Download'}
          </a>
          {isPdf && !protectedPdf ? (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => onSave(false, parts ? part : undefined)}
              >
                <Save className="size-4" aria-hidden /> Save to Documents
              </Button>
              {def.tool !== 'ai' ? (
                <Button disabled={busy} onClick={() => onSave(true, parts ? part : undefined)}>
                  <Signature className="size-4" aria-hidden /> Send for Signature
                </Button>
              ) : null}
              <p className="text-xs text-slate-500">
                Saving creates a new, unsigned document. Signed originals are never changed.
              </p>
            </>
          ) : null}
        </div>
        <NextTools
          sessionId={session.id}
          current={def.slug}
          part={parts ? part : undefined}
          pdf={isPdf && !protectedPdf && def.tool !== 'ai'}
        />
      </aside>
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-sm">
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 rounded-lg border border-border bg-white px-2"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Range({
  label,
  min,
  max,
  value,
  onChange,
  suffix = '',
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
  suffix?: string;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-16 shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="min-w-0 flex-1 accent-primary"
      />
      <span className="w-12 text-right text-xs">
        {value}
        {suffix}
      </span>
    </label>
  );
}

function ScopePicker({
  scope,
  onChange,
  pages,
}: {
  scope: { mode: 'all' | 'range'; range: string };
  onChange: (s: { mode: 'all' | 'range'; range: string }) => void;
  pages: number;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-heading">Pages</span>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="scope"
          checked={scope.mode === 'all'}
          onChange={() => onChange({ ...scope, mode: 'all' })}
        />{' '}
        All pages
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="scope"
          checked={scope.mode === 'range'}
          onChange={() => onChange({ ...scope, mode: 'range' })}
        />{' '}
        Selected pages
      </label>
      {scope.mode === 'range' ? (
        <input
          value={scope.range}
          onChange={(e) => onChange({ ...scope, range: e.target.value })}
          placeholder={`e.g. 1, 3-${pages || 5}`}
          className="h-9 rounded-lg border border-border px-2"
          aria-label="Page range"
        />
      ) : null}
    </div>
  );
}

function Drop({
  accept,
  acceptText,
  multiple,
  maxMb,
  compact,
  disabled,
  onFiles,
  documents,
  onDocument,
}: {
  accept: string;
  acceptText: string;
  multiple: boolean;
  maxMb: number;
  compact: boolean;
  disabled: boolean;
  onFiles: (f: File[]) => void;
  documents: DocOption[];
  onDocument: (id: string) => void;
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
          'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed text-center',
          compact ? 'px-4 py-5' : 'px-6 py-14',
          drag ? 'border-primary bg-primary-surface' : 'border-border bg-white',
        )}
      >
        {!compact ? <UploadCloud className="size-10 text-primary" aria-hidden /> : null}
        <p className="text-sm">
          {compact ? 'Add more files' : `Drop ${multiple ? 'files' : 'a file'} here`}, or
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
          accept={accept}
          multiple={multiple}
          className="sr-only"
          data-testid="tool-file-input"
          onChange={(e) => {
            onFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {!compact ? (
          <p className="text-xs text-slate-500">
            {acceptText}, up to {maxMb} MB per file.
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
