'use client';
import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Expand,
  FileText,
  Minus,
  Plus,
  Printer,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { usePdf, PageThumb } from '../../_components/pdf-thumbs';
import { PageCanvas, boxStyle } from '../../_components/page-editor';
import type { WorkflowView } from './api';
import { fileUrl } from './api';
import type { EditObject, Pen, Settings } from './settings';

export interface ViewerFile {
  id: string;
  name: string;
  group: string;
  pageCount: number;
}

export interface Overlay {
  tool: string;
  settings: Settings;
  pen: Pen | null;
  selected: number | null;
  onSelect: (i: number | null) => void;
  /** A box was drawn or clicked on page `page` (1-based). */
  onDraw: (page: number, box: { x: number; y: number; width: number; height: number }) => void;
  onPath: (page: number, points: [number, number][]) => void;
  /** Split "Extract pages": which pages are ticked (0-based). */
  onTogglePage?: (page: number) => void;
  /** Reorder Pages: moving a thumbnail onto another. */
  onMovePage?: (from: number, to: number) => void;
}

const BTN = 'rounded-md p-1.5 text-heading hover:bg-blush disabled:opacity-30';

/**
 * Page thumbnails, the live page view and its toolbar. Shows the real file the selected step
 * works on (never an illustration). Previews of placed items are overlays only; nothing is
 * applied until the person runs the tool.
 */
