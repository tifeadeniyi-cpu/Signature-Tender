import JSZip from 'jszip';
import { parsePriceBook, type PriceBookOptions, type PriceBookResult } from './price-book';

/**
 * A small .xlsx reader for the price book. It reads saved cell values only (formulas are never
 * evaluated) and tolerates the namespace prefixes (`x:row`, `x:c`) and byte-order marks that some
 * spreadsheet tools write, which general-purpose readers reject.
 */

type Cell = string | number | null;

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

/** Matches an element by local name, with or without a namespace prefix. */
const tag = (name: string, flags = 'g') =>
  new RegExp(`<(?:\\w+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, flags);

const attr = (attrs: string, name: string) =>
  new RegExp(`(?:^|\\s)(?:\\w+:)?${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;

/** Concatenated text of every <t> inside a fragment (rich text runs included). */
function textOf(fragment: string): string {
  let out = '';
  for (const m of fragment.matchAll(tag('t'))) out += unescape(m[2] ?? '');
  return out;
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

async function read(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path) ?? zip.file(path.replace(/^\//, ''));
  if (!f) return null;
  const s = await f.async('string');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export async function readXlsxSheets(
  data: ArrayBuffer | Uint8Array,
): Promise<Record<string, Cell[][]>> {
  const zip = await JSZip.loadAsync(data);
  const workbook = (await read(zip, 'xl/workbook.xml')) ?? '';
  const rels = (await read(zip, 'xl/_rels/workbook.xml.rels')) ?? '';
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(tag('Relationship'))) {
    const id = attr(m[1]!, 'Id');
    const target = attr(m[1]!, 'Target');
    if (id && target)
      targets.set(
        id,
        target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`,
      );
  }
  const shared: string[] = [];
  const sst = await read(zip, 'xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(tag('si'))) shared.push(textOf(m[2] ?? ''));

  const sheets: Record<string, Cell[][]> = {};
  for (const m of workbook.matchAll(tag('sheet'))) {
    const name = unescape(attr(m[1]!, 'name') ?? '');
    const path = targets.get(attr(m[1]!, 'id') ?? '');
    const xml = path ? await read(zip, path) : null;
    if (!xml) continue;
    const rows: Cell[][] = [];
    for (const r of xml.matchAll(tag('row'))) {
      const row: Cell[] = [];
      for (const c of (r[2] ?? '').matchAll(tag('c'))) {
        const ref = attr(c[1]!, 'r') ?? '';
        const type = attr(c[1]!, 't');
        const body = c[2] ?? '';
        const v = tag('v', '').exec(body)?.[2];
        let value: Cell = null;
        if (type === 's') value = v !== undefined ? (shared[Number(v)] ?? null) : null;
        else if (type === 'inlineStr') value = textOf(body);
        else if (type === 'str' || type === 'e') value = v !== undefined ? unescape(v) : null;
        else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
        else if (v !== undefined && v !== '') value = Number(v);
        row[ref ? columnIndex(ref) : row.length] = value;
      }
      rows.push(Array.from(row, (x) => x ?? null));
    }
    sheets[name] = rows;
  }
  return sheets;
}

/** Reads and checks the price book workbook. See parsePriceBook for the rules. */
export async function readPriceBookXlsx(
  data: ArrayBuffer | Uint8Array,
  options: PriceBookOptions = {},
): Promise<PriceBookResult> {
  const sheets = await readXlsxSheets(data);
  const meta: { fxAsOf?: string | null; fxSource?: string | null } = {};
  for (const name of ['Read Me', 'US Baseline']) {
    for (const [k, v] of sheets[name] ?? []) {
      const key = String(k ?? '').toLowerCase();
      if (!meta.fxAsOf && /fx reference (timestamp|date)/.test(key)) meta.fxAsOf = String(v ?? '');
      if (!meta.fxSource && /^fx reference( source)?$/.test(key)) meta.fxSource = String(v ?? '');
    }
  }
  return parsePriceBook(sheets['Country Price Matrix'] ?? [[]], meta, options);
}
