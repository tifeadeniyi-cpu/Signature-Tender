'use client';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/** Loads a PDF from an authorized route once (never cached by the browser). */
export function usePdf(src: string | null) {
  const [state, setState] = useState<{
    src: string;
    pdf: PDFDocumentProxy | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    import('pdfjs-dist')
      .then(async (pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const res = await fetch(src, { cache: 'no-store' });
        if (!res.ok) throw new Error('The file could not be loaded.');
        const data = new Uint8Array(await res.arrayBuffer());
        doc = await pdfjs.getDocument({ data }).promise;
        if (cancelled) return doc.loadingTask.destroy();
        setState({ src, pdf: doc, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setState({
            src,
            pdf: null,
            error: e instanceof Error ? e.message : 'The file could not be loaded.',
          });
      });
    return () => {
      cancelled = true;
      void doc?.loadingTask.destroy();
    };
  }, [src]);
  // Ignore results that belong to an earlier file.
  const current = state && state.src === src ? state : null;
  return { pdf: current?.pdf ?? null, error: current?.error ?? null };
}

/**
 * One page drawn small. Renders only once it scrolls near view, so long documents stay fast.
 * `rotate` is the extra clockwise turn the person has applied (on top of the page's own).
 */
export function PageThumb({
  pdf,
  page,
  rotate = 0,
  width = 132,
  label,
}: {
  pdf: PDFDocumentProxy;
  /** 0-based page index. */
  page: number;
  rotate?: number;
  width?: number;
  label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [ratio, setRatio] = useState(11 / 8.5);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    void pdf.getPage(page + 1).then((p) => {
      if (cancelled || !canvas.current) return;
      const rotation = (p.rotate + rotate + 360) % 360;
      const base = p.getViewport({ scale: 1, rotation });
      const viewport = p.getViewport({ scale: width / base.width, rotation });
      const dpr = window.devicePixelRatio || 1;
      const c = canvas.current;
      c.width = Math.floor(viewport.width * dpr);
      c.height = Math.floor(viewport.height * dpr);
      c.style.width = `${viewport.width}px`;
      c.style.height = `${viewport.height}px`;
      setRatio(viewport.height / viewport.width);
      task = p.render({
        canvas: c,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page, rotate, width, visible]);

  return (
    <div
      ref={box}
      className="flex items-center justify-center bg-white"
      style={{ width, minHeight: Math.round(width * Math.min(ratio, 1.6)) }}
    >
      <canvas ref={canvas} role="img" aria-label={label} />
    </div>
  );
}
