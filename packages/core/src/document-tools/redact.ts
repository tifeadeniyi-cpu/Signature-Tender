import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { AppError } from '../errors';
import { extractText, openPdf, renderPageWithBoxes } from './render';

/**
 * True redaction. Every page with a redaction is rebuilt from a rendered image with the areas
 * painted black, so the removed text, images and vector content are not in the output at all
 * (nothing to copy, search, extract or uncover). Other pages are copied unchanged. The output is
 * a new document without the original's metadata, outline, attachments or scripts, and it is
 * checked by extracting its text before it is returned.
 *
 * Trade-off (shown to the person): redacted pages become images, so their remaining text is no
 * longer selectable or searchable.
 */

const frac = z.number().min(0).max(1);
export const redactSchema = z.object({
  areas: z
    .array(
      z.object({
        page: z.number().int().min(1),
        x: frac,
        y: frac,
        width: z.number().gt(0).max(1),
        height: z.number().gt(0).max(1),
      }),
    )
    .min(1, 'Mark at least one area to redact.')
    .max(2000),
  /** Words searched for (used only to verify they are gone from the redacted pages). */
  terms: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  confirm: z.literal(true, { message: 'Confirm that the redaction is permanent.' }),
  /** Rendering resolution for redacted pages, in dpi. */
  dpi: z.number().int().min(100).max(300).default(150),
});
export type RedactOptions = z.input<typeof redactSchema>;

/** Areas (page fractions) where search terms appear, from the text layer. */
export async function findTerms(bytes: Uint8Array, terms: string[]) {
  const t = await extractText(bytes);
  const hits: {
    page: number;
    term: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[] = [];
  for (const p of t.pages)
    for (const it of p.items) {
      const lower = it.str.toLowerCase();
      for (const term of terms) {
        const q = term.toLowerCase();
        let at = lower.indexOf(q);
        while (at !== -1) {
          const len = Math.max(1, it.str.length);
          hits.push({
            page: p.page,
            term,
            x: Math.max(0, it.x + (it.width * at) / len),
            y: Math.max(0, it.y),
            width: Math.min(1, (it.width * q.length) / len + 0.002),
            height: Math.min(1, it.height),
          });
          at = lower.indexOf(q, at + q.length);
        }
      }
    }
  return hits;
}

export async function redactPdf(bytes: Uint8Array, raw: RedactOptions) {
  const o = redactSchema.parse(raw);
  const src = await PDFDocument.load(bytes);
  const pageCount = src.getPageCount();
  if (o.areas.some((a) => a.page > pageCount))
    throw new AppError('invalid', 'A redaction is on a page that does not exist.');
  const byPage = new Map<number, typeof o.areas>();
  for (const a of o.areas) byPage.set(a.page, [...(byPage.get(a.page) ?? []), a]);

  const out = await PDFDocument.create();
  out.setProducer('Signature Tender');
  out.setCreator('Signature Tender Redact PDF');
  const doc = await openPdf(bytes);
  try {
    for (let n = 1; n <= pageCount; n++) {
      const boxes = byPage.get(n);
      if (!boxes) {
        const [copied] = await out.copyPages(src, [n - 1]);
        out.addPage(copied!);
        continue;
      }
      const r = await renderPageWithBoxes(doc, n, o.dpi / 72, boxes);
      const img = await out.embedPng(r.bytes);
      const page = out.addPage([r.pointWidth, r.pointHeight]);
      page.drawImage(img, { x: 0, y: 0, width: r.pointWidth, height: r.pointHeight });
    }
  } finally {
    await doc.destroy();
  }
  const result = await out.save();

  // Verify: redacted pages carry no text at all, and searched terms are gone from them.
  const check = await extractText(result);
  for (const n of byPage.keys()) {
    const p = check.pages.find((x) => x.page === n);
    if (p && p.text.trim()) throw new Error(`Redaction check failed on page ${n}`);
  }
  const remaining = (o.terms ?? []).filter((t) =>
    check.pages.some((p) => byPage.has(p.page) && p.text.toLowerCase().includes(t.toLowerCase())),
  );
  if (remaining.length) throw new Error('Redaction check failed: a term is still present');
  return {
    bytes: result,
    pageCount,
    redactedPages: [...byPage.keys()].sort((a, b) => a - b),
    areas: o.areas.length,
  };
}
