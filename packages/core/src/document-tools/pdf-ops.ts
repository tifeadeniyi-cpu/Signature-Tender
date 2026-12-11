import { PDFDocument, degrees } from 'pdf-lib';
import { AppError } from '../errors';

/** One page of the result: which input file, which page (0-based) and extra clockwise turn. */
export interface PagePick {
  file: number;
  page: number;
  rotate?: 0 | 90 | 180 | 270;
}

export const ROTATIONS = [0, 90, 180, 270] as const;

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (doc.getPageCount() < 1) throw new Error('no pages');
    return doc;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/encrypt/i.test(msg))
      throw new AppError('invalid', 'A file is password-protected. Remove the password first.');
    throw new AppError('invalid', 'A file could not be read. It may be damaged.');
  }
}

function normalizeAngle(a: number): number {
  return (((Math.round(a / 90) * 90) % 360) + 360) % 360;
}

/**
 * Builds a new PDF from the chosen pages, in order, keeping page size and quality (pages are
 * copied, not re-rendered). Covers merge, reorder, rotate, delete and extract.
 */
export async function composePages(
  files: Uint8Array[],
  picks: PagePick[],
  meta: { title?: string } = {},
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  if (picks.length === 0) throw new AppError('invalid', 'The result would have no pages.');
  const sources = await Promise.all(files.map(load));
  const out = await PDFDocument.create();
  // Copy each source's pages once, in the order they are needed, then place them.
  const byFile = new Map<number, number[]>();
  for (const p of picks) {
    const src = sources[p.file];
    if (!src) throw new AppError('invalid', 'A page refers to a file that is not there.');
    if (!Number.isInteger(p.page) || p.page < 0 || p.page >= src.getPageCount())
      throw new AppError('invalid', 'A page number is out of range.');
    const list = byFile.get(p.file) ?? [];
    if (!list.includes(p.page)) list.push(p.page);
    byFile.set(p.file, list);
  }
  const copied = new Map<string, Awaited<ReturnType<PDFDocument['copyPages']>>[number]>();
  for (const [file, pages] of byFile) {
    const pagesCopied = await out.copyPages(sources[file]!, pages);
    pages.forEach((pg, i) => copied.set(`${file}:${pg}`, pagesCopied[i]!));
  }
  const used = new Set<string>();
  for (const p of picks) {
    const k = `${p.file}:${p.page}`;
    // The same page twice needs its own copy.
    const page = used.has(k)
      ? (await out.copyPages(sources[p.file]!, [p.page]))[0]!
      : copied.get(k)!;
    used.add(k);
    if (p.rotate) page.setRotation(degrees(normalizeAngle(page.getRotation().angle + p.rotate)));
    out.addPage(page);
  }
  if (meta.title) out.setTitle(meta.title);
  out.setProducer('Signature Tender Document Tools');
  out.setCreator('Signature Tender');
  const bytes = await out.save({ useObjectStreams: true });
  return { bytes, pageCount: out.getPageCount() };
}

/** Every page of every file, in file order. */
export async function mergePdfs(files: Uint8Array[], meta: { title?: string } = {}) {
  if (files.length < 2) throw new AppError('invalid', 'Add at least two PDFs to merge.');
  const counts = await Promise.all(files.map(async (f) => (await load(f)).getPageCount()));
  const picks: PagePick[] = counts.flatMap((n, file) =>
    Array.from({ length: n }, (_, page) => ({ file, page })),
  );
  return composePages(files, picks, meta);
}

export interface PageRange {
  /** 1-based, inclusive. */
  from: number;
  to: number;
}

/**
 * Parses "1-3, 5, 7-9" into ranges. Each comma-separated item becomes one output file when
 * splitting. Throws AppError('invalid') with a plain message.
 */
export function parseRanges(text: string, pageCount: number): PageRange[] {
  const items = text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) throw new AppError('invalid', 'Enter at least one page range.');
  if (items.length > 100) throw new AppError('invalid', 'Use at most 100 ranges.');
  return items.map((item) => {
    const m = /^(\d+)\s*(?:[-–]\s*(\d+|end))?$/i.exec(item);
    if (!m) throw new AppError('invalid', `"${item.slice(0, 20)}" is not a page range.`);
    const from = Number(m[1]);
    const to = m[2] ? (m[2].toLowerCase() === 'end' ? pageCount : Number(m[2])) : from;
    if (from < 1 || to < 1 || from > pageCount || to > pageCount)
      throw new AppError('invalid', `Pages go from 1 to ${pageCount}.`);
    if (to < from) throw new AppError('invalid', `"${item}" ends before it starts.`);
    return { from, to };
  });
}

/** One output file per range. */
export async function splitPdf(
  bytes: Uint8Array,
  ranges: PageRange[],
  meta: { title?: string } = {},
): Promise<{ bytes: Uint8Array; pageCount: number; range: PageRange }[]> {
  if (ranges.length === 0) throw new AppError('invalid', 'Enter at least one page range.');
  const out = [];
  for (const range of ranges) {
    const picks: PagePick[] = [];
    for (let p = range.from; p <= range.to; p++) picks.push({ file: 0, page: p - 1 });
    const part = await composePages([bytes], picks, meta);
    out.push({ ...part, range });
  }
  return out;
}

/** Ranges for "every page as its own file". */
export function everyPage(pageCount: number): PageRange[] {
  return Array.from({ length: pageCount }, (_, i) => ({ from: i + 1, to: i + 1 }));
}

/** Ranges for "every N pages". */
export function everyNPages(pageCount: number, n: number): PageRange[] {
  if (!Number.isInteger(n) || n < 1) throw new AppError('invalid', 'Choose a number of pages.');
  const out: PageRange[] = [];
  for (let from = 1; from <= pageCount; from += n)
    out.push({ from, to: Math.min(pageCount, from + n - 1) });
  return out;
}

export async function pageCountOf(bytes: Uint8Array): Promise<number> {
  return (await load(bytes)).getPageCount();
}
