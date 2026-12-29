import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem } from '@st/db';
import {
  AppError,
  MemoryStorage,
  createWorkspace,
  createWorkflow,
  addWorkflowSource,
  addStepFile,
  saveWorkflow,
  getWorkflowView,
  runWorkflowStep,
  readWorkflowFile,
  saveWorkflowResult,
  listWorkflows,
  saveWorkflowPreset,
  listWorkflowPresets,
  deleteWorkflow,
  stripSecrets,
  DEFAULT_TOOL_LIMITS,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  docBalances,
  type CheckoutFacts,
  type WorkflowView,
} from '../src';
import { extractText } from '../src/document-tools/render';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 6 });
const ownerDb = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIMITS = { ...DEFAULT_TOOL_LIMITS, maxBytes: 10 * 1024 * 1024, maxPagesPerFile: 200 };
const OPTS = { env: 'test' as const, providerEnv: { appEnv: 'test' as const } };
const DOC_LIMITS = { maxBytes: 10 * 1024 * 1024, maxPages: 200 };

let owner: string;
let stranger: string;
let ws: string;
let seq = 0;
let runSeq = 0;
const runId = () => `wfrun-${++runSeq}-${Date.now()}`;

const WATERMARK = { kind: 'text', text: 'DRAFT', position: 'center', scope: { mode: 'all' } };

