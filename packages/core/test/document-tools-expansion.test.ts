import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem } from '@st/db';
import {
  AppError,
  MemoryStorage,
  createWorkspace,
  createToolSession,
  addToolInput,
  runTool,
  readToolOutput,
  quoteToolRun,
  continueWithTool,
  listToolFavorites,
  setToolFavorite,
  saveToolsAdmin,
  getDocumentToolsReport,
  getProviderDashboard,
  saveProviderSettings,
  DEFAULT_PROVIDER_SETTINGS,
  DEFAULT_TOOL_LIMITS,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  docBalances,
  detectKind,
  imagesToPdf,
  applyWatermark,
  addPageNumbers,
  applyEdits,
  pagesFromScope,
  isEncrypted,
  textToDocx,
  mockAi,
  aiPrompt,
  parseFieldSuggestions,
  runEngine,
  findTool,
  findTerms,
  type CheckoutFacts,
} from '../src';
import { protectPdf } from '../src/document-tools/protect';
import { redactPdf } from '../src/document-tools/redact';
import { extractText } from '../src/document-tools/render';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 6 });
const ownerDb = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIMITS = { ...DEFAULT_TOOL_LIMITS, maxBytes: 10 * 1024 * 1024, maxPagesPerFile: 200 };
const OPTS = { env: 'test' as const, providerEnv: { appEnv: 'test' as const } };

let owner: string;
let admin: string;
let ws: string;
let seq = 0;

async function textPdf(lines: string[][]) {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  for (const page of lines) {
    const p = d.addPage([612, 792]);
    page.forEach((t, i) => p.drawText(t, { x: 72, y: 700 - i * 24, size: 14, font }));
  }
  return d.save();
}

function png(w = 400, h = 300) {
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#1e3a8a';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fbbf24';
  g.fillRect(40, 40, w - 80, h - 80);
  return new Uint8Array(c.toBuffer('image/png'));
}

const facts = (sessionId: string, amount: number): CheckoutFacts => ({
  sessionId,
  mode: 'payment',
  paymentStatus: 'paid',
  amountSubtotal: amount,
  currency: 'usd',
  paymentIntentId: `pi_${sessionId.slice(3)}`,
  invoiceId: null,
  customerId: null,
  subscriptionId: null,
});

async function buyCredits(credits: number) {
  const plan = await beginCheckout(db, { userId: owner }, ws, {
    kind: 'document_credits',
    credits,
  });
  const sid = `cs_test_tools_${++seq}_${Date.now()}`;
  await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
  await applyCheckoutCompleted(db, facts(sid, plan.lineItem.amountCents));
}
const balance = () =>
  withBillingSystem(db, async (tx) => (await docBalances(tx, ws)).totalAvailable);

async function setFlag(key: string, on: boolean) {
  await ownerDb.db.execute(
    sql`update feature_flags set enabled = ${on}, environments = ${on ? '{development,test,staging}' : '{}'}::text[] where key = ${key}`,
  );
}

async function session(tool: string, files: { name: string; bytes: Uint8Array }[]) {
  let s = await createToolSession(db, { userId: owner }, { workspaceId: ws, tool }, LIMITS);
  for (const f of files)
    s = await addToolInput(
      db,
      storage,
      { userId: owner },
      s.id,
      { filename: f.name, bytes: f.bytes },
      LIMITS,
    );
  return s;
}

beforeAll(async () => {
  owner = await makeUser('dtx_owner');
  admin = await makeUser('dtx_admin');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Tools X' })).id;
  await ownerDb.db.execute(
    sql`insert into platform_admins (user_id, note) values (${admin}, 'test')`,
  );
  await setFlag('universal_document_credits_enabled', false);
});

afterAll(async () => {
  // Put back the seeded state so later suites (and the e2e run on the same database) see it.
  await setFlag('universal_document_credits_enabled', true);
  await ownerDb.db.execute(
    sql`delete from app_config where key in ('document_tools.admin', 'providers.settings')`,
  );
  await close();
  await ownerDb.close();
});

