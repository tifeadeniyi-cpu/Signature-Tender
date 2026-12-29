'use client';
import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  CheckCircle2,
  Combine,
  FileText,
  FormInput,
  LayoutGrid,
  Lock,
  Minimize2,
  PenLine,
  RefreshCw,
  Repeat,
  Save,
  Scissors,
  Signature,
  UploadCloud,
  X,
  type LucideIcon,
} from 'lucide-react';
import { UPLOAD_PART_BYTES } from '@/lib/upload-limits';
import { sendUpload } from '@/lib/upload-client';
import { cn } from '@/lib/cn';
import { PageThumb, usePdf } from '../tools/_components/pdf-thumbs';

/** What can be done with an uploaded PDF. `soon` actions are listed but cannot be chosen. */
export type ActionKey =
  'sign' | 'edit' | 'merge' | 'split' | 'convert' | 'compress' | 'fill' | 'protect' | 'organize';

export interface ActionDef {
  key: ActionKey;
  label: string;
  description: string;
  available: boolean;
  /** Tool slug in Document Tools, if the action opens a tool. */
  tool?: string;
}

const ICONS: Record<ActionKey, LucideIcon> = {
  sign: Signature,
  edit: PenLine,
  merge: Combine,
  split: Scissors,
  convert: Repeat,
  compress: Minimize2,
  fill: FormInput,
  protect: Lock,
  organize: LayoutGrid,
};

type Phase =
  | { kind: 'idle' }
  | { kind: 'uploading'; file: File; progress: number | null }
  | { kind: 'failed'; file: File; message: string }
  | { kind: 'done'; file: File; documentId: string };

function fmtBytes(n: number) {
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Small files go in one request with real progress and a working Cancel. */
function uploadSmall(
  file: File,
  fields: Record<string, string>,
  onProgress: (f: number) => void,
  signal: { xhr?: XMLHttpRequest },
): Promise<{ status: number; body: { id?: string; error?: string } }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    signal.xhr = xhr;
    const fd = new FormData();
    fd.set('file', file);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.onabort = () => reject(new Error('cancelled'));
    xhr.open('POST', '/api/documents');
    xhr.send(fd);
  });
}

/**
 * Home page start area: tool shortcuts plus a real upload box that is always there. The upload
 * creates the document once; every next step (signing, tools) uses that document, so nothing is
 * uploaded twice.
 */
