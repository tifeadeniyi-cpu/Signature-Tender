import { LineCapStyle, PDFDocument, degrees, rgb } from 'pdf-lib';
import { cropBox, type Rendered } from './render';

/**
 * Signature artwork as a PDF: every path is drawn as a real PDF vector path, so it stays sharp at
 * any zoom. Uploaded images are embedded as PNG with their transparency. The page is sized to
 * the artwork with a margin. This is an image of a signature, not a signed agreement, and the
 * file says so in its metadata.
 */
export async function toPdf(
  r: Rendered,
  opts: { images?: Map<string, Uint8Array>; title?: string } = {},
): Promise<Buffer> {
  const b = cropBox(r, 14);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  // About 3 inches wide on paper: a generous signature line.
  const k = 216 / w;
  const margin = 36;
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(opts.title ?? 'Signature artwork');
  pdf.setSubject('Signature artwork from Signature Tender. This file is not a signed agreement.');
  pdf.setProducer('Signature Tender Signature Studio');
  pdf.setCreator('Signature Tender');
  const page = pdf.addPage([w * k + margin * 2, h * k + margin * 2]);
  const top = page.getHeight() - margin;

  for (const img of r.images) {
    const bytes = opts.images?.get(img.ref);
    if (!bytes) continue;
    const png = await pdf.embedPng(bytes);
    page.drawImage(png, {
      x: margin + (img.x - b.minX) * k,
      y: top - (img.y - b.minY + img.h) * k,
      width: img.w * k,
      height: img.h * k,
      rotate: img.rotate ? degrees(-img.rotate) : undefined,
    });
  }
  for (const p of r.paths) {
    const c = parseInt(p.fill.replace('#', '').slice(0, 6), 16);
    const color = rgb(((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255);
    const common = {
      x: margin - b.minX * k,
      y: top + b.minY * k,
      scale: k,
      opacity: p.opacity ?? 1,
    };
    // Typed text with extra weight is filled and outlined in the same ink, as in the SVG.
    page.drawSvgPath(p.d, {
      ...common,
      color,
      ...(p.stroke
        ? {
            borderColor: color,
            borderWidth: p.stroke * k,
            borderOpacity: p.opacity ?? 1,
            borderLineCap: LineCapStyle.Round,
          }
        : {}),
    });
  }
  return Buffer.from(await pdf.save());
}
