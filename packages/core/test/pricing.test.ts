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
  runTool,
  quoteToolRun,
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
  getCreditSettings,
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

let savedConfig: { key: string; value: unknown; description: string | null }[] = [];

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
  savedConfig = (await own.db.execute(
    sql`select key, value, description from app_config where key in ('pricing.approvals', 'document_credits.settings')`,
  )) as unknown as typeof savedConfig;
});
afterAll(async () => {
  // Put back the seeded state so later suites (and the e2e run on the same database) see it.
  await setFlag(true);
  await own.db.execute(
    sql`delete from app_config where key in ('pricing.approvals', 'document_credits.settings')`,
  );
  for (const row of savedConfig)
    await own.db.execute(
      sql`insert into app_config (key, value, description) values (${row.key}, ${JSON.stringify(row.value)}::jsonb, ${row.description})`,
    );
  await close();
  await own.close();
});

describe('wallet funding at 100 credits = $1', () => {
  it('presets and custom amounts charge exactly and fund the wallet once', async () => {
    for (const [credits, cents] of [
      [1000, 1000],
      [2000, 2000],
      [5000, 5000],
      [10000, 10000],
      [50000, 50000],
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
    expect(await balance()).toBe(before + 3500);
    // A repeated webhook funds nothing more.
    await applyCheckoutCompleted(db, facts(sid, 3500));
    expect(await balance()).toBe(before + 3500);
    // A failed payment funds nothing.
    const f = await beginCheckout(db, { userId: owner }, ws, {
      kind: 'document_credits',
      amountMinor: 1500,
    });
    const fsid = `cs_test_prfail_${Date.now()}`;
    await attachCheckoutSession(db, { userId: owner }, f.paymentId, fsid);
    await applyCheckoutClosed(db, fsid, 'failed');
    expect(await balance()).toBe(before + 3500);
  });
});

describe('service quotes', () => {
  it('quotes by billing unit with included usage, extra blocks and the $1 minimum', () => {
    const ocr = servicePriceSchema.parse({
      service: 'ocr',
      label: 'OCR & Scan',
      category: 'tools',
      credits: 300,
      unit: 'page',
      includedUnits: 20,
      additionalCredits: 100,
      blockUnits: 10,
      maxUnits: 500,
    });
    expect(quoteService(ocr, { pages: 12 }).credits).toBe(300);
    expect(quoteService(ocr, { pages: 21 }).credits).toBe(400);
    expect(quoteService(ocr, { pages: 45 }).credits).toBe(600);
    expect(quoteService(ocr, { pages: 501 }).overLimit).toMatch(/up to 500 pages/);
    expect(quoteService(ocr, { pages: 12 }).explanation).toBe(
      '300 credits; includes 20 pages; 100 more per 10 pages',
    );
    const cheap = servicePriceSchema.parse({ ...ocr, credits: 0, minCredits: 0, unit: 'document' });
    // Never priced below the market minimum when chargeable…
    expect(quoteService({ ...cheap, credits: 100 }, {}, { minCreditsForCharge: 200 }).credits).toBe(
      200,
    );
    // …and a list with a chargeable service below $1 cannot be published.
    expect(
      priceListProblems([{ ...ocr, credits: 100, minCredits: 0 }], { USD: 200 }, 1)[0],
    ).toMatch(/below the \$2.00 minimum/);
  });

  it('uses the published workbook prices for tools, signing, OCR and translation', async () => {
    const pricing = await activeServicePricing(db);
    const credits = Object.fromEntries(pricing.prices.map((p) => [p.service, p.credits]));
    expect(credits).toMatchObject({
      'create-pdf': 100,
      merge: 100,
      split: 100,
      edit: 200,
      compress: 100,
      'convert-to-pdf': 100,
      'convert-from-pdf': 200,
      protect: 100,
      watermark: 100,
      redact: 100,
      organize: 100,
      'send-for-signature': 200,
      'self-sign': 200,
      ocr: 300,
      'ai-translate': 100,
      'ai-summarize': 100,
      'ai-chat': 100,
    });
    expect((await quoteServiceCredits(db, 'ai-translate', { words: 900 })).credits).toBe(100);
    expect((await quoteServiceCredits(db, 'ai-translate', { words: 2500 })).credits).toBe(300);
    expect((await quoteServiceCredits(db, 'send-for-signature', { recipients: 2 })).credits).toBe(
      200,
    );
    expect((await quoteServiceCredits(db, 'send-for-signature', { recipients: 7 })).credits).toBe(
      400,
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
    expect(q.credits).toBe(200);
  });

  it('charges a tool run once, at the published price version', async () => {
    const s = await createToolSession(
      db,
      { userId: owner },
      { workspaceId: ws, tool: 'watermark' },
      LIMITS,
    );
    await addToolInput(
      db,
      storage,
      { userId: owner },
      s.id,
      { filename: 'memo.pdf', bytes: await textPdf(1) },
      LIMITS,
    );
    const params = {
      params: {
        op: 'watermark',
        kind: 'text',
        text: 'DRAFT',
        position: 'center',
        scope: { mode: 'all' },
      },
      runId: 'pricing-water-1',
    };
    const before = await balance();
    const r = await runTool(db, storage, { userId: owner }, s.id, params, {}, OPTS);
    expect(r.creditsCharged).toBe(100);
    const again = await runTool(db, storage, { userId: owner }, s.id, params, {}, OPTS);
    expect(again.replay).toBe(true);
    expect(await balance()).toBe(before - 100);
  });
});

describe('Send for Signature with Document Credits', () => {
  it('charges 200 credits only when no signing credit covers it; never twice', async () => {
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
    expect(q.quote.credits).toBe(200);
    const before = await balance();
    const sent = await payRequestWithDocumentCredits(db, actor, res.requestId, {
      liveSendingEnabled: true,
      creditsEnabled: true,
    });
    expect(sent.credits).toBe(200);
    expect(await balance()).toBe(before - 200);
    // Already sent: a second attempt neither sends nor charges again.
    await expect(
      payRequestWithDocumentCredits(db, actor, res.requestId, {
        liveSendingEnabled: true,
        creditsEnabled: true,
      }),
    ).rejects.toThrow();
    expect(await balance()).toBe(before - 200);
  });
});

describe('Founder Admin pricing', () => {
  it('drafts, previews, schedules and publishes service prices; history is kept', async () => {
    const draft = await createServicePriceDraft(db, { userId: admin });
    const prices = (draft.prices as { service: string; credits: number }[]).map((p) =>
      p.service === 'compress' ? { ...p, credits: 300 } : p,
    );
    await updateServicePriceDraft(db, { userId: admin }, draft.id, {
      prices,
      minChargeMinor: { USD: 100 },
      note: 'Compress up',
    });
    const preview = await previewServicePriceDraft(db, { userId: admin }, draft.id);
    expect(preview.changes).toEqual([
      { service: 'compress', label: 'Compress PDF', field: 'credits', from: '100', to: '300' },
    ]);
    expect(preview.problems).toEqual([]);
    // Scheduled for tomorrow: today's prices are unchanged.
    await publishServicePrices(db, { userId: admin }, draft.id, new Date(Date.now() + 86_400_000));
    expect((await quoteServiceCredits(db, 'compress', {})).credits).toBe(100);
    // Customers cannot edit prices.
    await expect(createServicePriceDraft(db, { userId: owner })).rejects.toThrow(/Founder Admin/);
    // A draft below the $1 minimum cannot be published.
    const d2 = await createServicePriceDraft(db, { userId: admin });
    await updateServicePriceDraft(db, { userId: admin }, d2.id, {
      prices: (d2.prices as { service: string }[]).map((p) =>
        p.service === 'merge'
          ? { ...p, credits: 0, minCredits: 0, additionalCredits: 100, unit: 'page' }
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
        per100Minor: 120,
        minCredits: 500,
        maxCredits: 100000,
        packages: [1000, 2000, 5000, 10000, 50000],
        allowCustom: true,
        reviewAboveCredits: null,
        note: 'Future test rate',
      },
    );
    await publishCreditRate(db, { userId: admin }, draft.id, new Date(Date.now() + 86_400_000));
    const usd = (await withBillingSystem(db, (tx) => publishedRates(tx))).find(
      (r) => r.currency === 'USD',
    );
    expect(usd?.per100Minor).toBe(100);
    await own.db.execute(sql`delete from credit_rate_versions where note = 'Future test rate'`);
  });

  it('plan credits and signing rewards are approved at the active rate; approval can be withdrawn', async () => {
    const p = await allowanceProposal(db, { userId: admin });
    const starter = p.plans.find((x) => x.code === 'starter');
    if (starter) expect(starter.proposed).toBe(1000); // $9.99 -> $10 -> 1,000 credits
    // The founder's 2026-12-12 decision (migration 0055 on real databases): 1,000 / 2,500 / 5,000.
    await approvePlanAllowances(
      db,
      { userId: admin },
      { starter: 1000, business: 2500, team: 5000 },
    );
    expect(await approvedForCurrentRate(db, 'allowances')).toBe(true);
    expect((await getCreditSettings(db)).planAllowances).toMatchObject({
      starter: 1000,
      business: 2500,
      team: 5000,
    });
    const impact = await signingRewardImpact(db, { userId: admin });
    expect(impact.perSignerValueMinor).toBe(200); // 100 + 100 credits = $2
    expect(impact.sendValueMinor).toBe(200);
    // At most 2 rewarded signers: the requester never gets back more than the request cost.
    expect(
      impact.policy.requesterCredits * impact.policy.maxRecipientsPerRequest,
    ).toBeLessThanOrEqual(impact.sendCredits);
    await approveSigningRewards(db, { userId: admin }, true);
    expect((await signingRewardImpact(db, { userId: admin })).approvedForRate).toBe(true);
    await approveSigningRewards(db, { userId: admin }, false);
    expect(await approvedForCurrentRate(db, 'rewards')).toBe(false);
    await approveSigningRewards(db, { userId: admin }, true);
    expect(await approvedForCurrentRate(db, 'rewards')).toBe(true);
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
    expect(mine.some((r) => r.kind === 'signing_charge' && r.credits === -200)).toBe(true);
    expect(
      mine.some((r) => r.kind === 'tool_usage' && r.pricingVersion?.startsWith('services:')),
    ).toBe(true);
    const rec = reconcileLedger(mine);
    expect(rec.cash.find((c) => c.currency === 'USD')!.in).toBeGreaterThanOrEqual(3500);
    expect(rec.creditsUsed).toBeGreaterThanOrEqual(300);
    await expect(
      salesUsageLedger(db, { userId: owner }, { from: new Date(0), to: new Date() }),
    ).rejects.toThrow(/Founder Admin/);
  });
});
