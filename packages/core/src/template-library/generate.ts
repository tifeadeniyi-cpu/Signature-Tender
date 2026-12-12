import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { REVIEW_NOTICE, type LibraryEntry, type TemplateVariable } from './content';

/**
 * Builds the real PDF for a library template from its written content, and records exactly where
 * each fill-in value and signing field sits. Deterministic: the same entry gives the same bytes.
 */

export interface Placement {
  page: number;
  /** Fractions of the page; y from the top, like signing fields. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VariablePlacement extends Placement {
  key: string;
}

export interface GeneratedField extends Placement {
  roleKey: string;
  type: 'signature' | 'date_signed' | 'name';
  required: boolean;
}

export interface GeneratedTemplate {
  bytes: Uint8Array;
  pageCount: number;
  variables: VariablePlacement[];
  fields: GeneratedField[];
}

const W = 612;
const H = 792;
const M = 64;
const NAVY = rgb(0.05, 0.106, 0.2);
const GREY = rgb(0.35, 0.38, 0.45);
const LINE = rgb(0.72, 0.74, 0.78);

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

const frac = (page: number, x: number, yTop: number, w: number, h: number): Placement => ({
  page,
  x: round(x / W),
  y: round(yTop / H),
  width: round(w / W),
  height: round(h / H),
});
const round = (n: number) => Math.round(n * 10000) / 10000;

export async function generateLibraryPdf(entry: LibraryEntry): Promise<GeneratedTemplate> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(entry.title);
  pdf.setAuthor('Signature Tender');
  pdf.setProducer('Signature Tender template library');
  pdf.setSubject(REVIEW_NOTICE);
  pdf.setCreationDate(new Date(Date.UTC(2026, 0, 1)));
  pdf.setModificationDate(new Date(Date.UTC(2026, 0, 1)));
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const sansBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const pages: PDFPage[] = [];
  let page = pdf.addPage([W, H]);
  pages.push(page);
  let y = H - M; // baseline cursor (pdf coordinates, from bottom)
  const newPage = () => {
    page = pdf.addPage([W, H]);
    pages.push(page);
    y = H - M;
  };
  const need = (h: number) => {
    if (y - h < M + 24) newPage();
  };
  const text = (s: string, x: number, size: number, font: PDFFont, color = NAVY) =>
    page.drawText(s, { x, y, size, font, color });

  // Title block
  text(entry.title, M, 22, serifBold);
  y -= 18;
  for (const l of wrap(entry.description, sans, 9.5, W - 2 * M)) {
    y -= 12;
    text(l, M, 9.5, sans, GREY);
  }
  y -= 14;
  page.drawRectangle({
    x: M,
    y: y - 34,
    width: W - 2 * M,
    height: 40,
    color: rgb(1, 0.976, 0.949),
    borderColor: rgb(0.85, 0.69, 0.41),
    borderWidth: 0.6,
  });
  let ny = y - 8;
  for (const l of wrap(REVIEW_NOTICE, sans, 7.5, W - 2 * M - 16)) {
    page.drawText(l, { x: M + 8, y: ny, size: 7.5, font: sans, color: GREY });
    ny -= 9.5;
  }
  y -= 54;

  // Key Terms: one labelled line per fill-in value; values are stamped on these lines.
  const variables: VariablePlacement[] = [];
  text('Key Terms', M, 13, serifBold);
  y -= 8;
  const labelW = 190;
  for (const variable of entry.variables) {
    const lines = variable.type === 'long_text' || variable.type === 'address' ? 3 : 1;
    const rowH = 18 * lines;
    need(rowH + 6);
    y -= 18;
    page.drawText(`${variable.label}${variable.required ? '' : ' (optional)'}`, {
      x: M,
      y,
      size: 9.5,
      font: sansBold,
      color: NAVY,
    });
    const x = M + labelW;
    const width = W - M - x;
    for (let i = 0; i < lines; i++) {
      const ly = y - 3 - i * 18;
      page.drawLine({
        start: { x, y: ly },
        end: { x: x + width, y: ly },
        thickness: 0.5,
        color: LINE,
      });
    }
    const top = H - (y + 11);
    variables.push({ key: variable.key, ...frac(pages.length, x, top, width, rowH - 2) });
    y -= rowH - 18;
  }
  y -= 18;

  // Body
  for (const [i, s] of entry.sections.entries()) {
    need(40);
    y -= 14;
    text(`${i + 1}. ${s.heading}`, M, 12, serifBold);
    for (const para of s.body) {
      const lines = wrap(para, serif, 11, W - 2 * M);
      for (const l of lines) {
        need(16);
        y -= 15;
        text(l, M, 11, serif);
      }
      y -= 6;
    }
  }

  // Signature blocks for people who sign or approve.
  const fields: GeneratedField[] = [];
  const signing = entry.roles.filter((r) => r.role !== 'cc');
  need(30);
  y -= 22;
  text('Signatures', M, 13, serifBold);
  for (const role of signing) {
    need(118);
    y -= 26;
    text(role.label, M, 11, sansBold);
    const rows: [string, GeneratedField['type'], number][] = [
      ['Signature', 'signature', 34],
      ['Name', 'name', 18],
      ['Date', 'date_signed', 18],
    ];
    for (const [label, type, h] of rows) {
      y -= h + 6;
      page.drawText(label, { x: M, y: y + 2, size: 9, font: sans, color: GREY });
      const x = M + 70;
      const width = 240;
      page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: 0.6, color: NAVY });
      fields.push({
        roleKey: role.key,
        type,
        required: true,
        ...frac(pages.length, x, H - (y + h), width, h),
      });
    }
  }

  // Footer on every page.
  const n = pages.length;
  pages.forEach((p, i) => {
    p.drawText(`${entry.title}  ·  Signature Tender template  ·  Page ${i + 1} of ${n}`, {
      x: M,
      y: 32,
      size: 7.5,
      font: sans,
      color: GREY,
    });
  });

  return { bytes: await pdf.save({ useObjectStreams: false }), pageCount: n, variables, fields };
}

// ---------------------------------------------------------------------------------------------
// Fill-in values

export function formatValue(v: TemplateVariable, raw: string, locale = 'en-US', currency = 'USD') {
  const s = raw.trim();
  if (!s) return '';
  if (v.type === 'currency') {
    const n = Number(s.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n)
      ? new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n)
      : s;
  }
  if (v.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [yy, mm, dd] = s.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(yy!, mm! - 1, dd!)),
    );
  }
  if (v.type === 'checkbox') return s === 'true' || s === 'on' || s === 'yes' ? 'Yes' : 'No';
  return s;
}

/** Characters the PDF's standard font cannot print (checked before stamping). */
export function unprintable(s: string, font: PDFFont): string[] {
  const bad = new Set<string>();
  for (const ch of s) {
    if (ch === '\n') continue;
    try {
      font.encodeText(ch);
    } catch {
      bad.add(ch);
    }
  }
  return [...bad];
}

/**
 * Prints the filled-in values on a copy of the template PDF. The template's own bytes are never
 * changed; the caller stores the result as the new document.
 */
export async function stampValues(
  source: Uint8Array,
  placements: VariablePlacement[],
  values: Record<string, string>,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = pdf.getPages();
  for (const p of placements) {
    const value = values[p.key];
    if (!value) continue;
    const page = pages[p.page - 1];
    if (!page) continue;
    const { width: pw, height: ph } = page.getSize();
    const x = p.x * pw + 2;
    const w = p.width * pw - 4;
    const top = ph - p.y * ph;
    const size = 10;
    const lines = wrap(value, font, size, w).slice(
      0,
      Math.max(1, Math.floor((p.height * ph) / 18)),
    );
    lines.forEach((l, i) =>
      page.drawText(l, { x, y: top - 12 - i * 18, size, font, color: rgb(0.06, 0.1, 0.25) }),
    );
  }
  return pdf.save({ useObjectStreams: false });
}

export async function standardFontFor(): Promise<PDFFont> {
  const pdf = await PDFDocument.create();
  return pdf.embedFont(StandardFonts.Helvetica);
}
