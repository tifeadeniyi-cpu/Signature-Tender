import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  LineCapStyle,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import { z } from 'zod';
import { AppError } from '../errors';
import { winAnsi } from './convert';

/**
 * Overlays drawn on top of existing pages with pdf-lib: watermarks, page numbers and the Edit PDF
 * objects. Existing page content is never rewritten; this is "add and annotate", not text
 * replacement.
 */

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const frac = z.number().min(0).max(1);
export const FONT_FAMILIES = ['helvetica', 'times', 'courier'] as const;

function color(h: string) {
  const n = parseInt(h.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

async function fontFor(
  pdf: PDFDocument,
  cache: Map<string, PDFFont>,
  family: (typeof FONT_FAMILIES)[number],
  bold = false,
  italic = false,
) {
  const key = `${family}${bold ? 'b' : ''}${italic ? 'i' : ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const map: Record<string, StandardFonts> = {
    helvetica: StandardFonts.Helvetica,
    helveticab: StandardFonts.HelveticaBold,
    helveticai: StandardFonts.HelveticaOblique,
    helveticabi: StandardFonts.HelveticaBoldOblique,
    times: StandardFonts.TimesRoman,
    timesb: StandardFonts.TimesRomanBold,
    timesi: StandardFonts.TimesRomanItalic,
    timesbi: StandardFonts.TimesRomanBoldItalic,
    courier: StandardFonts.Courier,
    courierb: StandardFonts.CourierBold,
    courieri: StandardFonts.CourierOblique,
    courierbi: StandardFonts.CourierBoldOblique,
  };
  const f = await pdf.embedFont(map[key]!);
  cache.set(key, f);
  return f;
}

/** Pages a watermark applies to: all, a set, or a range text like "1-3, 6". 1-based. */
export function pagesFromScope(
  scope: { mode: 'all' | 'selected' | 'range'; pages?: number[]; range?: string },
  pageCount: number,
): number[] {
  if (scope.mode === 'all') return Array.from({ length: pageCount }, (_, i) => i + 1);
  if (scope.mode === 'selected')
    return [...new Set(scope.pages ?? [])]
      .filter((p) => p >= 1 && p <= pageCount)
      .sort((a, b) => a - b);
  const out = new Set<number>();
  for (const part of (scope.range ?? '').split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) {
      if (part.trim()) throw new AppError('invalid', `“${part.trim()}” is not a page or range.`);
      continue;
    }
    const a = Number(m[1]);
    const b = Number(m[2] ?? m[1]);
    if (a < 1 || b > pageCount || a > b)
      throw new AppError('invalid', `Pages must be between 1 and ${pageCount}.`);
    for (let p = a; p <= b; p++) out.add(p);
  }
  return [...out].sort((x, y) => x - y);
}

export const watermarkSchema = z.object({
  kind: z.enum(['text', 'image']),
  text: z.string().trim().max(120).optional(),
  font: z.enum(FONT_FAMILIES).default('helvetica'),
  bold: z.boolean().default(true),
  size: z.number().min(6).max(200).default(48),
  color: hex.default('#0D1B33'),
  opacity: z.number().min(0.05).max(1).default(0.25),
  rotation: z.number().min(-180).max(180).default(-45),
  /** Image watermark (PNG or JPEG), as base64. Width as a fraction of the page width. */
  imageBase64: z.string().max(2_000_000).optional(),
  imageWidth: frac.default(0.4),
  position: z.enum(['center', 'top_left', 'top_right', 'bottom_left', 'bottom_right', 'custom']),
  x: frac.default(0.5),
  y: frac.default(0.5),
  scope: z.object({
    mode: z.enum(['all', 'selected', 'range']),
    pages: z.array(z.number().int().min(1)).max(5000).optional(),
    range: z.string().max(500).optional(),
  }),
});
export type WatermarkOptions = z.infer<typeof watermarkSchema>;

const POS: Record<string, [number, number]> = {
  center: [0.5, 0.5],
  top_left: [0.15, 0.1],
  top_right: [0.85, 0.1],
  bottom_left: [0.15, 0.9],
  bottom_right: [0.85, 0.9],
};

/** Draws a watermark centred on (cx, cy) in page fractions (top-left origin). */
function centre(page: PDFPage, o: WatermarkOptions) {
  const { width, height } = page.getSize();
  const [fx, fy] = o.position === 'custom' ? [o.x, o.y] : POS[o.position]!;
  return { cx: fx * width, cy: (1 - fy) * height, width, height };
}

export async function applyWatermark(bytes: Uint8Array, raw: WatermarkOptions) {
  const o = watermarkSchema.parse(raw);
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages();
  const targets = pagesFromScope(o.scope, pages.length);
  if (!targets.length) throw new AppError('invalid', 'Choose at least one page.');
  const fonts = new Map<string, PDFFont>();
  let image: Awaited<ReturnType<PDFDocument['embedPng']>> | null = null;
  if (o.kind === 'image') {
    if (!o.imageBase64) throw new AppError('invalid', 'Choose an image for the watermark.');
    const img = Buffer.from(o.imageBase64, 'base64');
    if (img[0] === 0x89 && img[1] === 0x50) image = await pdf.embedPng(img);
    else if (img[0] === 0xff && img[1] === 0xd8) image = await pdf.embedJpg(img);
    else throw new AppError('invalid', 'The watermark image must be a PNG or JPG.');
  } else if (!o.text) throw new AppError('invalid', 'Enter the watermark text.');
  for (const n of targets) {
    const page = pages[n - 1]!;
    const { cx, cy, width } = centre(page, o);
    const rad = (o.rotation * Math.PI) / 180;
    if (image) {
      const w = width * o.imageWidth;
      const h = (image.height / image.width) * w;
      // Rotate about the centre: offset the anchor (bottom-left) by the rotated half size.
      const dx = (w / 2) * Math.cos(rad) - (h / 2) * Math.sin(rad);
      const dy = (w / 2) * Math.sin(rad) + (h / 2) * Math.cos(rad);
      page.drawImage(image, {
        x: cx - dx,
        y: cy - dy,
        width: w,
        height: h,
        rotate: degrees(o.rotation),
        opacity: o.opacity,
      });
    } else {
      const font = await fontFor(pdf, fonts, o.font, o.bold);
      const text = winAnsi(o.text!);
      const tw = font.widthOfTextAtSize(text, o.size);
      const th = font.heightAtSize(o.size) * 0.7;
      const dx = (tw / 2) * Math.cos(rad) - (th / 2) * Math.sin(rad);
      const dy = (tw / 2) * Math.sin(rad) + (th / 2) * Math.cos(rad);
      page.drawText(text, {
        x: cx - dx,
        y: cy - dy,
        size: o.size,
        font,
        color: color(o.color),
        opacity: o.opacity,
        rotate: degrees(o.rotation),
      });
    }
  }
  return { bytes: await pdf.save(), pageCount: pages.length, pagesMarked: targets.length };
}

export const pageNumberSchema = z.object({
  position: z.enum([
    'bottom_center',
    'bottom_right',
    'bottom_left',
    'top_center',
    'top_right',
    'top_left',
  ]),
  format: z.enum(['n', 'page_n', 'n_of_total', 'page_n_of_total']),
  start: z.number().int().min(1).max(100000).default(1),
  size: z.number().min(6).max(36).default(10),
  color: hex.default('#0D1B33'),
  font: z.enum(FONT_FAMILIES).default('helvetica'),
  scope: watermarkSchema.shape.scope,
});
export type PageNumberOptions = z.infer<typeof pageNumberSchema>;

export async function addPageNumbers(bytes: Uint8Array, raw: PageNumberOptions) {
  const o = pageNumberSchema.parse(raw);
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages();
  const targets = pagesFromScope(o.scope, pages.length);
  const font = await fontFor(pdf, new Map(), o.font);
  const total = targets.length;
  targets.forEach((n, i) => {
    const page = pages[n - 1]!;
    const { width, height } = page.getSize();
    const k = o.start + i;
    const last = o.start + total - 1;
    const text =
      o.format === 'n'
        ? `${k}`
        : o.format === 'page_n'
          ? `Page ${k}`
          : o.format === 'n_of_total'
            ? `${k} of ${last}`
            : `Page ${k} of ${last}`;
    const tw = font.widthOfTextAtSize(text, o.size);
    const m = 28;
    const x = o.position.endsWith('left')
      ? m
      : o.position.endsWith('right')
        ? width - m - tw
        : (width - tw) / 2;
    const y = o.position.startsWith('top') ? height - m - o.size : m;
    page.drawText(text, { x, y, size: o.size, font, color: color(o.color) });
  });
  return { bytes: await pdf.save(), pageCount: pages.length, pagesMarked: targets.length };
}

// ---------------------------------------------------------------------------------------------
// Edit PDF objects

const base = { page: z.number().int().min(1), x: frac, y: frac, width: frac, height: frac };
export const editObjectSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    ...base,
    text: z.string().max(2000),
    font: z.enum(FONT_FAMILIES).default('helvetica'),
    size: z.number().min(4).max(144).default(12),
    color: hex.default('#0D1B33'),
    bold: z.boolean().default(false),
    italic: z.boolean().default(false),
    align: z.enum(['left', 'center', 'right']).default('left'),
    opacity: z.number().min(0.05).max(1).default(1),
    background: hex.nullable().default(null),
  }),
  z.object({
    type: z.literal('image'),
    ...base,
    imageBase64: z.string().max(4_000_000),
    opacity: z.number().min(0.05).max(1).default(1),
  }),
  z.object({
    type: z.literal('rect'),
    ...base,
    stroke: hex.nullable().default('#0D1B33'),
    fill: hex.nullable().default(null),
    strokeWidth: z.number().min(0).max(20).default(2),
    opacity: z.number().min(0.05).max(1).default(1),
  }),
  z.object({
    type: z.literal('ellipse'),
    ...base,
    stroke: hex.nullable().default('#0D1B33'),
    fill: hex.nullable().default(null),
    strokeWidth: z.number().min(0).max(20).default(2),
    opacity: z.number().min(0.05).max(1).default(1),
  }),
  z.object({
    type: z.literal('line'),
    ...base,
    color: hex.default('#0D1B33'),
    strokeWidth: z.number().min(0.5).max(20).default(2),
  }),
  z.object({
    type: z.literal('highlight'),
    ...base,
    color: hex.default('#FDE047'),
    opacity: z.number().min(0.1).max(0.8).default(0.35),
  }),
  z.object({
    type: z.literal('ink'),
    ...base,
    /** Points as fractions of the page. */
    points: z
      .array(z.tuple([frac, frac]))
      .min(1)
      .max(5000),
    color: hex.default('#0D1B33'),
    strokeWidth: z.number().min(0.5).max(20).default(2),
  }),
  z.object({ type: z.literal('check'), ...base, color: hex.default('#0D1B33') }),
]);
export type EditObject = z.infer<typeof editObjectSchema>;
export const editSchema = z.object({ objects: z.array(editObjectSchema).max(2000) });

export async function applyEdits(bytes: Uint8Array, raw: z.input<typeof editSchema>) {
  const { objects } = editSchema.parse(raw);
  if (!objects.length) throw new AppError('invalid', 'Add something to the document first.');
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages();
  const fonts = new Map<string, PDFFont>();
  for (const o of objects) {
    const page = pages[o.page - 1];
    if (!page) throw new AppError('invalid', 'An edit is on a page that does not exist.');
    const { width: W, height: H } = page.getSize();
    const x = o.x * W;
    const w = o.width * W;
    const h = o.height * H;
    const y = H - o.y * H - h; // pdf origin is bottom-left
    switch (o.type) {
      case 'text': {
        if (o.background)
          page.drawRectangle({
            x,
            y,
            width: w,
            height: h,
            color: color(o.background),
            opacity: o.opacity,
          });
        const font = await fontFor(pdf, fonts, o.font, o.bold, o.italic);
        const lines = winAnsi(o.text).split('\n');
        let ty = y + h - o.size;
        for (const line of lines) {
          const tw = font.widthOfTextAtSize(line, o.size);
          const tx = o.align === 'center' ? x + (w - tw) / 2 : o.align === 'right' ? x + w - tw : x;
          page.drawText(line, {
            x: tx,
            y: ty,
            size: o.size,
            font,
            color: color(o.color),
            opacity: o.opacity,
          });
          ty -= o.size * 1.25;
        }
        break;
      }
      case 'image': {
        const b = Buffer.from(o.imageBase64, 'base64');
        const img =
          b[0] === 0x89 && b[1] === 0x50
            ? await pdf.embedPng(b)
            : b[0] === 0xff && b[1] === 0xd8
              ? await pdf.embedJpg(b)
              : null;
        if (!img) throw new AppError('invalid', 'Images must be PNG or JPG.');
        page.drawImage(img, { x, y, width: w, height: h, opacity: o.opacity });
        break;
      }
      case 'rect':
        page.drawRectangle({
          x,
          y,
          width: w,
          height: h,
          borderColor: o.stroke ? color(o.stroke) : undefined,
          borderWidth: o.stroke ? o.strokeWidth : 0,
          color: o.fill ? color(o.fill) : undefined,
          opacity: o.opacity,
          borderOpacity: o.opacity,
        });
        break;
      case 'ellipse':
        page.drawEllipse({
          x: x + w / 2,
          y: y + h / 2,
          xScale: w / 2,
          yScale: h / 2,
          borderColor: o.stroke ? color(o.stroke) : undefined,
          borderWidth: o.stroke ? o.strokeWidth : 0,
          color: o.fill ? color(o.fill) : undefined,
          opacity: o.opacity,
          borderOpacity: o.opacity,
        });
        break;
      case 'line':
        page.drawLine({
          start: { x, y: y + h },
          end: { x: x + w, y },
          thickness: o.strokeWidth,
          color: color(o.color),
          lineCap: LineCapStyle.Round,
        });
        break;
      case 'highlight':
        page.drawRectangle({
          x,
          y,
          width: w,
          height: h,
          color: color(o.color),
          opacity: o.opacity,
        });
        break;
      case 'ink':
        for (let i = 1; i < o.points.length; i++) {
          const [ax, ay] = o.points[i - 1]!;
          const [bx, by] = o.points[i]!;
          page.drawLine({
            start: { x: ax * W, y: H - ay * H },
            end: { x: bx * W, y: H - by * H },
            thickness: o.strokeWidth,
            color: color(o.color),
            lineCap: LineCapStyle.Round,
          });
        }
        break;
      case 'check': {
        const t = Math.max(1, Math.min(w, h) / 8);
        page.drawLine({
          start: { x: x + w * 0.1, y: y + h * 0.5 },
          end: { x: x + w * 0.4, y: y + h * 0.15 },
          thickness: t,
          color: color(o.color),
          lineCap: LineCapStyle.Round,
        });
        page.drawLine({
          start: { x: x + w * 0.4, y: y + h * 0.15 },
          end: { x: x + w * 0.9, y: y + h * 0.9 },
          thickness: t,
          color: color(o.color),
          lineCap: LineCapStyle.Round,
        });
        break;
      }
    }
  }
  return { bytes: await pdf.save(), pageCount: pages.length, objects: objects.length };
}
