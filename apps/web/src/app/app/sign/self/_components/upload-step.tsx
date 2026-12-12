'use client';
import { useRef, useState, useTransition } from 'react';
import {
  Camera,
  Cloud,
  FileText,
  FolderOpen,
  LayoutTemplate,
  RotateCw,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { sendUpload } from '@/lib/upload-client';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Modal } from '@/components/ui/modal';
import { DrivePickerButton } from '@/components/integrations/drive-picker';
import { drivePickerConfigAction, importDriveFileAction } from '@/app/app/integrations/actions';
import { cn } from '@/lib/cn';
import { startFromTemplateAction, startSelfSignAction } from '../actions';

type Phase =
  'idle' | 'selected' | 'validating' | 'uploading' | 'processing' | 'failed' | 'cancelled';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPG_MAGIC = [0xff, 0xd8, 0xff];
const starts = (b: Uint8Array, m: number[]) => m.every((v, i) => b[i] === v);

/** Turns an image upright in the browser (canvas), returning JPEG bytes. */
async function rotateImage(bytes: Uint8Array, png: boolean, deg: number): Promise<Uint8Array> {
  const blob = new Blob([bytes as BlobPart], { type: png ? 'image/png' : 'image/jpeg' });
  const bmp = await createImageBitmap(blob);
  const turned = deg % 180 !== 0;
  const c = document.createElement('canvas');
  c.width = turned ? bmp.height : bmp.width;
  c.height = turned ? bmp.width : bmp.height;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  const out = await new Promise<Blob>((res, rej) =>
    c.toBlob(
      (b) => (b ? res(b) : rej(new Error('Could not rotate the image.'))),
      'image/jpeg',
      0.92,
    ),
  );
  return new Uint8Array(await out.arrayBuffer());
}

