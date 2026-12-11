import { deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFNumber,
  PDFArray,
  PDFDict,
  PDFRef,
  type PDFObject,
} from 'pdf-lib';
import { AppError } from '../errors';

export const COMPRESSION_LEVELS = ['low', 'balanced', 'high'] as const;
export type CompressionLevel = (typeof COMPRESSION_LEVELS)[number];

/**
 * Low rebuilds the file (object streams, compressed page content). Balanced and high also
 * re-encode large JPEG photos at a lower resolution and quality. Text and vector content are
 * never rasterized, so text stays sharp and selectable.
 */
const SETTINGS: Record<CompressionLevel, { images: boolean; maxDim: number; quality: number }> = {
  low: { images: false, maxDim: 0, quality: 0 },
  balanced: { images: true, maxDim: 2000, quality: 72 },
  high: { images: true, maxDim: 1300, quality: 55 },
};

export interface CompressionResult {
  bytes: Uint8Array;
  originalBytes: number;
  outputBytes: number;
  /** Whole percent smaller; 0 or negative when it did not shrink. */
  reductionPercent: number;
  imagesRecompressed: number;
  streamsDeflated: number;
  /** True when the result is not smaller than the original. */
  noGain: boolean;
  /** Shown to the customer when quality may visibly change. */
  qualityWarning: string | null;
}

const MIN_IMAGE_PIXELS = 250_000; // ~500x500: smaller images are not worth re-encoding
const MAX_IMAGE_MP = 60;

function name(dict: PDFDict, key: string): string | undefined {
  const v = dict.get(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : undefined;
}

function num(dict: PDFDict, key: string, doc: PDFDocument): number | undefined {
  let v: PDFObject | undefined = dict.get(PDFName.of(key));
  if (v instanceof PDFRef) v = doc.context.lookup(v);
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

/** Color space this re-encoder can handle: plain RGB or gray (directly or as a simple ICC profile). */
function simpleColorSpace(dict: PDFDict, doc: PDFDocument): boolean {
  let cs: PDFObject | undefined = dict.get(PDFName.of('ColorSpace'));
  if (cs instanceof PDFRef) cs = doc.context.lookup(cs);
  if (cs instanceof PDFName) return ['DeviceRGB', 'DeviceGray'].includes(cs.decodeText());
  if (cs instanceof PDFArray && cs.size() === 2) {
    const kind = cs.get(0);
    let profile: PDFObject | undefined = cs.get(1);
    if (profile instanceof PDFRef) profile = doc.context.lookup(profile);
    if (
      kind instanceof PDFName &&
      kind.decodeText() === 'ICCBased' &&
      profile instanceof PDFRawStream
    ) {
      const n = num(profile.dict, 'N', doc);
      return n === 1 || n === 3;
    }
  }
  return false;
}

/** Area-average downscale of RGBA pixels. */
function downscale(src: Uint8Array, w: number, h: number, tw: number, th: number): Uint8Array {
  const out = new Uint8Array(tw * th * 4);
  const sx = w / tw;
  const sy = h / th;
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        let i = (yy * w + x0) * 4;
        for (let xx = x0; xx < x1 && xx < w; xx++, i += 4) {
          r += src[i]!;
          g += src[i + 1]!;
          b += src[i + 2]!;
          n++;
        }
      }
      const o = (y * tw + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return out;
}

function recompressJpeg(
  data: Uint8Array,
  maxDim: number,
  quality: number,
): { bytes: Uint8Array; width: number; height: number } | null {
  let img: { width: number; height: number; data: Uint8Array };
  try {
    img = jpeg.decode(data, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: MAX_IMAGE_MP,
      maxMemoryUsageInMB: 768,
    });
  } catch {
    return null; // unusual JPEG (CMYK, arithmetic coding...): keep the original
  }
  if (img.width * img.height < MIN_IMAGE_PIXELS) return null;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const tw = Math.max(1, Math.round(img.width * scale));
  const th = Math.max(1, Math.round(img.height * scale));
  const pixels = scale < 1 ? downscale(img.data, img.width, img.height, tw, th) : img.data;
  const encoded = jpeg.encode({ data: pixels, width: tw, height: th }, quality);
  return { bytes: new Uint8Array(encoded.data), width: tw, height: th };
}

/**
 * Compresses a PDF without touching its text. Never call this on a finalized signed agreement:
 * any rewrite breaks its integrity hash (callers only pass working copies).
 */
export async function compressPdf(
  input: Uint8Array,
  level: CompressionLevel,
): Promise<CompressionResult> {
  const settings = SETTINGS[level];
  if (!settings) throw new AppError('invalid', 'Choose a compression level.');
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { updateMetadata: false });
  } catch {
    throw new AppError('invalid', 'This PDF could not be read. It may be damaged or protected.');
  }
  let imagesRecompressed = 0;
  let streamsDeflated = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    const subtype = name(dict, 'Subtype');
    const filter = dict.get(PDFName.of('Filter'));
    if (subtype === 'Image') {
      if (!settings.images) continue;
      if (!(filter instanceof PDFName) || filter.decodeText() !== 'DCTDecode') continue;
      if (dict.get(PDFName.of('Decode')) || dict.get(PDFName.of('ImageMask'))) continue;
      if (num(dict, 'BitsPerComponent', doc) !== 8) continue;
      if (!simpleColorSpace(dict, doc)) continue;
      const re = recompressJpeg(obj.contents, settings.maxDim, settings.quality);
      if (!re || re.bytes.byteLength >= obj.contents.byteLength * 0.9) continue;
      const nd = dict.clone(doc.context);
      nd.set(PDFName.of('Width'), PDFNumber.of(re.width));
      nd.set(PDFName.of('Height'), PDFNumber.of(re.height));
      // jpeg-js writes 3-channel JPEGs, so the color space becomes plain RGB.
      nd.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
      nd.delete(PDFName.of('DecodeParms'));
      nd.delete(PDFName.of('Length'));
      doc.context.assign(ref, PDFRawStream.of(nd, re.bytes));
      imagesRecompressed++;
      continue;
    }
    // Uncompressed streams (page content, fonts, metadata): deflate them losslessly.
    if (filter === undefined && obj.contents.byteLength > 512 && name(dict, 'Type') !== 'XRef') {
      const deflated = deflateSync(obj.contents, { level: 9 });
      if (deflated.byteLength < obj.contents.byteLength) {
        const nd = dict.clone(doc.context);
        nd.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
        nd.delete(PDFName.of('Length'));
        doc.context.assign(ref, PDFRawStream.of(nd, new Uint8Array(deflated)));
        streamsDeflated++;
      }
    }
  }
  const bytes = await doc.save({ useObjectStreams: true });
  const originalBytes = input.byteLength;
  const outputBytes = bytes.byteLength;
  const reductionPercent = Math.floor((1 - outputBytes / originalBytes) * 100);
  return {
    bytes,
    originalBytes,
    outputBytes,
    reductionPercent,
    imagesRecompressed,
    streamsDeflated,
    noGain: outputBytes >= originalBytes,
    qualityWarning:
      imagesRecompressed > 0 && level === 'high'
        ? 'Photos and scanned pages were reduced in resolution. Check that small print is still readable.'
        : imagesRecompressed > 0
          ? 'Photos were re-encoded at a lower quality. Text is unchanged.'
          : null,
  };
}