describe('processors', () => {
  it('detects files by their bytes', async () => {
    expect(await detectKind(await textPdf([['x']]), 'a.docx')).toBe('pdf');
    expect(await detectKind(png(), 'a.pdf')).toBe('png');
    expect(await detectKind(await textToDocx(['hi']), 'a.docx')).toBe('docx');
    expect(await detectKind(new TextEncoder().encode('hello'), 'a.pdf')).toBeNull();
  });

  it('makes a PDF from images with page options', async () => {
    const r = await imagesToPdf(
      [
        { bytes: png(800, 400), kind: 'png' },
        { bytes: png(300, 600), kind: 'png' },
      ],
      { pageSize: 'a4', orientation: 'auto', margin: 36, fit: 'contain' },
    );
    const d = await PDFDocument.load(r.bytes);
    expect(d.getPageCount()).toBe(2);
    expect(Math.round(d.getPage(0).getWidth())).toBe(842); // landscape for a wide image
    expect(Math.round(d.getPage(1).getWidth())).toBe(595);
  });

  it('watermarks only the chosen pages and numbers pages', async () => {
    const src = await textPdf([['one'], ['two'], ['three']]);
    expect(pagesFromScope({ mode: 'range', range: '1, 3' }, 3)).toEqual([1, 3]);
    expect(() => pagesFromScope({ mode: 'range', range: '2-9' }, 3)).toThrow(AppError);
    const w = await applyWatermark(src, {
      kind: 'text',
      text: 'CONFIDENTIAL',
      font: 'helvetica',
      bold: true,
      size: 40,
      color: '#0D1B33',
      opacity: 0.3,
      rotation: -45,
      imageWidth: 0.4,
      position: 'center',
      x: 0.5,
      y: 0.5,
      scope: { mode: 'range', range: '1,3' },
    });
    expect(w.pagesMarked).toBe(2);
    const t = await extractText(w.bytes);
    expect(t.pages[0]!.text).toContain('CONFIDENTIAL');
    expect(t.pages[1]!.text).not.toContain('CONFIDENTIAL');
    const n = await addPageNumbers(src, {
      position: 'bottom_center',
      format: 'page_n_of_total',
      start: 1,
      size: 10,
      color: '#000000',
      font: 'helvetica',
      scope: { mode: 'all' },
    });
    const nt = await extractText(n.bytes);
    expect(nt.pages[2]!.text).toContain('Page 3 of 3');
  });

  it('adds text and shapes without changing existing content', async () => {
    const src = await textPdf([['Original line']]);
    const r = await applyEdits(src, {
      objects: [
        { type: 'text', page: 1, x: 0.1, y: 0.5, width: 0.5, height: 0.05, text: 'Added note' },
        { type: 'rect', page: 1, x: 0.1, y: 0.6, width: 0.2, height: 0.1 },
        { type: 'highlight', page: 1, x: 0.1, y: 0.1, width: 0.3, height: 0.03 },
        {
          type: 'ink',
          page: 1,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          points: [
            [0.1, 0.1],
            [0.2, 0.2],
          ],
        },
        { type: 'check', page: 1, x: 0.7, y: 0.7, width: 0.05, height: 0.05 },
      ],
    });
    const t = await extractText(r.bytes);
    expect(t.pages[0]!.text).toContain('Original line');
    expect(t.pages[0]!.text).toContain('Added note');
    await expect(
      applyEdits(src, {
        objects: [{ type: 'rect', page: 4, x: 0, y: 0, width: 0.1, height: 0.1 }],
      }),
    ).rejects.toThrow(AppError);
  });

  it('protects with AES-256 and unlocks with the password', async () => {
    const src = await textPdf([['Secret text']]);
    const p = await protectPdf(src, { mode: 'protect', password: 'correct-horse' });
    expect(await isEncrypted(p.bytes)).toBe(true);
    expect(Buffer.from(p.bytes).toString('latin1')).toMatch(/\/V\s*5/);
    await expect(protectPdf(p.bytes, { mode: 'unlock', password: 'wrong-one' })).rejects.toThrow(
      /not correct/,
    );
    const u = await protectPdf(p.bytes, { mode: 'unlock', password: 'correct-horse' });
    expect(await isEncrypted(u.bytes)).toBe(false);
    expect((await extractText(u.bytes)).pages[0]!.text).toContain('Secret text');
  }, 30_000);

  it('redacts by removing content, not by covering it', async () => {
    const src = await textPdf([['Name: Jane Example', 'SSN 123-45-6789'], ['Page two stays text']]);
    const hits = await findTerms(src, ['123-45-6789']);
    expect(hits.length).toBe(1);
    const r = await redactPdf(src, {
      areas: [
        { page: 1, x: hits[0]!.x, y: hits[0]!.y, width: hits[0]!.width, height: hits[0]!.height },
      ],
      terms: ['123-45-6789'],
      confirm: true,
    });
    const t = await extractText(r.bytes);
    // The redacted page has no extractable text at all; other pages are untouched.
    expect(t.pages[0]!.text.trim()).toBe('');
    expect(Buffer.from(r.bytes).toString('latin1')).not.toContain('123-45-6789');
    expect(t.pages[1]!.text).toContain('Page two stays text');
    await expect(
      redactPdf(src, {
        areas: [{ page: 1, x: 0, y: 0, width: 0.1, height: 0.1 }],
        confirm: false as unknown as true,
      }),
    ).rejects.toThrow();
  }, 30_000);

  it('builds bounded AI prompts and parses field suggestions', () => {
    const p = aiPrompt('summarize', { a: 'x'.repeat(5000) }, { consent: true }, 1000);
    expect(p.truncated).toBe(true);
    expect(p.user.length).toBeLessThan(1200);
    expect(() => aiPrompt('chat', { a: 'abc' }, { consent: true }, 1000)).toThrow(AppError);
    expect(
      parseFieldSuggestions('```json\n{"fields":[{"page":2,"type":"date","label":"Date"}]}\n```'),
    ).toEqual([{ page: 2, type: 'date', label: 'Date', near: '' }]);
    expect(
      mockAi('dates', { a: 'Starts on 2026-01-05 and ends Jan 5, 2027.' }, { consent: true }),
    ).toContain('2026-01-05');
  });

  it('uses a labelled mock without credentials and calls live providers only when configured', async () => {
    const src = await textPdf([
      ['The supplier shall deliver by 2026-03-01. Fee $1,200.00 per month.'],
    ]);
    const input = [{ name: 'c.pdf', kind: 'pdf' as const, bytes: src, pageCount: 1 }];
    const ctx = {
      env: { appEnv: 'staging' as const },
      settings: DEFAULT_PROVIDER_SETTINGS,
      guard: async () => {},
    };
    const mock = await runEngine('ai', findTool('ai-summarize')!, input, { consent: true }, ctx);
    expect(mock.mock).toBe(true);
    expect(mock.calls[0]).toMatchObject({ provider: 'openai', mode: 'mock' });
    expect(mock.text).toContain('$1,200.00');

    // Production without credentials: unavailable, never a mock.
    await expect(
      runEngine(
        'ai',
        findTool('ai-summarize')!,
        input,
        { consent: true },
        { ...ctx, env: { appEnv: 'production' } },
      ),
    ).rejects.toThrow(/not available/);

    // Live: the request goes to OpenAI with store=false and the configured model.
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: '# Summary\nA supply agreement.' }],
            },
          ],
          usage: { input_tokens: 100, output_tokens: 20 },
        }),
      );
    }) as unknown as typeof fetch;
    let guarded = 0;
    const live = await runEngine(
      'ai',
      findTool('ai-summarize')!,
      input,
      { consent: true },
      {
        env: { appEnv: 'staging', openai: { apiKey: 'sk-test', model: 'gpt-5.4-mini' } },
        settings: {
          ...DEFAULT_PROVIDER_SETTINGS,
          openai: {
            ...DEFAULT_PROVIDER_SETTINGS.openai,
            inputPerMillionMicros: 1_000_000,
            outputPerMillionMicros: 2_000_000,
          },
        },
        guard: async () => {
          guarded++;
        },
        fetch: fakeFetch,
      },
    );
    expect(guarded).toBe(1);
    expect(live.mock).toBe(false);
    expect(seen[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(seen[0]!.body).toMatchObject({ model: 'gpt-5.4-mini', store: false });
    expect(live.calls[0]).toMatchObject({
      mode: 'live',
      inputTokens: 100,
      outputTokens: 20,
      costMicros: 140,
    });
  });
});

