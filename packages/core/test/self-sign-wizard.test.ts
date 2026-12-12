import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { deflateSync, crc32 } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem } from '@st/db';
import {
  createWorkspace,
  createDocumentFromUpload,
  ensureSelfSignSession,
  saveSelfSignDraft,
  getSelfSignWizard,
  commitSelfSignFields,
  signSelfDocument,
  selfSignQuote,
  selfSignDisclosure,
  listSelfSignDrafts,
  flagSelfSignReplacement,
  beginCheckout,
  attachCheckoutSession,
  applyCheckoutCompleted,
  docBalances,
  CREDIT_SETTINGS_KEY,
  MemoryStorage,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, makePdf } from './helpers';

const { db, close } = createDb(APP_URL, { max: 6 });
const ownerDb = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const OPTS = { liveSendingEnabled: true, testSigningEnabled: true, creditsEnabled: true };
let me: string, other: string, ws: string;

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function png(w = 60, h = 20) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw[y * (w * 4 + 1) + 1 + x * 4 + 3] = x % 7 === y % 7 ? 255 : 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

async function upload(pages = 2) {
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    { userId: me },
    {
      workspaceId: ws,
      title: 'Service Agreement',
      documentType: 'agreement',
      filename: 'Service Agreement.pdf',
      bytes: await makePdf(pages),
    },
    { maxBytes: 5 * 1024 * 1024, maxPages: 50 },
  );
  return id;
}

const FIELDS = [
  {
    key: 'a',
    type: 'signature' as const,
    page: 1,
    x: 0.1,
    y: 0.7,
    width: 0.3,
    height: 0.08,
    required: true,
    label: null,
    value: null,
  },
  {
    key: 'b',
    type: 'date_signed' as const,
    page: 1,
    x: 0.5,
    y: 0.72,
    width: 0.2,
    height: 0.035,
    required: true,
    label: null,
    value: null,
  },
  {
    key: 'c',
    type: 'text' as const,
    page: 2,
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.035,
    required: true,
    label: 'Title',
    value: 'Director',
  },
  {
    key: 'd',
    type: 'checkbox' as const,
    page: 2,
    x: 0.1,
    y: 0.3,
    width: 0.03,
    height: 0.023,
    required: false,
    label: null,
    value: 'true',
  },
];

async function prepared() {
  const id = await upload();
  let s = await ensureSelfSignSession(db, { userId: me }, id);
  const r = await saveSelfSignDraft(db, { userId: me }, id, {
    revision: s.revision,
    fields: FIELDS,
    signature: {
      method: 'typed',
      pngBase64: png(),
      typedText: 'Jordan Ellis',
      font: 'great-vibes',
      ink: '#0D1B33',
    },
  });
  await commitSelfSignFields(db, { userId: me }, id, r.revision);
  s = (await getSelfSignWizard(db, { userId: me }, id)).session;
  return { id, revision: s.revision };
}

beforeAll(async () => {
  me = await makeUser('wizard_me');
  other = await makeUser('wizard_other');
  ws = (await createWorkspace(db, { userId: me }, { name: 'Wizard WS' })).id;
});
afterAll(async () => {
  await ownerDb.db.execute(sql`delete from app_config where key = ${CREDIT_SETTINGS_KEY}`);
  await close();
  await ownerDb.close();
});

