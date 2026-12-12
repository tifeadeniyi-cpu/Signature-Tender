import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createDb, withBillingSystem } from '@st/db';
import {
  MemoryStorage,
  DEFAULT_TOOL_LIMITS,
  createWorkspace,
  createDocumentFromUpload,
  saveRecipients,
  saveFields,
  markReadyToSend,
  getDocument,
  sendForSignature,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  applyCheckoutClosed,
  docBalances,
  createToolSession,
  addToolInput,
  quoteToolRun,
  quoteWorkflow,
  runToolWorkflow,
  quoteServiceCredits,
  quoteService,
  servicePriceSchema,
  priceListProblems,
  activeServicePricing,
  createServicePriceDraft,
  updateServicePriceDraft,
  previewServicePriceDraft,
  publishServicePrices,
  listServicePriceVersions,
  createCreditRateDraft,
  publishCreditRate,
  publishedRates,
  quoteSendWithCredits,
  payRequestWithDocumentCredits,
  allowanceProposal,
  approvePlanAllowances,
  signingRewardImpact,
  approveSigningRewards,
  approvedForCurrentRate,
  salesUsageLedger,
  reconcileLedger,
  type CheckoutFacts,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, makePdf } from './helpers';

const { db, close } = createDb(APP_URL, { max: 6 });
const own = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIMITS = { ...DEFAULT_TOOL_LIMITS, maxBytes: 10 * 1024 * 1024, maxPagesPerFile: 500 };
const OPTS = { env: 'test' as const, providerEnv: { appEnv: 'test' as const }, storage };
let owner: string;
let admin: string;
let ws: string;
let seq = 0;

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

async function buy(input: { credits?: number; amountMinor?: number }) {
  const plan = await beginCheckout(db, { userId: owner }, ws, {
    kind: 'document_credits',
    ...input,
  });
  const sid = `cs_test_pr_${++seq}_${Date.now()}`;
  await attachCheckoutSession(db, { userId: owner }, plan.paymentId, sid);
  await applyCheckoutCompleted(db, facts(sid, plan.lineItem.amountCents));
  return { plan, sid };
}
const balance = () =>
  withBillingSystem(db, async (tx) => (await docBalances(tx, ws)).totalAvailable);

async function textPdf(pages: number, wordsPerPage = 5) {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([612, 792]);
    const words = Array.from({ length: wordsPerPage }, (_, k) => `w${k}`);
    for (let line = 0; line * 10 < words.length; line++)
      p.drawText(words.slice(line * 10, line * 10 + 10).join(' '), {
        x: 40,
        y: 740 - line * 14,
        size: 9,
        font,
      });
  }
  return d.save();
}

async function setFlag(on: boolean) {
  await own.db.execute(
    sql`update feature_flags set enabled = ${on}, environments = ${on ? '{development,test,staging}' : '{}'}::text[] where key = 'universal_document_credits_enabled'`,
  );
}

beforeAll(async () => {
  owner = await makeUser('pr_owner');
  admin = await makeUser('pr_admin');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Pricing Co' })).id;
  await own.db.execute(sql`insert into platform_admins (user_id, note) values (${admin}, 'test')`);
  await setFlag(true);
});
afterAll(async () => {
  await setFlag(false);
  await own.db.execute(
    sql`delete from app_config where key in ('pricing.approvals', 'document_credits.settings')`,
  );
  await close();
  await own.close();
});

