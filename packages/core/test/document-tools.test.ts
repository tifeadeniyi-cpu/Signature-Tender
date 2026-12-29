import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import jpeg from 'jpeg-js';
import { PDFDocument } from 'pdf-lib';
import { and, eq } from 'drizzle-orm';
import { createDb, schema, withActor } from '@st/db';
import {
  AppError,
  MemoryStorage,
  createWorkspace,
  createDocumentFromUpload,
  createToolSession,
  addToolInput,
  addToolInputFromDocument,
  removeToolInput,
  saveToolDraft,
  runTool,
  readToolOutput,
  readToolOutputZip,
  saveToolOutputAsDocument,
  deleteToolSession,
  listToolActivity,
  listActiveToolSessions,
  getToolSession,
  getToolFlags,
  assertToolEnabled,
  parseRanges,
  everyNPages,
  composePages,
  compressPdf,
  searchTools,
  toolAvailable,
  findTool,
  TOOLS,
  DEFAULT_TOOL_LIMITS,
  readDocumentFile,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { addMember, makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const ownerDb = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIMITS = {
  ...DEFAULT_TOOL_LIMITS,
  maxBytes: 10 * 1024 * 1024,
  maxPagesPerFile: 200,
};
const DOC_LIMITS = { maxBytes: 10 * 1024 * 1024, maxPages: 200 };

let owner: string;
let viewer: string;
let outsider: string;
let ws: string;

async function pagesOf(bytes: Uint8Array) {
  const d = await PDFDocument.load(bytes);
  return d.getPages().map((p) => ({ w: Math.round(p.getWidth()), r: p.getRotation().angle }));
}

/** PDF whose pages have distinct widths so order can be checked: page i is 300+i*10 wide. */
async function widthPdf(n: number, offset = 0) {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage([300 + (i + offset) * 10, 400]).drawText(`P${i + 1}`);
  return d.save();
}

/** A PDF holding one large, high-quality photo-like JPEG. */
async function photoPdf() {
  const w = 1800;
  const h = 1400;
  const data = new Uint8Array(w * h * 4);
  let seed = 7;
  for (let i = 0; i < w * h; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const x = i % w;
    const y = Math.floor(i / w);
    data[i * 4] = (x * 255) / w + (seed % 30);
    data[i * 4 + 1] = (y * 255) / h + ((seed >> 8) % 30);
    data[i * 4 + 2] = 128 + ((seed >> 16) % 40);
    data[i * 4 + 3] = 255;
  }
  const jpg = jpeg.encode({ data, width: w, height: h }, 95).data;
  const d = await PDFDocument.create();
  const img = await d.embedJpg(jpg);
  const page = d.addPage([612, 792]);
  page.drawImage(img, { x: 0, y: 0, width: 612, height: 476 });
  page.drawText('Caption stays as text', { x: 50, y: 700 });
  return d.save();
}

beforeAll(async () => {
  owner = await makeUser('dt_owner');
  viewer = await makeUser('dt_viewer');
  outsider = await makeUser('dt_outsider');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Tools Co' })).id;
  await addMember(ws, viewer, 'viewer');
});

afterAll(async () => {
  await close();
  await ownerDb.close();
});

describe('catalog', () => {
  it('only built tools with their flag on can be opened', () => {
    const flags = { document_tools_enabled: true, pdf_organizer_enabled: true };
    expect(toolAvailable(findTool('merge')!, flags)).toBe(true);
    expect(toolAvailable(findTool('compress')!, flags)).toBe(false);
    expect(toolAvailable(findTool('edit')!, flags)).toBe(false);
    expect(toolAvailable(findTool('edit')!, { ...flags, pdf_editor_enabled: true })).toBe(true);
    expect(toolAvailable(findTool('fill')!, { ...flags, pdf_editor_enabled: true })).toBe(false);
    expect(toolAvailable(findTool('merge')!, flags, ['merge'])).toBe(false);
    expect(toolAvailable(findTool('merge')!, { pdf_organizer_enabled: true })).toBe(false);
  });
  it('search matches names and keywords', () => {
    expect(searchTools('combine').map((t) => t.slug)).toContain('merge');
    expect(searchTools('SHRINK').map((t) => t.slug)).toEqual(['compress']);
    expect(searchTools('').length).toBe(TOOLS.length);
  });
  it('flags are on in test and the module refuses when off', async () => {
    const flags = await getToolFlags(db, 'test');
    expect(flags.document_tools_enabled).toBe(true);
    expect(flags.pdf_editor_enabled).toBe(true);
    const prod = await getToolFlags(db, 'production');
    expect(Object.values(prod).some(Boolean)).toBe(false);
    expect(() => assertToolEnabled(prod)).toThrow(AppError);
    expect(() => assertToolEnabled(flags, 'merge')).not.toThrow();
  });
});

describe('page operations', () => {
  it('parses ranges', () => {
    expect(parseRanges('1-3, 5, 7-end', 9)).toEqual([
      { from: 1, to: 3 },
      { from: 5, to: 5 },
      { from: 7, to: 9 },
    ]);
    expect(() => parseRanges('4-2', 9)).toThrow(/ends before/);
    expect(() => parseRanges('12', 9)).toThrow(/1 to 9/);
    expect(() => parseRanges('abc', 9)).toThrow(AppError);
    expect(everyNPages(5, 2)).toEqual([
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 5, to: 5 },
    ]);
  });
  it('reorders, rotates and repeats pages', async () => {
    const src = await widthPdf(3);
    const { bytes } = await composePages(
      [src],
      [
        { file: 0, page: 2, rotate: 90 },
        { file: 0, page: 0 },
        { file: 0, page: 0, rotate: 270 },
      ],
    );
    expect(await pagesOf(bytes)).toEqual([
      { w: 320, r: 90 },
      { w: 300, r: 0 },
      { w: 300, r: 270 },
    ]);
    await expect(composePages([src], [{ file: 0, page: 3 }])).rejects.toThrow(/out of range/);
    await expect(composePages([src], [])).rejects.toThrow(/no pages/);
  });
  it('refuses damaged files', async () => {
    await expect(
      composePages([new TextEncoder().encode('%PDF-1.7 broken')], [{ file: 0, page: 0 }]),
    ).rejects.toThrow(/could not be read/);
  });
});

describe('compression', () => {
  it('shrinks large photos and keeps text', async () => {
    const src = await photoPdf();
    const res = await compressPdf(src, 'balanced');
    expect(res.imagesRecompressed).toBe(1);
    expect(res.noGain).toBe(false);
    expect(res.outputBytes).toBeLessThan(src.byteLength * 0.8);
    expect(res.qualityWarning).toMatch(/Text is unchanged/);
    const high = await compressPdf(src, 'high');
    expect(high.outputBytes).toBeLessThan(res.outputBytes);
    expect(high.qualityWarning).toMatch(/resolution/);
    // Still a valid one-page PDF.
    expect((await PDFDocument.load(high.bytes)).getPageCount()).toBe(1);
  });
  it('low level does not touch images', async () => {
    const src = await photoPdf();
    const res = await compressPdf(src, 'low');
    expect(res.imagesRecompressed).toBe(0);
  });
});

describe('sessions', () => {
  it('merge: upload, reorder, run, save as a new document', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'merge' });
    const a = await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'a.pdf', bytes: await widthPdf(2) },
      LIMITS,
    );
    const b = await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'b.pdf', bytes: await widthPdf(1, 5) },
      LIMITS,
    );
    expect(b.inputs).toHaveLength(2);
    expect(a.title).toBe('a');
    const [fa, fb] = b.inputs;
    await saveToolDraft(db, actor, s.id, { order: [fb!.id, fa!.id] });
    const res = await runTool(db, storage, actor, s.id, { order: [fb!.id, fa!.id] });
    expect(res.operation.status).toBe('succeeded');
    expect(res.operation.outputPages).toBe(3);
    expect(res.operation.creditsCharged).toBe(0);
    const out = await readToolOutput(db, storage, actor, s.id);
    expect((await pagesOf(out.bytes)).map((p) => p.w)).toEqual([350, 300, 310]);

    const saved = await saveToolOutputAsDocument(
      db,
      storage,
      actor,
      s.id,
      { title: 'Bundle' },
      DOC_LIMITS,
    );
    expect(saved.created).toBe(true);
    const again = await saveToolOutputAsDocument(db, storage, actor, s.id, {}, DOC_LIMITS);
    expect(again).toEqual({ documentId: saved.documentId, created: false });
    const file = await readDocumentFile(db, storage, actor, saved.documentId);
    expect((await PDFDocument.load(file.bytes)).getPageCount()).toBe(3);
    expect((await getToolSession(db, actor, s.id)).status).toBe('completed');
  });

  it('merge needs two files; single-file tools take one', async () => {
    const actor = { userId: owner };
    const m = await createToolSession(db, actor, { workspaceId: ws, tool: 'merge' });
    await addToolInput(
      db,
      storage,
      actor,
      m.id,
      { filename: 'x.pdf', bytes: await makePdf(1) },
      LIMITS,
    );
    await expect(runTool(db, storage, actor, m.id, {})).rejects.toThrow(/at least two/);
    const o = await createToolSession(db, actor, { workspaceId: ws, tool: 'organize' });
    await addToolInput(
      db,
      storage,
      actor,
      o.id,
      { filename: 'x.pdf', bytes: await makePdf(1) },
      LIMITS,
    );
    await expect(
      addToolInput(
        db,
        storage,
        actor,
        o.id,
        { filename: 'y.pdf', bytes: await makePdf(1) },
        LIMITS,
      ),
    ).rejects.toThrow(/one file/);
    // A failed run is recorded without charging anything.
    const ops = await listToolActivity(db, actor, ws);
    expect(
      ops.some((r) => r.sessionId === m.id && r.status === 'failed' && r.creditsCharged === 0),
    ).toBe(true);
  });

  it('organize: delete and rotate pages, previous result files are removed', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'organize' });
    await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'four.pdf', bytes: await widthPdf(4) },
      LIMITS,
    );
    const first = await runTool(db, storage, actor, s.id, {
      pages: [{ page: 0 }, { page: 2 }, { page: 3 }],
    });
    expect(first.operation.operation).toBe('delete_pages');
    const firstKey = first.session.output!.key;
    const second = await runTool(db, storage, actor, s.id, {
      pages: [0, 1, 2, 3].map((page) => ({ page, rotate: page === 1 ? 180 : 0 })),
    });
    expect(second.operation.operation).toBe('rotate');
    expect(storage.objects.has(firstKey)).toBe(false);
    const out = await readToolOutput(db, storage, actor, s.id);
    expect((await pagesOf(out.bytes)).map((p) => p.r)).toEqual([0, 180, 0, 0]);
    await expect(runTool(db, storage, actor, s.id, { pages: [] })).rejects.toThrow(/no pages/);
  });

  it('split: ranges into parts, ZIP and extract', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'split' });
    await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'five.pdf', bytes: await widthPdf(5) },
      LIMITS,
    );
    const r = await runTool(db, storage, actor, s.id, { mode: 'ranges', ranges: '1-2, 3, 4-5' });
    expect(r.session.output!.parts!.map((p) => p.pageCount)).toEqual([2, 1, 2]);
    const part = await readToolOutput(db, storage, actor, s.id, 1);
    expect((await pagesOf(part.bytes)).map((p) => p.w)).toEqual([320]);
    expect(part.name).toBe('five (page 3).pdf');
    const zip = await readToolOutputZip(db, storage, actor, s.id);
    expect(new DataView(zip.bytes.buffer, zip.bytes.byteOffset).getUint32(0, true)).toBe(
      0x04034b50,
    );
    const every = await runTool(db, storage, actor, s.id, { mode: 'every' });
    expect(every.session.output!.parts).toHaveLength(5);
    const ex = await runTool(db, storage, actor, s.id, { mode: 'select', pages: [4, 0] });
    expect(ex.operation.operation).toBe('extract_pages');
    const exOut = await readToolOutput(db, storage, actor, s.id);
    expect((await pagesOf(exOut.bytes)).map((p) => p.w)).toEqual([300, 340]);
    const p2 = await saveToolOutputAsDocument(db, storage, actor, s.id, {}, DOC_LIMITS);
    expect(p2.created).toBe(true);
  });

  it('compress: a file that cannot shrink keeps the original bytes', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'compress' });
    const small = await makePdf(1);
    await addToolInput(db, storage, actor, s.id, { filename: 'tiny.pdf', bytes: small }, LIMITS);
    const r = await runTool(db, storage, actor, s.id, { level: 'high' });
    if (r.compression!.noGain) {
      const out = await readToolOutput(db, storage, actor, s.id);
      expect(out.bytes.byteLength).toBe(small.byteLength);
    }
    await expect(runTool(db, storage, actor, s.id, { level: 'extreme' })).rejects.toThrow(AppError);
  });

  it('copies an existing document without changing it', async () => {
    const actor = { userId: owner };
    const original = await widthPdf(3);
    const { id: docId } = await createDocumentFromUpload(
      db,
      storage,
      actor,
      {
        workspaceId: ws,
        title: 'Signed deal',
        documentType: 'contract',
        filename: 'deal.pdf',
        bytes: original,
      },
      DOC_LIMITS,
    );
    const before = await db
      .select()
      .from(schema.documentFiles)
      .where(eq(schema.documentFiles.documentId, docId));
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'organize' });
    const withDoc = await addToolInputFromDocument(db, storage, actor, s.id, docId, LIMITS);
    expect(withDoc.sourceDocumentId).toBe(docId);
    expect(withDoc.inputs[0]!.sourceDocumentId).toBe(docId);
    await runTool(db, storage, actor, s.id, { pages: [{ page: 2 }] });
    const saved = await saveToolOutputAsDocument(db, storage, actor, s.id, {}, DOC_LIMITS);
    expect(saved.documentId).not.toBe(docId);
    const after = await db
      .select()
      .from(schema.documentFiles)
      .where(eq(schema.documentFiles.documentId, docId));
    expect(after).toEqual(before);
    const file = await readDocumentFile(db, storage, actor, docId);
    expect(file.bytes).toEqual(original);
  });

  it('keeps sessions private to their creator and to people who can create documents', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'merge' });
    await expect(getToolSession(db, { userId: outsider }, s.id)).rejects.toThrow(/not found/i);
    await expect(getToolSession(db, { userId: viewer }, s.id)).rejects.toThrow(/not found/i);
    await expect(
      createToolSession(db, { userId: viewer }, { workspaceId: ws, tool: 'merge' }),
    ).rejects.toThrow(/cannot create/);
    await expect(
      createToolSession(db, { userId: outsider }, { workspaceId: ws, tool: 'merge' }),
    ).rejects.toThrow(AppError);
    expect(await listToolActivity(db, { userId: outsider }, ws)).toEqual([]);
    // The app role cannot write a run into someone else's session.
    await expect(
      withActor(db, { userId: outsider }, async (tx) => {
        await tx.insert(schema.documentToolOperations).values({
          sessionId: s.id,
          workspaceId: ws,
          createdBy: outsider,
          tool: 'merge',
          operation: 'merge',
          status: 'succeeded',
        });
      }),
    ).rejects.toThrow();
  });

  it('rejects files that are not PDFs and enforces limits', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'merge' });
    await expect(
      addToolInput(
        db,
        storage,
        actor,
        s.id,
        { filename: 'evil.pdf', bytes: new TextEncoder().encode('<script>') },
        LIMITS,
      ),
    ).rejects.toThrow(/accepts PDF/);
    await expect(
      addToolInput(
        db,
        storage,
        actor,
        s.id,
        { filename: 'big.pdf', bytes: await makePdf(4) },
        { ...LIMITS, maxPages: 3 },
      ),
    ).rejects.toThrow(/at most 3 pages/);
    await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'one.pdf', bytes: await makePdf(1) },
      LIMITS,
    );
    await expect(
      addToolInput(
        db,
        storage,
        actor,
        s.id,
        { filename: 'two.pdf', bytes: await makePdf(1) },
        { ...LIMITS, maxFiles: 1 },
      ),
    ).rejects.toThrow(/at most 1 files/);
  });

  it('removing files, deleting sessions and listing continue-working', async () => {
    const actor = { userId: owner };
    const s = await createToolSession(db, actor, { workspaceId: ws, tool: 'merge' });
    const withFile = await addToolInput(
      db,
      storage,
      actor,
      s.id,
      { filename: 'k.pdf', bytes: await makePdf(1) },
      LIMITS,
    );
    const key = withFile.inputs[0]!.key;
    expect((await listActiveToolSessions(db, actor, ws, 50)).some((x) => x.id === s.id)).toBe(true);
    const removed = await removeToolInput(db, storage, actor, s.id, withFile.inputs[0]!.id);
    expect(removed.inputs).toHaveLength(0);
    expect(storage.objects.has(key)).toBe(false);
    await deleteToolSession(db, storage, actor, s.id);
    await expect(getToolSession(db, actor, s.id)).rejects.toThrow(/not found/i);
    const [row] = await ownerDb.db
      .select()
      .from(schema.documentToolSessions)
      .where(and(eq(schema.documentToolSessions.id, s.id)));
    expect(row!.status).toBe('abandoned');
  });
});