export function StartPanel({
  isNew,
  heading,
  maxMb,
  actions,
  canCreate,
  belowUpload,
  side,
}: {
  isNew: boolean;
  heading: string;
  maxMb: number;
  actions: ActionDef[];
  canCreate: boolean;
  belowUpload?: ReactNode;
  side?: ReactNode;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<{ xhr?: XMLHttpRequest; cancelled?: boolean }>({});
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [preselect, setPreselect] = useState<ActionKey | null>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const docId = phase.kind === 'done' ? phase.documentId : null;
  const { pdf } = usePdf(docId ? `/api/documents/${docId}/file` : null);

  const go = (key: ActionKey, documentId: string) => {
    const a = actions.find((x) => x.key === key);
    if (!a?.available) return;
    if (key === 'sign') router.push(`/app/documents/${documentId}/prepare/signers`);
    else if (a.tool) router.push(`/app/tools/${a.tool}?document=${documentId}`);
  };

  async function start(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))
      return setError(
        'Only PDF files can be uploaded right now. Word and image conversion is coming soon.',
      );
    if (file.size > maxMb * 1024 * 1024) return setError(`The file is larger than ${maxMb} MB.`);
    cancelRef.current = {};
    setPhase({ kind: 'uploading', file, progress: 0 });
    const fields = {
      title: file.name.replace(/\.pdf$/i, '').slice(0, 200) || 'Document',
      documentType: 'other',
    };
    try {
      let status: number;
      let body: { id?: string; error?: string };
      if (file.size <= UPLOAD_PART_BYTES) {
        const r = await uploadSmall(
          file,
          fields,
          (p) => setPhase({ kind: 'uploading', file, progress: p }),
          cancelRef.current,
        );
        status = r.status;
        body = r.body;
      } else {
        const res = await sendUpload('/api/documents', file, fields, (p) => {
          if (cancelRef.current.cancelled) throw new Error('cancelled');
          setPhase({ kind: 'uploading', file, progress: p });
        });
        status = res.status;
        body = (await res.json().catch(() => ({}))) as typeof body;
      }
      if (cancelRef.current.cancelled) throw new Error('cancelled');
      if (status >= 300 || !body.id)
        throw new Error(body.error ?? 'Upload failed. Please try again.');
      setPhase({ kind: 'done', file, documentId: body.id });
      router.refresh();
      if (preselect) go(preselect, body.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Upload failed.';
      if (msg === 'cancelled') setPhase({ kind: 'idle' });
      else setPhase({ kind: 'failed', file, message: msg });
    }
  }

  function cancel() {
    cancelRef.current.cancelled = true;
    cancelRef.current.xhr?.abort();
    setPhase({ kind: 'idle' });
  }

  function pick(key: ActionKey) {
    const a = actions.find((x) => x.key === key);
    if (!a?.available) return;
    if (docId) return go(key, docId);
    setPreselect(key);
    zone.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.current?.click();
  }

  const shortcuts = actions.filter((a) => a.key !== 'organize');
  const quick = (['sign', 'edit', 'merge', 'convert'] as ActionKey[])
    .map((k) => actions.find((a) => a.key === k))
    .filter(Boolean) as ActionDef[];

  return (
    <>
      {/* Tool shortcuts */}
      <ul
        className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-9"
        aria-label="Start with a tool"
      >
        {shortcuts.map((a) => {
          const Icon = ICONS[a.key];
          const isSign = a.key === 'sign';
          return (
            <li key={a.key}>
              <button
                type="button"
                onClick={() => pick(a.key)}
                disabled={!a.available || !canCreate}
                aria-pressed={preselect === a.key}
                className={cn(
                  'flex h-full w-full flex-col items-center gap-2 rounded-2xl border px-3 py-4 text-center transition focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed',
                  isSign ? 'border-gold/60 bg-soft-gold/40' : 'border-border bg-white shadow-sm',
                  preselect === a.key && 'ring-2 ring-gold',
                  a.available ? 'hover:border-gold' : 'opacity-60',
                )}
              >
                <Icon
                  className={cn('size-7', isSign ? 'text-[#a27c3a]' : 'text-primary')}
                  strokeWidth={1.5}
                  aria-hidden
                />
                <span className="text-sm font-semibold text-heading">{a.label}</span>
                <span className="text-[11px] text-slate-500">
                  {a.available ? a.description : 'Coming soon'}
                </span>
              </button>
            </li>
          );
        })}
        <li>
          <Link
            href="/app/tools"
            className="flex h-full flex-col items-center gap-2 rounded-2xl border border-border bg-white px-3 py-4 text-center shadow-sm hover:border-gold"
          >
            <LayoutGrid className="size-7 text-primary" strokeWidth={1.5} aria-hidden />
            <span className="text-sm font-semibold text-heading">More Tools</span>
            <span className="text-[11px] text-slate-500">All document tools</span>
          </Link>
        </li>
      </ul>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* Universal upload */}
          <section
            aria-labelledby="upload-heading"
            className="overflow-hidden rounded-2xl border border-border bg-white shadow-card"
          >
            <div className="grid md:grid-cols-[0.8fr_1.4fr]">
              <div className="relative hidden flex-col justify-center bg-primary p-7 text-white md:flex">
                <svg
                  aria-hidden
                  viewBox="0 0 300 120"
                  className="absolute inset-x-0 bottom-0 h-24 w-full opacity-50"
                  fill="none"
                >
                  <path d="M0 100 C 80 60, 160 120, 300 70" stroke="#D8AF68" strokeWidth="2" />
                </svg>
                <h2
                  id="upload-heading"
                  className="relative font-display text-3xl leading-tight text-white"
                >
                  {heading}
                </h2>
                <span className="relative mt-3 block h-0.5 w-20 rounded bg-gold" aria-hidden />
                <p className="relative mt-3 text-sm text-white/80">
                  Upload a document, then choose what you&apos;d like to do with it.
                </p>
              </div>
              <div className="p-5 sm:p-6">
                <h2 className="mb-3 font-display text-2xl text-heading md:hidden">{heading}</h2>
                {!canCreate ? (
                  <p className="text-sm">
                    Your role cannot upload documents in this workspace. Ask a workspace admin.
                  </p>
                ) : phase.kind === 'done' ? (
                  <div>
                    <div className="flex items-start gap-4">
                      <div className="shrink-0 overflow-hidden rounded-lg border border-border">
                        {pdf ? (
                          <PageThumb pdf={pdf} page={0} width={84} label="First page" />
                        ) : (
                          <div className="h-28 w-[84px] bg-cream" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 text-sm font-semibold text-success">
                          <CheckCircle2 className="size-4" aria-hidden /> Uploaded
                        </p>
                        <p className="truncate font-semibold text-heading">{phase.file.name}</p>
                        <p className="text-xs text-slate-600">
                          PDF · {fmtBytes(phase.file.size)}
                          {pdf ? ` · ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}` : ''} ·
                          saved to Documents
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPhase({ kind: 'idle' })}
                        aria-label="Upload another document"
                        className="rounded p-1 text-slate-500 hover:bg-cream"
                      >
                        <X className="size-4" aria-hidden />
                      </button>
                    </div>
                    <h3 className="mt-5 text-sm font-semibold text-heading">
                      What would you like to do with this document?
                    </h3>
                    <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {actions.map((a) => {
                        const Icon = ICONS[a.key];
                        return (
                          <li key={a.key}>
                            <button
                              type="button"
                              disabled={!a.available}
                              onClick={() => go(a.key, phase.documentId)}
                              className={cn(
                                'flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm',
                                a.key === 'sign'
                                  ? 'border-gold bg-soft-gold/40 font-semibold'
                                  : 'border-border',
                                a.available ? 'hover:border-gold' : 'cursor-not-allowed opacity-50',
                              )}
                            >
                              <Icon className="size-4 shrink-0 text-primary" aria-hidden />
                              <span>{a.key === 'sign' ? 'Send for Signature' : a.label}</span>
                              {!a.available ? (
                                <span className="ml-auto text-[10px] text-slate-500">Soon</span>
                              ) : null}
                            </button>
                          </li>
                        );
                      })}
                      <li>
                        <Link
                          href={`/app/documents/${phase.documentId}`}
                          className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:border-gold"
                        >
                          <Save className="size-4 text-primary" aria-hidden /> Open in Documents
                        </Link>
                      </li>
                    </ul>
                  </div>
                ) : (
                  <>
                    <div
                      ref={zone}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDrag(true);
                      }}
                      onDragLeave={() => setDrag(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDrag(false);
                        if (phase.kind !== 'uploading') void start(e.dataTransfer.files[0]);
                      }}
                      className={cn(
                        'flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors',
                        drag ? 'border-primary bg-primary-surface' : 'border-gold/60 bg-ivory/40',
                      )}
                    >
                      {phase.kind === 'uploading' ? (
                        <div className="w-full max-w-sm" aria-live="polite">
                          <p className="flex items-center justify-center gap-2 text-sm font-semibold text-heading">
                            <FileText className="size-4" aria-hidden /> {phase.file.name}
                          </p>
                          <p className="text-xs text-slate-600">
                            {fmtBytes(phase.file.size)} · Uploading…
                          </p>
                          <div
                            className="mt-3 h-2 overflow-hidden rounded-full bg-cream"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={
                              phase.progress === null ? undefined : Math.round(phase.progress * 100)
                            }
                          >
                            <div
                              className="h-full bg-gold transition-[width]"
                              style={{ width: `${Math.round((phase.progress ?? 0) * 100)}%` }}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={cancel}
                            className="mt-3 text-sm font-semibold text-primary hover:underline"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <UploadCloud
                            className="size-10 text-primary"
                            strokeWidth={1.4}
                            aria-hidden
                          />
                          <p className="font-display text-xl text-heading">Upload a Document</p>
                          <p className="text-sm">
                            Drag and drop your file here, or{' '}
                            <button
                              type="button"
                              onClick={() => input.current?.click()}
                              className="font-semibold text-primary underline"
                            >
                              click to browse
                            </button>
                          </p>
                          <p className="text-xs text-slate-500">
                            PDF files up to {maxMb} MB. Word and image files are coming soon.
                          </p>
                          {preselect ? (
                            <p className="text-xs font-semibold text-[#a27c3a]">
                              Next: {actions.find((a) => a.key === preselect)?.label}{' '}
                              <button
                                type="button"
                                onClick={() => setPreselect(null)}
                                className="underline"
                              >
                                change
                              </button>
                            </p>
                          ) : null}
                        </>
                      )}
                      <input
                        ref={input}
                        type="file"
                        accept="application/pdf,.pdf"
                        className="sr-only"
                        aria-label="Choose a PDF to upload"
                        onChange={(e) => {
                          void start(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </div>
                    {phase.kind === 'failed' ? (
                      <div
                        role="alert"
                        className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-error-bg px-3 py-2 text-sm text-error"
                      >
                        <span>{phase.message}</span>
                        <button
                          type="button"
                          onClick={() => void start(phase.file)}
                          className="inline-flex items-center gap-1 font-semibold"
                        >
                          <RefreshCw className="size-4" aria-hidden /> Retry
                        </button>
                      </div>
                    ) : null}
                    {error ? (
                      <p
                        role="alert"
                        className="mt-3 rounded-lg bg-error-bg px-3 py-2 text-sm text-error"
                      >
                        {error}
                      </p>
                    ) : null}
                    {!isNew ? (
                      <div className="mt-4">
                        <p className="text-center text-xs text-slate-500">
                          Or get started with a quick action
                        </p>
                        <div className="mt-2 flex flex-wrap justify-center gap-2">
                          {quick.map((a) => {
                            const Icon = ICONS[a.key];
                            return (
                              <button
                                key={a.key}
                                type="button"
                                disabled={!a.available}
                                onClick={() => pick(a.key)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:border-gold disabled:opacity-50"
                              >
                                <Icon className="size-4 text-primary" aria-hidden />
                                {a.key === 'sign' ? 'Send for eSignature' : a.label}
                                {!a.available ? (
                                  <span className="text-[10px] text-slate-500">Soon</span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </section>
          {belowUpload}
        </div>
        <aside className="flex flex-col gap-6" aria-label="Account">
          {side}
        </aside>
      </div>
    </>
  );
}

export function ArrowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"
    >
      {children} <ArrowRight className="size-4" aria-hidden />
    </Link>
  );
}