describe('wallet funding at 1 credit = $1', () => {
  it('presets and custom amounts charge exactly and fund the wallet once', async () => {
    for (const [credits, cents] of [
      [10, 1000],
      [20, 2000],
      [50, 5000],
      [100, 10000],
      [500, 50000],
    ] as const) {
      const p = await beginCheckout(db, { userId: owner }, ws, {
        kind: 'document_credits',
        credits,
      });
      expect(p.lineItem).toMatchObject({ amountCents: cents, currency: 'USD' });
    }
    const before = await balance();
    const { plan, sid } = await buy({ amountMinor: 3500 });
    expect(plan.lineItem.amountCents).toBe(3500);
    expect(await balance()).toBe(before + 35);
    // A repeated webhook funds nothing more.
    await applyCheckoutCompleted(db, facts(sid, 3500));
    expect(await balance()).toBe(before + 35);
    // A failed payment funds nothing.
    const f = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'document_credits',
      amountMinor: 1500,
    });
    const fsid = `cs_test_prfail_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, f.paymentId, fsid);
    await applyCheckoutClosed(db, fsid, 'failed');
    expect(await balance()).toBe(before + 35);
  });
});

describe('service quotes', () => {
  it('quotes by billing unit with included usage, extra blocks and the $1 minimum', () => {
    const ocr = servicePriceSchema.parse({
      service: 'ocr',
      label: 'OCR & Scan',
      category: 'tools',
      credits: 3,
      unit: 'page',
      includedUnits: 20,
      additionalCredits: 1,
      blockUnits: 10,
      maxUnits: 500,
    });
    expect(quoteService(ocr, { pages: 12 }).credits).toBe(3);
    expect(quoteService(ocr, { pages: 21 }).credits).toBe(4);
    expect(quoteService(ocr, { pages: 45 }).credits).toBe(6);
    expect(quoteService(ocr, { pages: 501 }).overLimit).toMatch(/up to 500 pages/);
    expect(quoteService(ocr, { pages: 12 }).explanation).toBe(
      '3 credits; includes 20 pages; 1 more per 10 pages',
    );
    const cheap = servicePriceSchema.parse({ ...ocr, credits: 0, minCredits: 0, unit: 'document' });
    // Never priced below the market minimum when chargeable…
    expect(quoteService({ ...cheap, credits: 1 }, {}, { minCreditsForCharge: 2 }).credits).toBe(2);
    // …and a list with a chargeable service below $1 cannot be published.
    expect(
      priceListProblems([{ ...ocr, credits: 1, minCredits: 0 }], { USD: 200 }, 100)[0],
    ).toMatch(/below the \$2.00 minimum/);
  });

  it('uses the published workbook prices for tools, signing, OCR and translation', async () => {
    const pricing = await activeServicePricing(db);
    const credits = Object.fromEntries(pricing.prices.map((p) => [p.service, p.credits]));
    expect(credits).toMatchObject({
      'create-pdf': 1,
      merge: 1,
      split: 1,
      edit: 2,
      compress: 1,
      'convert-to-pdf': 1,
      'convert-from-pdf': 2,
      protect: 1,
      watermark: 1,
      redact: 1,
      organize: 1,
      'send-for-signature': 2,
      'self-sign': 2,
      ocr: 3,
      'ai-translate': 1,
      'ai-summarize': 1,
      'ai-chat': 1,
    });
    expect((await quoteServiceCredits(db, 'ai-translate', { words: 900 })).credits).toBe(1);
    expect((await quoteServiceCredits(db, 'ai-translate', { words: 2500 })).credits).toBe(3);
    expect((await quoteServiceCredits(db, 'send-for-signature', { recipients: 2 })).credits).toBe(
      2,
    );
    expect((await quoteServiceCredits(db, 'send-for-signature', { recipients: 7 })).credits).toBe(
      4,
    );
  });

  it('counts the words of a document for translation before running it', async () => {
    const s = await createToolSession(
      db,
      { userId: owner },
      { workspaceId: ws, tool: 'ai-translate' },
      LIMITS,
    );
    await addToolInput(
      db,
      storage,
      { userId: owner },
      s.id,
      { filename: 'long.pdf', bytes: await textPdf(3, 500) },
      LIMITS,
    );
    const q = await quoteToolRun(db, { userId: owner }, s.id, {}, OPTS);
    expect(q.unit).toBe('word');
    expect(q.units).toBe(1500);
    expect(q.credits).toBe(2);
  });
});

describe('multi-tool workflow', () => {
  it('shows each charge and the total, charges per step on success only', async () => {
    const s = await createToolSession(
      db,
      { userId: owner },
      { workspaceId: ws, tool: 'compress' },
      LIMITS,
    );
    await addToolInput(
      db,
      storage,
      { userId: owner },
      s.id,
      { filename: 'plan.pdf', bytes: await makePdf(2) },
      LIMITS,
    );
    const steps = [
      {
        slug: 'edit',
        params: {
          objects: [
            { type: 'text', page: 1, x: 0.1, y: 0.1, width: 0.4, height: 0.05, text: 'Approved' },
          ],
        },
      },
      {
        slug: 'watermark',
        params: {
          op: 'watermark',
          kind: 'text',
          text: 'DRAFT',
          position: 'center',
          scope: { mode: 'all' },
        },
      },
      { slug: 'compress', params: { level: 'balanced' } },
    ];
    const q = await quoteWorkflow(db, { userId: owner }, s.id, steps, OPTS);
    expect(q.steps.map((x) => [x.slug, x.credits])).toEqual([
      ['edit', 2],
      ['watermark', 1],
      ['compress', 1],
    ]);
    expect(q.total).toBe(4);
    const before = await balance();
    const r = await runToolWorkflow(
      db,
      storage,
      { userId: owner },
      s.id,
      { steps, runId: 'wf-run-0001' },
      {},
      OPTS,
    );
    expect(r.creditsCharged).toBe(4);
    expect(await balance()).toBe(before - 4);
    expect(r.session.tool).toBe('compress');
    // A retry returns the same result without charging again.
    const again = await runToolWorkflow(
      db,
      storage,
      { userId: owner },
      s.id,
      { steps, runId: 'wf-run-0001' },
      {},
      OPTS,
    );
    expect(again.replay).toBe(true);
    expect(await balance()).toBe(before - 4);
    // Protect must be last.
    await expect(
      quoteWorkflow(db, { userId: owner }, s.id, [{ slug: 'protect', params: {} }, ...steps], OPTS),
    ).rejects.toThrow();
  }, 60_000);

  it('does not start a workflow the balance cannot finish', async () => {
    const poor = (await createWorkspace(db, { userId: owner }, { name: 'Empty Co' })).id;
    const s = await createToolSession(
      db,
      { userId: owner },
      { workspaceId: poor, tool: 'compress' },
      LIMITS,
    );
    await addToolInput(
      db,
      storage,
      { userId: owner },
      s.id,
      { filename: 'a.pdf', bytes: await makePdf(1) },
      LIMITS,
    );
    await expect(
      runToolWorkflow(
        db,
        storage,
        { userId: owner },
        s.id,
        { steps: [{ slug: 'compress', params: { level: 'balanced' } }], runId: 'wf-run-poor1' },
        {},
        OPTS,
      ),
    ).rejects.toThrow(/Not enough Document Credits/);
  });
});

describe('Send for Signature with Document Credits', () => {
  it('charges 2 credits only when no signing credit covers it; never twice', async () => {
    const actor = { userId: owner };
    const { id } = await createDocumentFromUpload(
      db,
      storage,
      actor,
      {
        workspaceId: ws,
        title: 'Lease',
        documentType: 'agreement',
        filename: 'l.pdf',
        bytes: await makePdf(1),
      },
      { maxBytes: 5 * 1024 * 1024, maxPages: 10 },
    );
    await saveRecipients(
      db,
      actor,
      id,
      {
        signingOrderEnabled: false,
        recipients: [
          {
            name: 'Ann',
            email: 'ann@example.test',
            role: 'signer',
            signingOrder: 1,
            authMethod: 'email_link',
          },
        ],
      },
      { maxSigners: 5 },
    );
    const d = await getDocument(db, actor, id);
    await saveFields(db, actor, id, [
      {
        recipientId: d.recipients[0]!.id,
        type: 'signature',
        page: 1,
        x: 0.1,
        y: 0.7,
        width: 0.3,
        height: 0.06,
      },
    ]);
    expect(await markReadyToSend(db, actor, id)).toEqual([]);
    const res = await sendForSignature(db, storage, actor, id, {
      mode: 'live',
      testSigningEnabled: true,
      liveSendingEnabled: true,
      specializedAck: { source: 'sender' },
    });
    expect(res.status).toBe('awaiting_payment');
    const q = await quoteSendWithCredits(db, actor, res.requestId);
    expect(q.quote.credits).toBe(2);
    const before = await balance();
    const sent = await payRequestWithDocumentCredits(db, actor, res.requestId, {
      liveSendingEnabled: true,
      creditsEnabled: true,
    });
    expect(sent.credits).toBe(2);
    expect(await balance()).toBe(before - 2);
    // Already sent: a second attempt neither sends nor charges again.
    await expect(
      payRequestWithDocumentCredits(db, actor, res.requestId, {
        liveSendingEnabled: true,
        creditsEnabled: true,
      }),
    ).rejects.toThrow();
    expect(await balance()).toBe(before - 2);
  });
});

describe('Founder Admin pricing', () => {
  it('drafts, previews, schedules and publishes service prices; history is kept', async () => {
    const draft = await createServicePriceDraft(db, { userId: admin });
    const prices = (draft.prices as { service: string; credits: number }[]).map((p) =>
      p.service === 'compress' ? { ...p, credits: 3 } : p,
    );
    await updateServicePriceDraft(db, { userId: admin }, draft.id, {
      prices,
      minChargeMinor: { USD: 100 },
      note: 'Compress up',
    });
    const preview = await previewServicePriceDraft(db, { userId: admin }, draft.id);
    expect(preview.changes).toEqual([
      { service: 'compress', label: 'Compress PDF', field: 'credits', from: '1', to: '3' },
    ]);
    expect(preview.problems).toEqual([]);
    // Scheduled for tomorrow: today's prices are unchanged.
    await publishServicePrices(db, { userId: admin }, draft.id, new Date(Date.now() + 86_400_000));
    expect((await quoteServiceCredits(db, 'compress', {})).credits).toBe(1);
    // Customers cannot edit prices.
    await expect(createServicePriceDraft(db, { userId: owner })).rejects.toThrow(/Founder Admin/);
    // A draft below the $1 minimum cannot be published.
    const d2 = await createServicePriceDraft(db, { userId: admin });
    await updateServicePriceDraft(db, { userId: admin }, d2.id, {
      prices: (d2.prices as { service: string }[]).map((p) =>
        p.service === 'merge'
          ? { ...p, credits: 0, minCredits: 0, additionalCredits: 1, unit: 'page' }
          : p,
      ),
      minChargeMinor: { USD: 100 },
      note: 'bad',
    });
    // merge at 0 base credits is free, which is allowed; raise the minimum to make one fail instead
    await updateServicePriceDraft(db, { userId: admin }, d2.id, {
      prices: d2.prices,
      minChargeMinor: { USD: 300 },
      note: 'too low',
    });
    await expect(publishServicePrices(db, { userId: admin }, d2.id)).rejects.toThrow(
      /below the \$3.00 minimum/,
    );
    const versions = await listServicePriceVersions(db, { userId: admin });
    expect(versions.length).toBeGreaterThanOrEqual(3);
    // Clean up so later tests see today's prices.
    await own.db.execute(
      sql`delete from service_price_versions where note in ('Compress up', 'too low')`,
    );
  });

  it('rate versions can be scheduled and never change past payments', async () => {
    const draft = await createCreditRateDraft(
      db,
      { userId: admin },
      {
        currency: 'USD',
        per100Minor: 12000,
        minCredits: 5,
        maxCredits: 10000,
        packages: [10, 20, 50, 100, 500],
        allowCustom: true,
        reviewAboveCredits: 5000,
        note: 'Future test rate',
      },
    );
    await publishCreditRate(db, { userId: admin }, draft.id, new Date(Date.now() + 86_400_000));
    const usd = (await withBillingSystem(db, (tx) => publishedRates(tx))).find(
      (r) => r.currency === 'USD',
    );
    expect(usd?.per100Minor).toBe(10000);
    await own.db.execute(sql`delete from credit_rate_versions where note = 'Future test rate'`);
  });

  it('plan allowances and signing rewards wait for approval at the active rate', async () => {
    const p = await allowanceProposal(db, { userId: admin });
    const starter = p.plans.find((x) => x.code === 'starter');
    if (starter) expect(starter.proposed).toBe(10); // $9.99 -> 10 credits at $1
    expect(await approvedForCurrentRate(db, 'allowances')).toBe(false);
    await approvePlanAllowances(db, { userId: admin }, { starter: 10, business: 25, team: 50 });
    expect(await approvedForCurrentRate(db, 'allowances')).toBe(true);
    const impact = await signingRewardImpact(db, { userId: admin });
    expect(impact.perSignerValueMinor).toBe(2000); // 10 + 10 credits = $20
    expect(impact.sendValueMinor).toBe(200);
    expect(impact.approvedForRate).toBe(false);
    await approveSigningRewards(db, { userId: admin }, true);
    expect(await approvedForCurrentRate(db, 'rewards')).toBe(true);
    await approveSigningRewards(db, { userId: admin }, false);
    expect(await approvedForCurrentRate(db, 'rewards')).toBe(false);
  });

  it('the Sales & Usage Ledger separates cash, usage and promotions and reconciles', async () => {
    const rows = await salesUsageLedger(
      db,
      { userId: admin },
      {
        from: new Date(Date.now() - 86_400_000),
        to: new Date(Date.now() + 60_000),
      },
    );
    const mine = rows.filter((r) => r.workspace === 'Pricing Co');
    expect(mine.some((r) => r.kind === 'custom_credit_purchase' && r.amountMinor === 3500)).toBe(
      true,
    );
    expect(mine.some((r) => r.kind === 'signing_charge' && r.credits === -2)).toBe(true);
    expect(
      mine.some((r) => r.kind === 'tool_usage' && r.pricingVersion?.startsWith('services:')),
    ).toBe(true);
    const rec = reconcileLedger(mine);
    expect(rec.cash.find((c) => c.currency === 'USD')!.in).toBeGreaterThanOrEqual(3500);
    expect(rec.creditsUsed).toBeGreaterThanOrEqual(6);
    await expect(
      salesUsageLedger(db, { userId: owner }, { from: new Date(0), to: new Date() }),
    ).rejects.toThrow(/Founder Admin/);
  });
});
