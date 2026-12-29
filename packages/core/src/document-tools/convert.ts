import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import JSZip from 'jszip';
import { AppError } from '../errors';
import { extractText, openPdf, renderPage } from './render';

/** File kinds the tools accept, detected from the bytes (never only from the name). */
export type FileKind = 'pdf' | 'png' | 'jpeg' | 'docx' | 'xlsx' | 'pptx' | 'doc' | 'xls' | 'ppt';

export const KIND_MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpeg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
};
export const OFFICE_KINDS: FileKind[] = ['docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt'];
export const IMAGE_KINDS: FileKind[] = ['png', 'jpeg'];

const starts = (b: Uint8Array, m: number[]) => m.every((v, i) => b[i] === v);

export async function detectKind(bytes: Uint8Array, filename: string): Promise<FileKind | null> {
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46])) return 'pdf';
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (starts(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    // Office Open XML: a ZIP whose content types and main part say what it is.
    try {
      const zip = await JSZip.loadAsync(bytes);
      if (!zip.file('[Content_Types].xml')) return null;
      if (zip.file('word/document.xml')) return 'docx';
      if (zip.file('xl/workbook.xml')) return 'xlsx';
      if (zip.file('ppt/presentation.xml')) return 'pptx';
    } catch {
      return null;
    }
    return null;
  }
  // Legacy Office (OLE compound file); the extension says which application.
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (ext === 'doc') return 'doc';
    if (ext === 'xls') return 'xls';
    if (ext === 'ppt') return 'ppt';
  }
  return null;
}

export interface PageOptions {
  pageSize: 'fit' | 'letter' | 'a4';
  orientation: 'auto' | 'portrait' | 'landscape';
  /** Margin in PDF points (72 = 1 inch). */
  margin: number;
  fit: 'contain' | 'cover' | 'actual';
}
export const DEFAULT_PAGE_OPTIONS: PageOptions = {
  pageSize: 'letter',
  orientation: 'auto',
  margin: 36,
  fit: 'contain',
};

const SIZES = { letter: [612, 792], a4: [595.28, 841.89] } as const;

/** Images to one PDF, one image per page, with page size, orientation, margins and fit. */
export async function imagesToPdf(
  images: { bytes: Uint8Array; kind: 'png' | 'jpeg' }[],
  opts: PageOptions = DEFAULT_PAGE_OPTIONS,
  meta: { title?: string } = {},
) {
  const pdf = await PDFDocument.create();
  if (meta.title) pdf.setTitle(meta.title);
  pdf.setProducer('Signature Tender');
  for (const im of images) {
    const img = im.kind === 'png' ? await pdf.embedPng(im.bytes) : await pdf.embedJpg(im.bytes);
    const landscapeImg = img.width > img.height;
    let pw: number;
    let ph: number;
    if (opts.pageSize === 'fit') {
      pw = img.width + opts.margin * 2;
      ph = img.height + opts.margin * 2;
    } else {
      const [w, h] = SIZES[opts.pageSize];
      const land =
        opts.orientation === 'landscape' || (opts.orientation === 'auto' && landscapeImg);
      pw = land ? h : w;
      ph = land ? w : h;
    }
    const page = pdf.addPage([pw, ph]);
    const aw = Math.max(1, pw - opts.margin * 2);
    const ah = Math.max(1, ph - opts.margin * 2);
    let scale =
      opts.fit === 'actual'
        ? Math.min(1, aw / img.width, ah / img.height)
        : opts.fit === 'cover'
          ? Math.max(aw / img.width, ah / img.height)
          : Math.min(aw / img.width, ah / img.height);
    if (opts.pageSize === 'fit') scale = 1;
    const w = img.width * scale;
    const h = img.height * scale;
    page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  const bytes = await pdf.save();
  return { bytes, pageCount: pdf.getPageCount() };
}

/** Each selected page as an image. `dpi` is capped so a page never exceeds ~25 megapixels. */
export async function pdfToImages(
  bytes: Uint8Array,
  opts: { format: 'png' | 'jpeg'; dpi: number; pages?: number[] },
) {
  const doc = await openPdf(bytes);
  try {
    const list = opts.pages?.length
      ? [...new Set(opts.pages)].filter((p) => p >= 1 && p <= doc.numPages).sort((a, b) => a - b)
      : Array.from({ length: doc.numPages }, (_, i) => i + 1);
    if (!list.length) throw new AppError('invalid', 'Choose at least one page.');
    const out: { page: number; bytes: Uint8Array }[] = [];
    for (const n of list) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      let scale = opts.dpi / 72;
      const px = vp.width * vp.height * scale * scale;
      if (px > 25_000_000) scale = Math.sqrt(25_000_000 / (vp.width * vp.height));
      const r = await renderPage(doc, n, scale, opts.format);
      out.push({ page: n, bytes: r.bytes });
    }
    return out;
  } finally {
    await doc.destroy();
  }
}