describe('sign for yourself wizard', () => {
  it('creates one draft, makes you the only signer, and keeps work across saves', async () => {
    const id = await upload();
    const s1 = await ensureSelfSignSession(db, { userId: me }, id);
    const s2 = await ensureSelfSignSession(db, { userId: me }, id);
    expect(s2.id).toBe(s1.id);
    const saved = await saveSelfSignDraft(db, { userId: me }, id, {
      revision: s1.revision,
      fields: FIELDS,
    });
    // A stale window cannot overwrite newer work.
    await expect(
      saveSelfSignDraft(db, { userId: me }, id, { revision: s1.revision, fields: [] }),
    ).rejects.toThrow(/another window/);
    const w = await getSelfSignWizard(db, { userId: me }, id);
    expect(w.session.revision).toBe(saved.revision);
    expect(w.session.fields).toHaveLength(4);
    expect(w.readiness.map((r) => r.key)).toEqual(['signature']);
    expect((await listSelfSignDrafts(db, { userId: me })).some((d) => d.documentId === id)).toBe(
      true,
    );
    // Someone else cannot see or change it.
    await expect(getSelfSignWizard(db, { userId: other }, id)).rejects.toThrow();
  });

  it('flags placements after a replacement instead of deleting them', async () => {
    const id = await upload(2);
    const s = await ensureSelfSignSession(db, { userId: me }, id);
    await saveSelfSignDraft(db, { userId: me }, id, { revision: s.revision, fields: FIELDS });
    await flagSelfSignReplacement(db, { userId: me }, id);
    const w = await getSelfSignWizard(db, { userId: me }, id);
    expect(w.session.fields).toHaveLength(4);
    expect(w.session.fields.every((f) => f.needsReview)).toBe(true);
    expect(w.readiness.some((r) => r.key.startsWith('review:'))).toBe(true);
  });

  it('test signing: requires consent, signs once, finalizes with certificate', async () => {
    const { id, revision } = await prepared();
    const d = await selfSignDisclosure(db);
    await expect(
      signSelfDocument(
        db,
        storage,
        { userId: me },
        id,
        {
          revision,
          agree: false as unknown as true,
          reviewed: true,
          disclosureVersion: d.version,
          payWith: 'test',
        },
        OPTS,
      ),
    ).rejects.toThrow();
    const input = {
      revision,
      agree: true as const,
      reviewed: true as const,
      disclosureVersion: d.version,
      payWith: 'test' as const,
      timeZone: 'America/Chicago',
    };
    const [a, b] = await Promise.all([
      signSelfDocument(db, storage, { userId: me }, id, input, OPTS),
      signSelfDocument(db, storage, { userId: me }, id, input, OPTS),
    ]);
    expect([a.status, b.status].sort()).toEqual(['completed', 'in_progress']);
    const w = await getSelfSignWizard(db, { userId: me }, id);
    expect(w.session.status).toBe('completed');
    expect(w.request).toMatchObject({
      status: 'completed',
      isTest: true,
      recipientStatus: 'signed',
    });
    expect(w.request?.signedFileId).toBeTruthy();
    expect(w.request?.certificateFileId).toBeTruthy();
    // Repeating after completion does nothing new.
    const again = await signSelfDocument(db, storage, { userId: me }, id, input, OPTS);
    expect(again.status).toBe('completed');
    const n = (await ownerDb.db.execute(
      sql`select count(*)::int as n from signing_requests where document_id = ${id}::uuid`,
    )) as unknown as { n: number }[];
    expect(n[0]!.n).toBe(1);
    // A signed draft can no longer be edited.
    await expect(
      saveSelfSignDraft(db, { userId: me }, id, { revision: w.session.revision, fields: [] }),
    ).rejects.toThrow();
  });

  it('blocks signing until required fields are complete', async () => {
    const id = await upload();
    const s = await ensureSelfSignSession(db, { userId: me }, id);
    const r = await saveSelfSignDraft(db, { userId: me }, id, {
      revision: s.revision,
      fields: [{ ...FIELDS[2]!, value: '' }, FIELDS[0]!],
      signature: { method: 'drawn', pngBase64: png() },
    });
    await expect(
      signSelfDocument(
        db,
        storage,
        { userId: me },
        id,
        {
          revision: r.revision,
          agree: true,
          reviewed: true,
          disclosureVersion: 'x',
          payWith: 'test',
        },
        OPTS,
      ),
    ).rejects.toThrow(/Fill in the Title field/);
  });

  it('live: asks for payment, then signs once the $0.99 payment is confirmed', async () => {
    const { id, revision } = await prepared();
    const d = await selfSignDisclosure(db);
    const input = {
      revision,
      agree: true as const,
      reviewed: true as const,
      disclosureVersion: d.version,
      payWith: 'card' as const,
      specializedAck: true,
    };
    const first = await signSelfDocument(db, storage, { userId: me }, id, input, OPTS);
    expect(first.status).toBe('needs_payment');
    const requestId = (first as { requestId: string }).requestId;
    const plan = await beginCheckout(db, { userId: me }, ws, { kind: 'request', requestId });
    expect(plan.lineItem.amountCents).toBe(99);
    const sid = `cs_test_wiz_${Date.now()}`;
    await attachCheckoutSession(db, { userId: me }, plan.paymentId, sid);
    const out = await applyCheckoutCompleted(db, {
      sessionId: sid,
      mode: 'payment',
      paymentStatus: 'paid',
      amountSubtotal: 99,
      currency: 'usd',
      paymentIntentId: `pi_${sid}`,
      invoiceId: null,
      customerId: null,
      subscriptionId: null,
    });
    expect(out.action).toBe('dispatch');
    const { sendPaidRequest } = await import('../src');
    await sendPaidRequest(db, { userId: me }, requestId, { liveSendingEnabled: true });
    const done = await signSelfDocument(db, storage, { userId: me }, id, input, OPTS);
    expect(done.status).toBe('completed');
  });

  it('live with Document Credits: quotes the configured cost and redeems it exactly once', async () => {
    await ownerDb.db.execute(sql`
      insert into app_config (key, value, description) values (${CREDIT_SETTINGS_KEY},
        ${JSON.stringify({ serviceCosts: [{ service: 'self-sign', label: 'Sign for Yourself', category: 'signing', credits: 30, status: 'approved' }] })}::jsonb, 'test')
      on conflict (key) do update set value = excluded.value`);
    const plan = await beginCheckout(db, { userId: me }, ws, {
      kind: 'document_credits',
      credits: 5000,
    });
    const sid = `cs_test_wizdc_${Date.now()}`;
    await attachCheckoutSession(db, { userId: me }, plan.paymentId, sid);
    await applyCheckoutCompleted(db, {
      sessionId: sid,
      mode: 'payment',
      paymentStatus: 'paid',
      amountSubtotal: 5000,
      currency: 'usd',
      paymentIntentId: `pi_${sid}`,
      invoiceId: null,
      customerId: null,
      subscriptionId: null,
    });
    const q = await selfSignQuote(db, { userId: me }, ws, { creditsEnabled: true });
    // The published service price version (Self-Sign = 2 credits) wins over the older setting.
    expect(q.credits).toMatchObject({ cost: 200, available: 5000, sufficient: true });
    expect(q.payPerUse.label).toBe('$0.99');

    const { id, revision } = await prepared();
    const d = await selfSignDisclosure(db);
    const res = await signSelfDocument(
      db,
      storage,
      { userId: me },
      id,
      {
        revision,
        agree: true,
        reviewed: true,
        disclosureVersion: d.version,
        payWith: 'credits',
        specializedAck: true,
      },
      OPTS,
    );
    expect(res.status).toBe('completed');
    const b = await withBillingSystem(db, (tx) => docBalances(tx, ws));
    expect(b.totalAvailable).toBe(4800);
    expect(b.totalReserved).toBe(0);
  });
});
