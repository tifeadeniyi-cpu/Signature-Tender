import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Server-side PDF rendering and text extraction with PDF.js (Apache-2.0) and @napi-rs/canvas
 * (MIT). Used by Convert from PDF (images, text), Redact PDF (rasterizing redacted pages) and the
 * AI tools (text for the model). Scripts in PDFs are never run (isEvalSupported: false).
 */

const require_ = createRequire(import.meta.url);

function standardFontDataUrl() {
  try {
    const pkg = require_.resolve('pdfjs-dist/package.json');
    return path.join(path.dirname(pkg), 'standard_fonts') + path.sep;
  } catch {
    return undefined;
  }
}

type PdfjsDoc = {
  numPages: number;
  getPage: (n: number) => Promise<PdfjsPage>;
  destroy: () => Promise<void>;
};
type PdfjsPage = {
  getViewport: (o: { scale: number }) => { width: number; height: number; transform: number[] };
  getTextContent: () => Promise<{
    items: { str?: string; transform?: number[]; width?: number; height?: number }[];
  }>;
  render: (o: Record<string, unknown>) => { promise: Promise<void> };
};

export async function openPdf(bytes: Uint8Array, password?: string): Promise<PdfjsDoc> {
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
    getDocument: (o: Record<string, unknown>) => {
      promise: Promise<Omit<PdfjsDoc, 'destroy'>>;
      destroy: () => Promise<void>;
    };
  };
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: standardFontDataUrl(),
    ...(password ? { password } : {}),
  });
  const doc = await task.promise;
  // In PDF.js 6 the loading task owns cleanup.
  return Object.assign(doc, { destroy: () => task.destroy() });
}

/** One page as an image. `scale` is pixels per PDF point (2 ≈ 144 dpi). */
export async function renderPage(
  doc: PdfjsDoc,
  pageNumber: number,
  scale: number,
  format: 'png' | 'jpeg' = 'png',
  quality = 0.9,
): Promise<{
  bytes: Uint8Array;
  width: number;
  height: number;
  pointWidth: number;
  pointHeight: number;
}> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale });
  const canvas = createCanvas(
    Math.max(1, Math.round(vp.width)),
    Math.max(1, Math.round(vp.height)),
  );
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
  const bytes =
    format === 'png'
      ? canvas.toBuffer('image/png')
      : canvas.toBuffer('image/jpeg', Math.round(quality * 100));
  return {
    bytes: new Uint8Array(bytes),
    width: canvas.width,
    height: canvas.height,
    pointWidth: base.width,
    pointHeight: base.height,
  };
}

/** A page rendered with black boxes painted over the given areas (fractions of the page). */
export async function renderPageWithBoxes(
  doc: PdfjsDoc,
  pageNumber: number,
  scale: number,
  boxes: { x: number; y: number; width: number; height: number }[],
) {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const r = await renderPage(doc, pageNumber, scale, 'png');
  const img = await loadImage(Buffer.from(r.bytes));
  const canvas = createCanvas(r.width, r.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = '#000000';
  for (const b of boxes)
    ctx.fillRect(
      Math.floor(b.x * r.width) - 1,
      Math.floor(b.y * r.height) - 1,
      Math.ceil(b.width * r.width) + 2,
      Math.ceil(b.height * r.height) + 2,
    );
  return { ...r, bytes: new Uint8Array(canvas.toBuffer('image/png')) };
}

export interface TextItem {
  str: string;
  /** Position as fractions of the page, top-left origin. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Text of each page, with positions (for search-to-redact). */
export async function extractText(bytes: Uint8Array, maxPages = 2000) {
  const doc = await openPdf(bytes);
  try {
    const pages: { page: number; text: string; items: TextItem[] }[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items: TextItem[] = [];
      for (const it of tc.items) {
        if (!it.str || !it.transform) continue;
        const [, , , d, e, f] = it.transform as number[];
        const h = Math.abs(d ?? 10) || 10;
        items.push({
          str: it.str,
          x: (e ?? 0) / vp.width,
          y: 1 - ((f ?? 0) + h) / vp.height,
          width: (it.width ?? 0) / vp.width,
          height: (h * 1.2) / vp.height,
        });
      }
      pages.push({
        page: n,
        text: items
          .map((i) => i.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
        items,
      });
    }
    return { numPages: doc.numPages, pages };
  } finally {
    await doc.destroy();
  }
}