/** Plain text, page by page, with page markers. Scanned pages have no text without OCR. */
export async function pdfToText(bytes: Uint8Array) {
  const t = await extractText(bytes);
  const text = t.pages.map((p) => `--- Page ${p.page} ---\n${p.text}`).join('\n\n');
  const empty = t.pages.filter((p) => !p.text).length;
  return { text, pages: t.numPages, emptyPages: empty };
}

/** Words WinAnsi (the standard PDF fonts) can encode; anything else becomes "?". */
export function winAnsi(s: string) {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, '?');
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  for (const para of text.split(/\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        lines.push(line);
        line = w;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/** A simple, readable PDF from text (headings marked with '# '). For AI outputs and previews. */
export async function textToPdf(
  title: string,
  body: string,
  opts: { banner?: string } = {},
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(winAnsi(title));
  pdf.setProducer('Signature Tender');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [W, H] = SIZES.letter;
  const M = 64;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
  };
  const draw = (t: string, f: PDFFont, size: number, color = rgb(0.05, 0.1, 0.2)) => {
    for (const line of wrap(winAnsi(t), f, size, W - M * 2)) {
      if (y < M + size) newPage();
      page.drawText(line, { x: M, y: y - size, size, font: f, color });
      y -= size * 1.45;
    }
  };
  if (opts.banner) {
    draw(opts.banner, bold, 9, rgb(0.6, 0.1, 0.1));
    y -= 6;
  }
  draw(title, bold, 18);
  y -= 8;
  for (const raw of body.split('\n')) {
    if (raw.startsWith('# ')) {
      y -= 6;
      draw(raw.slice(2), bold, 13);
    } else if (raw.startsWith('## ')) draw(raw.slice(3), bold, 11);
    else draw(raw, font, 10.5);
  }
  return { bytes: await pdf.save(), pageCount: pdf.getPageCount() };
}

/** Text inside an Office Open XML file (for previews and the mock provider). */
export async function officeText(bytes: Uint8Array, kind: FileKind): Promise<string> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const read = async (p: string) => (await zip.file(p)?.async('string')) ?? '';
    const strip = (xml: string) =>
      xml
        .replace(/<\/w:p>|<\/a:p>|<\/row>/g, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s+/g, '\n')
        .trim();
    if (kind === 'docx') return strip(await read('word/document.xml'));
    if (kind === 'xlsx') return strip(await read('xl/sharedStrings.xml'));
    if (kind === 'pptx') {
      const slides = Object.keys(zip.files)
        .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
        .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
      const parts: string[] = [];
      for (const s of slides) parts.push(strip(await read(s)));
      return parts.join('\n\n');
    }
  } catch {
    // fall through
  }
  return '';
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A minimal, valid .docx with one paragraph per line (mock provider output). */
export async function textToDocx(lines: string[]): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const paras = lines
    .map((l) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`)
    .join('');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr/></w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'uint8array' });
}

/** A minimal, valid .xlsx with one value per row in column A (mock provider output). */
export async function textToXlsx(lines: string[]): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  const rows = lines
    .map(
      (l, i) =>
        `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(l)}</t></is></c></row>`,
    )
    .join('');
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: 'uint8array' });
}