/** Images (uploads or scans) become one PDF page each, sized to fit a US Letter page. */
async function imagesToPdf(images: { bytes: Uint8Array; png: boolean; rotate: number }[]) {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  for (const im of images) {
    const r = ((im.rotate % 360) + 360) % 360;
    const bytes = r ? await rotateImage(im.bytes, im.png, r) : im.bytes;
    const img = r || !im.png ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
    const scale = Math.min(612 / img.width, 792 / img.height, 1) || 1;
    const w = Math.max(72, img.width * scale);
    const h = Math.max(72, img.height * scale);
    pdf.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  return pdf.save();
}

export function UploadStep({
  maxMb,
  documents,
  templates,
  drive,
}: {
  maxMb: number;
  documents: { id: string; title: string; pageCount: number | null; updatedAt: string }[];
  templates: { slug: string; title: string; category: string }[];
  drive: 'connected' | 'available' | 'unavailable';
}) {
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<{ pages: number; kind: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState(0);
  const [picker, setPicker] = useState<'docs' | 'templates' | 'scan' | null>(null);
  const [scans, setScans] = useState<
    { url: string; bytes: Uint8Array; png: boolean; rotate: number }[]
  >([]);
  const [query, setQuery] = useState('');
  const [pending, start] = useTransition();
  const cancelled = useRef(false);

  async function choose(f: File | undefined) {
    setError(null);
    if (!f) return;
    if (f.size > maxMb * 1024 * 1024) {
      setPhase('failed');
      return setError(`The file is larger than ${maxMb} MB.`);
    }
    setPhase('validating');
    setFile(f);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      let pdfBytes: Uint8Array;
      let kind: string;
      if (starts(bytes, PDF_MAGIC)) {
        pdfBytes = bytes;
        kind = 'PDF';
      } else if (starts(bytes, PNG_MAGIC) || starts(bytes, JPG_MAGIC)) {
        pdfBytes = await imagesToPdf([{ bytes, png: starts(bytes, PNG_MAGIC), rotate: 0 }]);
        kind = starts(bytes, PNG_MAGIC)
          ? 'PNG image (converted to PDF)'
          : 'JPG image (converted to PDF)';
      } else {
        throw new Error('This file type is not supported. Use a PDF, JPG or PNG.');
      }
      const { PDFDocument } = await import('pdf-lib');
      let pages = 0;
      try {
        pages = (await PDFDocument.load(pdfBytes, { updateMetadata: false })).getPageCount();
      } catch (e) {
        if (e instanceof Error && /encrypt/i.test(e.message))
          throw new Error(
            'This PDF is password-protected. Remove the password, then upload it again.',
          );
        throw new Error('This PDF could not be read. It may be damaged.');
      }
      if (pages < 1) throw new Error('This PDF has no pages.');
      const name = f.name.replace(/\.(png|jpe?g)$/i, '.pdf');
      setFile(new File([pdfBytes as BlobPart], name, { type: 'application/pdf' }));
      setInfo({ pages, kind });
      setPhase('selected');
    } catch (e) {
      setPhase('failed');
      setError(e instanceof Error ? e.message : 'This file could not be read.');
    }
  }

  async function upload(f = file) {
    if (!f) return;
    cancelled.current = false;
    setError(null);
    setPhase('uploading');
    setProgress(0);
    try {
      const res = await sendUpload(
        '/api/documents',
        f,
        {
          title: f.name.replace(/\.pdf$/i, '').slice(0, 200),
          documentType: 'other',
          selfSign: '1',
        },
        setProgress,
      );
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) throw new Error(body.error ?? 'Upload failed. Please try again.');
      if (cancelled.current) return setPhase('cancelled');
      setPhase('processing');
      const r = await startSelfSignAction(body.id);
      if (r && !r.ok) throw new Error(r.message);
    } catch (e) {
      if (e && typeof e === 'object' && 'digest' in e) throw e; // navigation
      setPhase('failed');
      setError(e instanceof Error ? e.message : 'Upload failed. Please try again.');
    }
  }

  const busy = phase === 'validating' || phase === 'uploading' || phase === 'processing';
  const shownTemplates = templates.filter((t) =>
    `${t.title} ${t.category}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="flex flex-col gap-5">
      <section
        aria-labelledby="upload-title"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void choose(e.dataTransfer.files[0]);
        }}
        className={cn(
          'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed bg-white px-6 py-12 text-center shadow-card',
          drag ? 'border-gold bg-soft-gold/20' : 'border-border',
        )}
      >
        <UploadCloud className="size-12 text-gold" aria-hidden />
        <h2 id="upload-title" className="font-display text-2xl text-heading">
          Upload a Document to Sign
        </h2>
        <p className="text-sm">Drag and drop your file here, or click to browse.</p>
        {file && phase !== 'idle' && phase !== 'failed' ? (
          <div className="mt-2 flex items-center gap-3 rounded-xl border border-border bg-ivory px-4 py-3 text-left">
            <FileText className="size-6 text-primary" aria-hidden />
            <div>
              <p className="text-sm font-semibold text-heading">{file.name}</p>
              <p className="text-xs">
                {info ? `${info.kind} · ${info.pages} page${info.pages === 1 ? '' : 's'} · ` : ''}
                {(file.size / 1024).toFixed(0)} KB
              </p>
            </div>
          </div>
        ) : null}
        <p className="text-sm" role="status" aria-live="polite">
          {phase === 'validating'
            ? 'Checking the file…'
            : phase === 'uploading'
              ? `Uploading… ${Math.round(progress * 100)}%`
              : phase === 'processing'
                ? 'Preparing your document…'
                : phase === 'cancelled'
                  ? 'Upload cancelled.'
                  : ''}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {phase === 'selected' ? (
            <>
              <Button type="button" variant="gold" onClick={() => void upload()}>
                Continue to Add Signature
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setFile(null);
                  setInfo(null);
                  setPhase('cancelled');
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="gold"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              Choose File
            </Button>
          )}
          {phase === 'uploading' ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                cancelled.current = true;
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf,image/png,image/jpeg,.jpg,.jpeg,.png"
          className="sr-only"
          aria-label="Document file"
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <p className="text-xs text-slate-text">
          Supported formats: PDF, JPG, PNG (images become a PDF). Maximum file size: {maxMb} MB.
        </p>
        {error ? (
          <Alert tone="error" className="w-full max-w-lg text-left">
            {error}
          </Alert>
        ) : null}
      </section>

      <section aria-labelledby="sources-title">
        <h2
          id="sources-title"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-text"
        >
          Or choose from
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              key: 'docs' as const,
              icon: FolderOpen,
              title: 'My Documents',
              text: 'Select an unsent document',
            },
            {
              key: 'templates' as const,
              icon: LayoutTemplate,
              title: 'Use a Template',
              text: 'Start from the library',
            },
            {
              key: 'cloud' as const,
              icon: Cloud,
              title: 'Cloud Storage',
              text:
                drive === 'connected'
                  ? 'Import from Google Drive'
                  : drive === 'available'
                    ? 'Connect Google Drive first'
                    : 'Not available here yet',
            },
            { key: 'scan' as const, icon: Camera, title: 'Scan Document', text: 'Use your camera' },
          ].map((c) =>
            c.key === 'cloud' ? (
              <div
                key={c.key}
                className="rounded-2xl border border-border bg-white p-4 shadow-card"
              >
                <c.icon className="size-6 text-primary" aria-hidden />
                <p className="mt-2 font-semibold text-heading">{c.title}</p>
                <p className="text-xs">{c.text}</p>
                <div className="mt-2">
                  {drive === 'connected' ? (
                    <DrivePickerButton
                      mode="file"
                      label="Choose from Drive"
                      getConfig={() => drivePickerConfigAction()}
                      onPicked={async (doc) => {
                        setError(null);
                        setPhase('processing');
                        const r = await importDriveFileAction(doc.id);
                        if (!r.ok) {
                          setPhase('failed');
                          return setError(r.error);
                        }
                        const s = await startSelfSignAction(r.documentId);
                        if (s && !s.ok) {
                          setPhase('failed');
                          setError(s.message);
                        }
                      }}
                    />
                  ) : drive === 'available' ? (
                    <a
                      href="/app/integrations"
                      className="text-sm font-semibold text-primary underline"
                    >
                      Connect in Integrations
                    </a>
                  ) : null}
                </div>
              </div>
            ) : (
              <button
                key={c.key}
                type="button"
                disabled={busy}
                onClick={() => (c.key === 'scan' ? camera.current?.click() : setPicker(c.key))}
                className="rounded-2xl border border-border bg-white p-4 text-left shadow-card hover:border-gold disabled:opacity-60"
              >
                <c.icon className="size-6 text-primary" aria-hidden />
                <p className="mt-2 font-semibold text-heading">{c.title}</p>
                <p className="text-xs">{c.text}</p>
              </button>
            ),
          )}
        </div>
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          aria-label="Scan a page with your camera"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            const bytes = new Uint8Array(await f.arrayBuffer());
            if (!starts(bytes, PNG_MAGIC) && !starts(bytes, JPG_MAGIC))
              return setError('Scans must be JPG or PNG photos.');
            setScans((s) => [
              ...s,
              { url: URL.createObjectURL(f), bytes, png: starts(bytes, PNG_MAGIC), rotate: 0 },
            ]);
            setPicker('scan');
          }}
        />
      </section>

      <Modal open={picker === 'docs'} onClose={() => setPicker(null)} title="My Documents">
        {documents.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {documents.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-semibold text-heading">{d.title}</span>
                  <span className="block text-xs">
                    {d.pageCount ? `${d.pageCount} pages · ` : ''}Updated{' '}
                    {new Date(d.updatedAt).toLocaleDateString()}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  loading={pending}
                  onClick={() =>
                    start(async () => {
                      const r = await startSelfSignAction(d.id);
                      if (r && !r.ok) setError(r.message);
                    })
                  }
                >
                  Select
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">
            You have no unsent documents to sign. Signed documents cannot be signed again; upload a
            new copy instead.
          </p>
        )}
        {error ? (
          <Alert tone="error" className="mt-3">
            {error}
          </Alert>
        ) : null}
      </Modal>

      <Modal open={picker === 'templates'} onClose={() => setPicker(null)} title="Use a Template">
        <label className="sr-only" htmlFor="tpl-search">
          Search templates
        </label>
        <input
          id="tpl-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search templates"
          className="mb-3 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
        <ul className="flex max-h-[50vh] flex-col divide-y divide-border overflow-y-auto">
          {shownTemplates.map((t) => (
            <li key={t.slug} className="flex items-center justify-between gap-3 py-2">
              <span>
                <span className="font-semibold text-heading">{t.title}</span>
                <span className="block text-xs">{t.category}</span>
              </span>
              <Button
                type="button"
                size="sm"
                loading={pending}
                onClick={() =>
                  start(async () => {
                    const r = await startFromTemplateAction(t.slug);
                    if (r && !r.ok) setError(r.message);
                  })
                }
              >
                Use
              </Button>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-text">
          A new copy is made for you; the template itself never changes. Templates are general
          starting points, not legal advice.
        </p>
        {error ? (
          <Alert tone="error" className="mt-3">
            {error}
          </Alert>
        ) : null}
      </Modal>

      <Modal open={picker === 'scan'} onClose={() => setPicker(null)} title="Scan Document">
        <p className="text-sm">
          Each photo becomes one page. Turn pages upright, retake or remove any, then use the scan.
        </p>
        <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {scans.map((s, i) => (
            <li
              key={s.url}
              className="flex flex-col items-center gap-2 rounded-xl border border-border p-2"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={s.url}
                alt={`Scanned page ${i + 1}`}
                className="h-32 w-auto object-contain"
                style={{ transform: `rotate(${s.rotate}deg)` }}
              />
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Rotate page ${i + 1}`}
                  onClick={() =>
                    setScans((x) =>
                      x.map((y, j) => (j === i ? { ...y, rotate: (y.rotate + 90) % 360 } : y)),
                    )
                  }
                >
                  <RotateCw className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove page ${i + 1}`}
                  onClick={() => setScans((x) => x.filter((_, j) => j !== i))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => camera.current?.click()}>
            <Camera className="size-4" aria-hidden />{' '}
            {scans.length ? 'Add or retake a page' : 'Take a photo'}
          </Button>
          <Button
            type="button"
            variant="gold"
            disabled={!scans.length}
            onClick={async () => {
              const bytes = await imagesToPdf(scans);
              const f = new File(
                [bytes as BlobPart],
                `Scan ${new Date().toLocaleDateString('en-CA')}.pdf`,
                {
                  type: 'application/pdf',
                },
              );
              setPicker(null);
              setScans([]);
              await choose(f);
            }}
          >
            Use this scan ({scans.length} page{scans.length === 1 ? '' : 's'})
          </Button>
        </div>
      </Modal>
    </div>
  );
}
