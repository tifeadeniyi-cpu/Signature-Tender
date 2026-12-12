'use client';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { cn } from '@/lib/cn';

export interface Box {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * One page drawn large with an overlay for placing boxes. Coordinates are fractions of the page
 * (top-left origin), matching what the server applies. Drag to draw; click a box to select it.
 */
export function PageCanvas({
  pdf,
  page,
  width = 680,
  children,
  onDraw,
  onPath,
  drawMode,
  label,
}: {
  pdf: PDFDocumentProxy;
  /** 1-based. */
  page: number;
  width?: number;
  children?: React.ReactNode;
  onDraw?: (box: Omit<Box, 'page'>) => void;
  onPath?: (points: [number, number][]) => void;
  drawMode: 'box' | 'path' | 'none';
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null,
  );
  const [path, setPath] = useState<[number, number][] | null>(null);

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    void pdf.getPage(page).then((p) => {
      if (cancelled || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      const vp = p.getViewport({ scale: width / base.width });
      const dpr = window.devicePixelRatio || 1;
      const c = canvas.current;
      c.width = Math.floor(vp.width * dpr);
      c.height = Math.floor(vp.height * dpr);
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
      setSize({ w: vp.width, h: vp.height });
      task = p.render({
        canvas: c,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page, width]);

  const pos = (e: React.PointerEvent) => {
    const r = overlay.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  return (
    <div
      className="relative inline-block shadow-card"
      style={size ? { width: size.w, height: size.h } : undefined}
    >
      <canvas ref={canvas} role="img" aria-label={label} className="block bg-white" />
      <div
        ref={overlay}
        data-testid="page-overlay"
        className={cn('absolute inset-0', drawMode !== 'none' && 'cursor-crosshair touch-none')}
        onPointerDown={(e) => {
          if (drawMode === 'none' || e.target !== overlay.current) return;
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          const p = pos(e);
          if (drawMode === 'path') setPath([[p.x, p.y]]);
          else setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        }}
        onPointerMove={(e) => {
          const p = pos(e);
          if (path) setPath([...path, [p.x, p.y]]);
          else if (draft) setDraft({ ...draft, x1: p.x, y1: p.y });
        }}
        onPointerUp={() => {
          if (path) {
            if (path.length > 1) onPath?.(path);
            setPath(null);
          } else if (draft) {
            const x = Math.min(draft.x0, draft.x1);
            const y = Math.min(draft.y0, draft.y1);
            const w = Math.abs(draft.x1 - draft.x0);
            const h = Math.abs(draft.y1 - draft.y0);
            // A click without a drag places a default-size box.
            onDraw?.(
              w < 0.01 && h < 0.01
                ? { x, y, width: 0.25, height: 0.04 }
                : { x, y, width: w, height: h },
            );
            setDraft(null);
          }
        }}
      >
        {children}
        {draft ? (
          <div
            className="pointer-events-none absolute border-2 border-dashed border-primary bg-primary/10"
            style={{
              left: `${Math.min(draft.x0, draft.x1) * 100}%`,
              top: `${Math.min(draft.y0, draft.y1) * 100}%`,
              width: `${Math.abs(draft.x1 - draft.x0) * 100}%`,
              height: `${Math.abs(draft.y1 - draft.y0) * 100}%`,
            }}
          />
        ) : null}
        {path && size ? (
          <svg
            className="pointer-events-none absolute inset-0"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            width="100%"
            height="100%"
          >
            <polyline
              points={path.map((p) => p.join(',')).join(' ')}
              fill="none"
              stroke="#0D1B33"
              strokeWidth={0.003}
            />
          </svg>
        ) : null}
      </div>
    </div>
  );
}

export function boxStyle(b: Omit<Box, 'page'>): React.CSSProperties {
  return {
    left: `${b.x * 100}%`,
    top: `${b.y * 100}%`,
    width: `${b.width * 100}%`,
    height: `${b.height * 100}%`,
  };
}