describe('sessions, charging and favorites', () => {
  it('accepts only what a tool takes', async () => {
    const s = await createToolSession(
      db,
      { userId: owner },
      { workspaceId: ws, tool: 'watermark' },
      LIMITS,
    );
    await expect(
      addToolInput(
        db,
        storage,
        { userId: owner },
        s.id,
        { filename: 'x.png', bytes: png() },
        LIMITS,
      ),
    ).rejects.toThrow(/accepts PDF/);
    const c = await session('create-pdf', [
      { name: 'a.png', bytes: png() },
      { name: 'b.png', bytes: png(300, 500) },
    ]);
    expect(c.tool).toBe('create');
    expect(c.inputs[0]!.contentType).toBe('image/png');
  });

  it('runs free when credits are off, and charges reserved credits only on success', async () => {
    const free = await session('page-numbers', [
      { name: 'doc.pdf', bytes: await textPdf([['a'], ['b']]) },
    ]);
    const r0 = await runTool(
      db,
      storage,
      { userId: owner },
      free.id,
      {
        params: {
          op: 'page_numbers',
          position: 'bottom_right',
          format: 'n',
          scope: { mode: 'all' },
        },
      },
      {},
      OPTS,
    );
    expect(r0.operation.chargeMethod).toBe('none');
    expect(r0.operation.slug).toBe('page-numbers');

    await setFlag('universal_document_credits_enabled', true);
    try {
      const s = await session('watermark', [{ name: 'doc.pdf', bytes: await textPdf([['a']]) }]);
      const q = await quoteToolRun(db, { userId: owner }, s.id, {}, OPTS);
      expect(q.credits).toBe(100);
      expect(q.explanation).toBe('100 credits');
      expect(q.charged).toBe(true);
      const params = {
        params: {
          op: 'watermark',
          kind: 'text',
          text: 'DRAFT',
          position: 'center',
          scope: { mode: 'all' },
        },
        runId: 'run-water-1',
      };
      // Not enough credits: nothing is processed or charged.
      await expect(runTool(db, storage, { userId: owner }, s.id, params, {}, OPTS)).rejects.toThrow(
        /Not enough Document Credits/,
      );
      await buyCredits(500);
      const before = await balance();
      const r = await runTool(db, storage, { userId: owner }, s.id, params, {}, OPTS);
      expect(r.creditsCharged).toBe(100);
      expect(r.operation.chargeMethod).toBe('credits');
      expect(await balance()).toBe(before - 100);
      // A retry with the same run id returns the same result without charging again.
      const again = await runTool(db, storage, { userId: owner }, s.id, params, {}, OPTS);
      expect(again.replay).toBe(true);
      expect(await balance()).toBe(before - 100);

      // A failed run releases its reservation.
      const bad = await session('protect', [{ name: 'doc.pdf', bytes: await textPdf([['a']]) }]);
      const b2 = await balance();
      await expect(
        runTool(
          db,
          storage,
          { userId: owner },
          bad.id,
          { params: { mode: 'unlock', password: 'x' }, runId: 'run-bad-1' },
          {},
          OPTS,
        ),
      ).rejects.toThrow(AppError);
      expect(await balance()).toBe(b2);

      // Mock provider runs are samples: never charged.
      const ai = await session('ai-summarize', [
        { name: 'c.pdf', bytes: await textPdf([['The tenant shall pay rent monthly.']]) },
      ]);
      const air = await runTool(
        db,
        storage,
        { userId: owner },
        ai.id,
        { params: { consent: true }, runId: 'run-ai-1' },
        {},
        OPTS,
      );
      expect(air.mock).toBe(true);
      expect(air.operation.chargeMethod).toBe('free');
      expect(air.text).toContain('tenant');
      expect(await balance()).toBe(b2);
    } finally {
      await setFlag('universal_document_credits_enabled', false);
    }
  }, 60_000);

  it('Pay Once: priced by the admin, used by exactly one run', async () => {
    await saveToolsAdmin(
      db,
      { userId: admin },
      {
        disabled: [],
        oneTimeCents: { compress: 99 },
        pageSurcharge: { includedPages: 20, perBlock: 5, blockPages: 20 },
      },
    );
    const s = await session('compress', [{ name: 'doc.pdf', bytes: await textPdf([['a']]) }]);
    expect((await quoteToolRun(db, { userId: owner }, s.id, {}, OPTS)).oneTimeCents).toBe(99);
    await expect(
      runTool(
        db,
        storage,
        { userId: owner },
        s.id,
        { params: { level: 'balanced' }, payment: 'pay_once' },
        {},
        OPTS,
      ),
    ).rejects.toThrow(/Pay Once has not been completed/);
    const plan = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'tool_operation',
      toolSessionId: s.id,
    });
    expect(plan.lineItem.amountCents).toBe(99);
    const sid = `cs_test_payonce_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
    await applyCheckoutCompleted(db, facts(sid, 99));
    expect((await quoteToolRun(db, { userId: owner }, s.id, {}, OPTS)).paidOnce).toBe(true);
    const r = await runTool(
      db,
      storage,
      { userId: owner },
      s.id,
      { params: { level: 'balanced' }, payment: 'pay_once' },
      {},
      OPTS,
    );
    expect(r.operation.chargeMethod).toBe('pay_once');
    expect(r.operation.paymentId).toBe(plan.paymentId);
    await expect(
      runTool(
        db,
        storage,
        { userId: owner },
        s.id,
        { params: { level: 'balanced' }, payment: 'pay_once' },
        {},
        OPTS,
      ),
    ).rejects.toThrow(/Pay Once has not been completed/);
    // Only platform admins change tool settings.
    await expect(
      saveToolsAdmin(
        db,
        { userId: owner },
        {
          disabled: [],
          oneTimeCents: {},
          pageSurcharge: { includedPages: 1, perBlock: 1, blockPages: 1 },
        },
      ),
    ).rejects.toThrow();
  });

  it('continues with another tool without uploading again', async () => {
    const s = await session('watermark', [{ name: 'plan.pdf', bytes: await textPdf([['Plan']]) }]);
    await runTool(
      db,
      storage,
      { userId: owner },
      s.id,
      {
        params: {
          op: 'watermark',
          kind: 'text',
          text: 'DRAFT',
          position: 'center',
          scope: { mode: 'all' },
        },
      },
      {},
      OPTS,
    );
    const next = await continueWithTool(db, storage, { userId: owner }, s.id, { tool: 'protect' });
    expect(next.tool).toBe('protect');
    expect(next.inputs).toHaveLength(1);
    expect((next.draft as { continuedFrom?: string }).continuedFrom).toBe(s.id);
    const r = await runTool(
      db,
      storage,
      { userId: owner },
      next.id,
      { params: { mode: 'protect', password: 'secret-pw' } },
      {},
      OPTS,
    );
    expect(JSON.stringify(r.operation.params)).not.toContain('secret-pw');
    expect(JSON.stringify(r.session.draft)).not.toContain('secret-pw');
    const out = await readToolOutput(db, storage, { userId: owner }, next.id);
    expect(await isEncrypted(out.bytes)).toBe(true);
  }, 30_000);

  it('keeps favorites per person', async () => {
    expect(await listToolFavorites(db, { userId: owner })).toEqual([]);
    await setToolFavorite(db, { userId: owner }, 'merge', true);
    await setToolFavorite(db, { userId: owner }, 'redact', true);
    expect(await listToolFavorites(db, { userId: owner })).toEqual(['merge', 'redact']);
    expect(await listToolFavorites(db, { userId: admin })).toEqual([]);
    expect(await setToolFavorite(db, { userId: owner }, 'merge', false)).toEqual(['redact']);
    await expect(setToolFavorite(db, { userId: owner }, 'nope', true)).rejects.toThrow(AppError);
  });

  it('reports usage and provider status to platform admins only', async () => {
    const report = await getDocumentToolsReport(db, { userId: admin }, 30);
    expect(report.by_tool.some((t) => t.tool === 'watermark')).toBe(true);
    await expect(getDocumentToolsReport(db, { userId: owner }, 30)).rejects.toThrow();
    const dash = await getProviderDashboard(db, { userId: admin }, { appEnv: 'test' });
    const openai = dash.providers.find((p) => p.provider === 'openai')!;
    expect(openai.mode).toBe('mock');
    expect(openai.stats.mock).toBeGreaterThan(0);
    await saveProviderSettings(
      db,
      { userId: admin },
      {
        ...DEFAULT_PROVIDER_SETTINGS,
        adobe: { ...DEFAULT_PROVIDER_SETTINGS.adobe, enabled: false },
      },
    );
    await expect(
      saveProviderSettings(db, { userId: owner }, DEFAULT_PROVIDER_SETTINGS),
    ).rejects.toThrow();
  });
});