export function DocumentViewer({
  workflow,
  file,
  overlay,
  heading,
}: {
  workflow: WorkflowView;
  file: ViewerFile | null;
  overlay: Overlay | null;
  heading: React.ReactNode;
}) {
  const src = file && file.group === 'pdf' ? fileUrl(workflow.id, file.id) : null;
  const { pdf, error } = usePdf(src);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<number | 'width' | 'page'>('width');
  const frame = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [frameSize, setFrameSize] = useState({ w: 640, h: 760 });
  const [drag, setDrag] = useState<number | null>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setFrameSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pages = pdf?.numPages ?? 0;
  useEffect(() => {
    // Clamp after the file changes to one with fewer pages.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (pages && page > pages) setPage(pages);
  }, [pages, page]);

  // Reorder Pages previews the new order in the thumbnails.
  const order =
    overlay?.tool === 'organize' && Array.isArray(overlay.settings.pages)
      ? (overlay.settings.pages as { page: number; rotate?: number }[])
      : null;
  const thumbs = order ?? Array.from({ length: pages }, (_, i) => ({ page: i, rotate: 0 }));
  const picked =
    overlay?.tool === 'split' && overlay.settings.mode === 'select'
      ? new Set((overlay.settings.pages as number[]) ?? [])
      : null;

  const fitWidth = Math.max(280, frameSize.w - 48);
  const width =
    zoom === 'width'
      ? fitWidth
      : zoom === 'page'
        ? Math.max(240, Math.min(fitWidth, (frameSize.h - 40) / 1.3))
        : Math.round(fitWidth * zoom);
  const pct = Math.round((width / fitWidth) * 100);
  const setPct = (p: number) => setZoom(Math.min(3, Math.max(0.4, p / 100)));

  const objects =
    overlay?.tool === 'edit'
      ? ((overlay.settings.objects as EditObject[]) ?? [])
      : overlay?.tool === 'redact'
        ? ((overlay.settings.areas as EditObject[]) ?? [])
        : [];
  const drawMode: 'box' | 'path' | 'none' = !overlay?.pen
    ? 'none'
    : overlay.pen === 'ink'
      ? 'path'
      : 'box';

  return (
    <div className="grid min-h-[560px] grid-cols-1 gap-4 md:grid-cols-[112px_1fr]">
      <aside
        aria-label="Pages"
        className="hidden max-h-[760px] flex-col gap-2 overflow-y-auto rounded-2xl border border-border bg-white p-3 md:flex"
      >
        <p className="text-sm font-semibold text-heading">
          Pages ({pages || file?.pageCount || 0})
        </p>
        {pdf
          ? thumbs.map((t, i) => (
              <div
                key={`${t.page}-${i}`}
                draggable={Boolean(order && overlay?.onMovePage)}
                onDragStart={() => setDrag(i)}
                onDragOver={(e) => {
                  if (drag !== null) e.preventDefault();
                }}
                onDrop={() => {
                  if (drag !== null && drag !== i) overlay?.onMovePage?.(drag, i);
                  setDrag(null);
                }}
                className="flex items-start gap-1"
              >
                <span className="w-4 pt-1 text-xs text-slate-500">{i + 1}</span>
                <button
                  type="button"
                  aria-label={`Page ${i + 1}`}
                  aria-current={page === i + 1 ? 'page' : undefined}
                  onClick={() => {
                    if (picked) overlay?.onTogglePage?.(t.page);
                    setPage(t.page + 1);
                  }}
                  className={cn(
                    'relative rounded-md border-2 bg-white',
                    page === t.page + 1 && !order ? 'border-gold' : 'border-transparent',
                    picked?.has(t.page) && 'border-gold ring-2 ring-gold/40',
                  )}
                >
                  <PageThumb
                    pdf={pdf}
                    page={t.page}
                    rotate={t.rotate ?? 0}
                    width={72}
                    label={`Page ${t.page + 1}`}
                  />
                  {picked ? (
                    <span className="absolute right-1 top-1 rounded bg-white px-1 text-[10px] font-semibold text-heading">
                      {picked.has(t.page) ? '✓' : ''}
                    </span>
                  ) : null}
                </button>
              </div>
            ))
          : null}
      </aside>

      <section
        ref={shell}
        aria-label="Document viewer"
        className="flex min-w-0 flex-col rounded-2xl border border-border bg-white"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <div className="min-w-40 flex-1 basis-40 truncate font-serif text-base text-heading">
            {heading}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className={BTN}
              aria-label="Previous page"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
            >
              <ChevronLeft className="size-4" />
            </button>
            <input
              aria-label="Current page"
              className="h-8 w-10 rounded-md border border-border text-center text-sm"
              value={page}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (n >= 1 && n <= pages) setPage(n);
              }}
            />
            <span className="text-sm text-slate-500">of {pages || '–'}</span>
            <button
              type="button"
              className={BTN}
              aria-label="Next page"
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              disabled={page >= pages}
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-border px-1">
            <button
              type="button"
              className={BTN}
              aria-label="Zoom out"
              onClick={() => setPct(pct - 15)}
            >
              <Minus className="size-4" />
            </button>
            <select
              aria-label="Zoom"
              className="h-8 bg-transparent text-sm"
              value={typeof zoom === 'number' ? 'custom' : zoom}
              onChange={(e) =>
                setZoom(e.target.value === 'custom' ? 1 : (e.target.value as 'width'))
              }
            >
              <option value="width">Fit width</option>
              <option value="page">Fit page</option>
              <option value="custom">{pct}%</option>
            </select>
            <button
              type="button"
              className={BTN}
              aria-label="Zoom in"
              onClick={() => setPct(pct + 15)}
            >
              <Plus className="size-4" />
            </button>
          </div>
          <button
            type="button"
            className={BTN}
            aria-label="Full screen"
            onClick={() => void shell.current?.requestFullscreen?.().catch(() => undefined)}
          >
            <Expand className="size-4" />
          </button>
          {file ? (
            <>
              <a
                className={BTN}
                aria-label="Download this file"
                href={fileUrl(workflow.id, file.id, true)}
              >
                <Download className="size-4" />
              </a>
              <a
                className={BTN}
                aria-label="Print"
                href={fileUrl(workflow.id, file.id)}
                target="_blank"
                rel="noopener"
              >
                <Printer className="size-4" />
              </a>
            </>
          ) : null}
        </div>
        <div
          ref={frame}
          className="flex max-h-[760px] min-h-[520px] flex-1 justify-center overflow-auto bg-blush/60 p-6"
        >
          {!file ? (
            <p className="self-center text-sm text-slate-500">Upload a document to see it here.</p>
          ) : file.group !== 'pdf' ? (
            <div className="flex flex-col items-center gap-3 self-center text-center text-sm text-slate-600">
              <FileText className="size-10 text-slate-400" aria-hidden />
              <p className="max-w-sm">
                {file.name} is a{' '}
                {file.group === 'office' ? 'Word, Excel or PowerPoint' : file.group} file. It can’t
                be previewed here; add Convert to PDF to work on it with PDF tools.
              </p>
              <a className="text-primary underline" href={fileUrl(workflow.id, file.id, true)}>
                Download {file.name}
              </a>
            </div>
          ) : error ? (
            <p role="alert" className="self-center text-sm text-error">
              {error}
            </p>
          ) : !pdf ? (
            <p className="self-center text-sm text-slate-500" aria-live="polite">
              Preparing the preview…
            </p>
          ) : (
            <PageCanvas
              pdf={pdf}
              page={page}
              width={width}
              drawMode={drawMode}
              label={`Page ${page} of ${file.name}`}
              onDraw={(box) => overlay?.onDraw(page, box)}
              onPath={(pts) => overlay?.onPath(page, pts)}
            >
              {objects.map((o, i) =>
                o.page !== page ? null : (
                  <button
                    key={i}
                    type="button"
                    aria-label={`${o.type} ${i + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      overlay?.onSelect(overlay.selected === i ? null : i);
                    }}
                    className={cn(
                      'absolute overflow-hidden text-left',
                      overlay?.tool === 'redact'
                        ? 'bg-black/80'
                        : o.type === 'highlight'
                          ? 'bg-yellow-300/40'
                          : 'border border-dashed border-primary/60',
                      overlay?.selected === i && 'ring-2 ring-gold',
                    )}
                    style={boxStyle(o)}
                  >
                    {o.type === 'text' ? (
                      <span
                        className="block whitespace-pre-wrap leading-tight"
                        style={{
                          color: (o.color as string) ?? '#0D1B33',
                          fontSize: `${(((o.size as number) ?? 12) * width) / 612}px`,
                          fontWeight: o.bold ? 700 : 400,
                          fontStyle: o.italic ? 'italic' : 'normal',
                          textAlign: (o.align as 'left') ?? 'left',
                        }}
                      >
                        {(o.text as string) || 'Text'}
                      </span>
                    ) : o.type === 'check' ? (
                      <span className="block text-center text-heading">✓</span>
                    ) : o.type === 'ink' && Array.isArray(o.points) ? (
                      <InkPreview o={o} />
                    ) : null}
                  </button>
                ),
              )}
              {overlay?.tool === 'watermark' && overlay.settings.text ? (
                <WatermarkPreview s={overlay.settings} width={width} />
              ) : null}
            </PageCanvas>
          )}
        </div>
      </section>
    </div>
  );
}

function InkPreview({ o }: { o: EditObject }) {
  const pts = o.points as [number, number][];
  return (
    <svg
      className="absolute inset-0"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      width="100%"
      height="100%"
    >
      <polyline
        points={pts.map(([x, y]) => `${(x - o.x) / o.width},${(y - o.y) / o.height}`).join(' ')}
        fill="none"
        stroke={(o.color as string) ?? '#0D1B33'}
        strokeWidth={0.02}
      />
    </svg>
  );
}

const POS: Record<string, [number, number]> = {
  center: [0.5, 0.5],
  top_left: [0.15, 0.1],
  top_right: [0.85, 0.1],
  bottom_left: [0.15, 0.9],
  bottom_right: [0.85, 0.9],
};

/** An approximate on-screen preview; the exact result comes from the server when it runs. */
function WatermarkPreview({ s, width }: { s: Settings; width: number }) {
  const [x, y] = POS[(s.position as string) ?? 'center'] ?? [0.5, 0.5];
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute whitespace-nowrap font-bold"
      style={{
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        transform: `translate(-50%, -50%) rotate(${-((s.rotation as number) ?? -45)}deg)`,
        color: (s.color as string) ?? '#0D1B33',
        opacity: (s.opacity as number) ?? 0.25,
        fontSize: `${(((s.size as number) ?? 48) * width) / 612}px`,
      }}
    >
      {String(s.text)}
    </span>
  );
}