async function textPdf(pages: string[]) {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  for (const t of pages) d.addPage([612, 792]).drawText(t, { x: 72, y: 700, size: 14, font });
  return d.save();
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
  const sid = `cs_test_wf_${++seq}_${Date.now()}`;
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

const me = () => ({ userId: owner });

async function newWorkflow(tools: string[], pages = ['one', 'two', 'three']) {
  const wf = await createWorkflow(db, me(), { workspaceId: ws, tools });
  await addWorkflowSource(
    db,
    storage,
    me(),
    wf.id,
    { filename: 'Service Agreement.pdf', bytes: await textPdf(pages) },
    LIMITS,
  );
  return getWorkflowView(db, me(), wf.id, OPTS);
}

/** Saves settings for each step (by position), keeping order and inputs. */
async function configure(v: WorkflowView, settings: Record<string, unknown>[]) {
  await saveWorkflow(db, storage, me(), v.id, {
    revision: v.revision,
    steps: v.steps.map((s, i) => ({
      id: s.id,
      tool: s.tool,
      settings: settings[i] ?? s.settings,
      input: s.input,
    })),
  });
  return getWorkflowView(db, me(), v.id, OPTS);
}

async function runAll(v: WorkflowView, secrets?: Record<string, string>) {
  let cur = v;
  for (const stepId of v.runPlan) {
    const r = await runWorkflowStep(
      db,
      storage,
      me(),
      v.id,
      { stepId, runId: runId(), ...(secrets ? { secrets } : {}) },
      {},
      OPTS,
    );
    cur = r.view;
    if (!r.ok) break;
  }
  return cur;
}

beforeAll(async () => {
  owner = await makeUser('wf_owner');
  stranger = await makeUser('wf_stranger');
  ws = (await createWorkspace(db, me(), { name: 'Workflow WS' })).id;
  await setFlag('universal_document_credits_enabled', false);
});

afterAll(async () => {
  // Put back the seeded state so later suites (and the e2e run on the same database) see it.
  await setFlag('universal_document_credits_enabled', true);
  await close();
  await ownerDb.close();
});

describe('document workspace workflows', () => {
  it('runs two tools in sequence, each on the previous result', async () => {
    let v = await newWorkflow(['watermark', 'compress']);
    expect(v.steps.map((s) => s.state)).toEqual(['needs_settings', 'waiting']);
    v = await configure(v, [WATERMARK, { level: 'balanced' }]);
    expect(v.steps[0]!.state).toBe('ready');
    expect(v.runPlan).toHaveLength(2);
    v = await runAll(v);
    expect(v.steps.map((s) => s.state)).toEqual(['completed', 'completed']);
    expect(v.status).toBe('completed');
    expect(v.current.stepId).toBe(v.steps[1]!.id);
    const out = await readWorkflowFile(db, storage, me(), v.id, v.current.files[0]!.id);
    const text = (await extractText(out.bytes)).pages.map((p) => p.text).join(' ');
    expect(text).toContain('DRAFT');
    expect(text).toContain('two');
    // The original upload is unchanged.
    const src = await readWorkflowFile(db, storage, me(), v.id, v.sources[0]!.id);
    expect((await extractText(src.bytes)).pages.map((p) => p.text).join(' ')).not.toContain(
      'DRAFT',
    );
    // Usage records point back to the workflow and step.
    const ops = await ownerDb.db.execute(
      sql`select workflow_id, workflow_step_id, slug from document_tool_operations where workflow_id = ${v.id} order by created_at`,
    );
    expect(ops.map((r) => r.slug)).toEqual(['watermark', 'compress']);
    expect(ops[1]!.workflow_step_id).toBe(v.steps[1]!.id);
  });

  it('keeps settings when steps change, and marks later results stale', async () => {
    let v = await newWorkflow(['watermark', 'compress']);
    v = await configure(v, [WATERMARK, { level: 'low' }]);
    v = await runAll(v);
    expect(v.runPlan).toEqual([]);
    // Running a current step again does nothing and charges nothing.
    const again = await runWorkflowStep(
      db,
      storage,
      me(),
      v.id,
      { stepId: v.steps[0]!.id, runId: runId() },
      {},
      OPTS,
    );
    expect(again.skipped).toBe(true);
    // Change the first step: it and the step after need a new run; settings are kept.
    v = await configure(v, [{ ...WATERMARK, text: 'FINAL' }]);
    expect(v.steps[0]!.state).toBe('stale');
    expect(v.steps[1]!.state).toBe('waiting');
    expect(v.steps[1]!.settings).toEqual({ level: 'low' });
    expect(v.runPlan).toEqual([v.steps[0]!.id, v.steps[1]!.id]);
    expect(v.current.stepId).toBeNull();
    v = await runAll(v);
    expect(v.steps.every((s) => s.state === 'completed')).toBe(true);
  });

  it('needs a choice after a step that makes several files', async () => {
    let v = await newWorkflow(['split', 'watermark']);
    v = await configure(v, [{ mode: 'every' }, WATERMARK]);
    expect(v.runPlan).toEqual([v.steps[0]!.id]);
    v = await runAll(v);
    expect(v.steps[0]!.outputs).toHaveLength(3);
    expect(v.steps[1]!.state).toBe('needs_selection');
    await saveWorkflow(db, storage, me(), v.id, {
      revision: v.revision,
      steps: [
        { id: v.steps[0]!.id, tool: 'split', settings: v.steps[0]!.settings },
        {
          id: v.steps[1]!.id,
          tool: 'watermark',
          settings: WATERMARK,
          input: { from: 'step', stepId: v.steps[0]!.id, parts: [1] },
        },
      ],
    });
    v = await getWorkflowView(db, me(), v.id, OPTS);
    expect(v.steps[1]!.state).toBe('ready');
    expect(v.steps[1]!.inputFiles![0]!.pageCount).toBe(1);
    v = await runAll(v);
    const out = await readWorkflowFile(db, storage, me(), v.id, v.current.files[0]!.id);
    expect((await extractText(out.bytes)).pages.map((p) => p.text).join(' ')).toContain('two');
  });

  it('merges with files added to the merge step', async () => {
    let v = await newWorkflow(['merge', 'compress'], ['main']);
    expect(v.steps[0]!.state).toBe('needs_files');
    v = await addStepFile(
      db,
      storage,
      me(),
      v.id,
      v.steps[0]!.id,
      { filename: 'Exhibit A.pdf', bytes: await textPdf(['exhibit']) },
      LIMITS,
    );
    v = await configure(v, [{ mainPosition: 0 }, { level: 'low' }]);
    expect(v.steps[0]!.state).toBe('ready');
    v = await runAll(v);
    expect(v.current.files[0]!.pageCount).toBe(2);
  });

  it('blocks invalid orders and explains why', async () => {
    const v = await newWorkflow(['watermark']);
    await expect(
      saveWorkflow(db, storage, me(), v.id, {
        revision: v.revision,
        steps: [
          { tool: 'send-for-signature', settings: {} },
          { tool: 'compress', settings: {} },
        ],
      }),
    ).rejects.toThrow(/must be the last step/);
    await saveWorkflow(db, storage, me(), v.id, {
      revision: v.revision,
      steps: [
        { tool: 'convert-from-pdf', settings: { format: 'docx' } },
        { tool: 'watermark', settings: WATERMARK },
      ],
    });
    const after = await getWorkflowView(db, me(), v.id, OPTS);
    expect(after.steps[1]!.state).toBe('incompatible');
    expect(after.steps[1]!.message).toMatch(/needs a PDF/);
    await expect(
      saveWorkflow(db, storage, me(), v.id, { revision: v.revision, title: 'old tab' }),
    ).rejects.toThrow(/another tab/);
  });

  it('keeps earlier results when a step fails, and retries it', async () => {
    let v = await newWorkflow(['watermark', 'organize', 'compress']);
    v = await configure(v, [WATERMARK, { pages: [{ page: 7 }] }, { level: 'low' }]);
    v = await runAll(v);
    expect(v.steps.map((s) => s.state)).toEqual(['completed', 'failed', 'waiting']);
    expect(v.status).toBe('partial');
    expect(v.steps[1]!.message).toBeTruthy();
    v = await configure(v, [WATERMARK, { pages: [{ page: 2 }, { page: 0 }] }, { level: 'low' }]);
    expect(v.steps[0]!.state).toBe('completed');
    expect(v.runPlan).toEqual([v.steps[1]!.id, v.steps[2]!.id]);
    v = await runAll(v);
    expect(v.status).toBe('completed');
    expect(v.current.files[0]!.pageCount).toBe(2);
  });

  it('never stores passwords and asks for them at run time', async () => {
    let v = await newWorkflow(['protect']);
    v = await configure(v, [{ mode: 'protect', password: 'secret123', allowPrint: true }]);
    expect(v.steps[0]!.settings.password).toBeUndefined();
    expect(v.steps[0]!.secrets).toEqual(['password']);
    expect(stripSecrets({ password: 'x', ownerPassword: 'y', a: 1 })).toEqual({ a: 1 });
    await expect(
      runWorkflowStep(
        db,
        storage,
        me(),
        v.id,
        { stepId: v.steps[0]!.id, runId: runId() },
        {},
        OPTS,
      ),
    ).rejects.toThrow(/password/);
    v = await runAll(v, { password: 'secret123' });
    expect(v.steps[0]!.state).toBe('completed');
    const stored = await ownerDb.db.execute(
      sql`select settings::text as s from document_workflow_steps where workflow_id = ${v.id}`,
    );
    expect(String(stored[0]!.s)).not.toContain('secret123');
  });

  it('charges only for executed steps, once, against an approved quote', async () => {
    await setFlag('universal_document_credits_enabled', true);
    try {
      let v = await newWorkflow(['watermark', 'compress']);
      const start = await balance();
      v = await configure(v, [WATERMARK, { level: 'low' }]);
      // Choosing and configuring tools is free.
      expect(await balance()).toBe(start);
      expect(v.quote.total).toBe(200);
      expect(v.quote.shortfall).toBe(Math.max(0, 200 - (v.quote.available ?? 0)));
      if ((v.quote.available ?? 0) < 200) await buyCredits(1000);
      const before = await balance();
      // A lower approved amount than the quote is refused before anything runs.
      await expect(
        runWorkflowStep(
          db,
          storage,
          me(),
          v.id,
          { stepId: v.steps[0]!.id, runId: runId(), maxCredits: 0 },
          {},
          OPTS,
        ),
      ).rejects.toThrow(/price changed/);
      expect(await balance()).toBe(before);
      const id = runId();
      const first = await runWorkflowStep(
        db,
        storage,
        me(),
        v.id,
        { stepId: v.steps[0]!.id, runId: id, maxCredits: 100 },
        {},
        OPTS,
      );
      expect(first.creditsCharged).toBe(100);
      // The same click again (lost response) is not charged twice.
      const dup = await runWorkflowStep(
        db,
        storage,
        me(),
        v.id,
        { stepId: v.steps[0]!.id, runId: id },
        {},
        OPTS,
      );
      expect(dup.creditsCharged).toBe(0);
      v = await runAll(first.view);
      expect(await balance()).toBe(before - 200);
      expect(v.quote.total).toBe(0);
      const hist = await listWorkflows(db, me(), ws);
      expect(hist.find((h) => h.id === v.id)!.creditsCharged).toBe(200);
      // A failed step charges nothing.
      let f = await newWorkflow(['organize']);
      f = await configure(f, [{ pages: [{ page: 9 }] }]);
      const b2 = await balance();
      f = await runAll(f);
      expect(f.steps[0]!.state).toBe('failed');
      expect(await balance()).toBe(b2);
    } finally {
      await setFlag('universal_document_credits_enabled', false);
    }
  });

  it('hands the final PDF to the signing wizard only when earlier steps are done', async () => {
    let v = await newWorkflow(['watermark', 'send-for-signature']);
    expect(v.steps[1]!.billedBySigning).toBe(true);
    expect(v.quote.signingCredits).toBe(200);
    await expect(
      saveWorkflowResult(db, storage, me(), v.id, { forSigning: true }, DOC_LIMITS, {}, OPTS),
    ).rejects.toThrow(/remaining steps/);
    v = await configure(v, [WATERMARK]);
    v = await runAll(v);
    expect(v.runPlan).toEqual([]);
    const sent = await saveWorkflowResult(
      db,
      storage,
      me(),
      v.id,
      { forSigning: true },
      DOC_LIMITS,
      {},
      OPTS,
    );
    expect(sent.href).toBe(`/app/documents/${sent.documentId}/prepare/signers`);
    const again = await saveWorkflowResult(
      db,
      storage,
      me(),
      v.id,
      { forSigning: true },
      DOC_LIMITS,
      {},
      OPTS,
    );
    expect(again.documentId).toBe(sent.documentId);
    expect(again.created).toBe(false);
  });

  it('keeps workflows private to their creator', async () => {
    const v = await newWorkflow(['compress']);
    await expect(getWorkflowView(db, { userId: stranger }, v.id, OPTS)).rejects.toThrow(AppError);
    await expect(
      readWorkflowFile(db, storage, { userId: stranger }, v.id, v.sources[0]!.id),
    ).rejects.toThrow(/not found/i);
    await expect(
      runWorkflowStep(
        db,
        storage,
        { userId: stranger },
        v.id,
        { stepId: v.steps[0]!.id, runId: runId() },
        {},
        OPTS,
      ),
    ).rejects.toThrow(AppError);
  });

  it('saves presets without files or passwords and starts from them', async () => {
    let v = await newWorkflow(['compress', 'protect']);
    v = await configure(v, [{ level: 'high' }, { mode: 'protect', password: 'hunter22' }]);
    await saveWorkflowPreset(db, me(), v.id, { name: 'Share safely' });
    const presets = await listWorkflowPresets(db, me(), ws);
    expect(presets.filter((p) => p.builtIn).length).toBeGreaterThanOrEqual(5);
    const mine = presets.find((p) => p.name === 'Share safely')!;
    expect(JSON.stringify(mine.steps)).not.toContain('hunter22');
    const fromPreset = await createWorkflow(db, me(), { workspaceId: ws, presetId: mine.id });
    const pv = await getWorkflowView(db, me(), fromPreset.id, OPTS);
    expect(pv.steps.map((s) => s.tool)).toEqual(['compress', 'protect']);
    expect(pv.steps[0]!.settings).toEqual({ level: 'high' });
    await deleteWorkflow(db, storage, me(), pv.id);
    await expect(getWorkflowView(db, me(), pv.id, OPTS)).rejects.toThrow(/not found/i);
  });

  it('shows every tool with its price and why it cannot be used', async () => {
    const v = await newWorkflow([]);
    const byTool = Object.fromEntries(v.tools.map((t) => [t.slug, t]));
    expect(byTool['merge']!.credits).toBe(100);
    expect(byTool['ocr']!.credits).toBe(300);
    expect(byTool['send-for-signature']!.credits).toBe(200);
    expect(byTool['watermark']!.status).toBe('available');
    expect(v.recommended.length).toBeGreaterThan(0);
  });
});
