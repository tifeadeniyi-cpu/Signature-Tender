import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { deflateSync, crc32 } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { createDb, withBillingSystem, schema } from '@st/db';
import {
  saveSigningRewardPolicy,
  signingRewardSummary,
  getSigningRewardPolicy,
  MemoryStorage,
  createWorkspace,
  createDocumentFromUpload,
  saveRecipients,
  saveSettings,
  saveFields,
  getDocument,
  markReadyToSend,
  sendForSignature,
  startSigning,
  getSignerView,
  giveConsent,
  getSigningWorkspace,
  adoptSignature,
  completeSigning,
  finalizeRequest,
  fulfillSigningRewards,
  retryPendingSigningRewards,
  reverseSigningReward,
  markSignerAccount,
  documentCreditBalances,
  potentialSigningRewards,
  signingRewardPolicySchema,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { makeUser, makePdf } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const own = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const TEST = { mode: 'test' as const, testSigningEnabled: true };
let sender: string, alice: string, bob: string, ws: string, aliceWs: string;
const email = (id: string) => `${id}@example.test`;

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function png() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(40, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc((40 * 4 + 1) * 16))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

/** Sends a request to the given people. Test-mode send, then marked as a real request below. */
async function send(
  people: { name: string; email: string; role?: 'signer' | 'cc' }[],
  signIn: boolean,
) {
  const actor = { userId: sender };
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    {
      workspaceId: ws,
      title: 'Service Agreement',
      documentType: 'agreement',
      filename: 's.pdf',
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
      recipients: people.map((p) => ({
        name: p.name,
        email: p.email,
        role: p.role ?? 'signer',
        signingOrder: 1,
        authMethod: 'email_link' as const,
      })),
    },
    { maxSigners: 5 },
  );
  await saveSettings(db, actor, id, {
    settings: { requireAccountSignIn: signIn, reminderEnabled: false },
  });
  const d = await getDocument(db, actor, id);
  await saveFields(
    db,
    actor,
    id,
    d.recipients
      .filter((r) => r.role === 'signer')
      .map((r) => ({
        recipientId: r.id,
        type: 'signature' as const,
        page: 1,
        x: 0.1,
        y: 0.7,
        width: 0.3,
        height: 0.06,
      })),
  );
  expect(await markReadyToSend(db, actor, id)).toEqual([]);
  const sent = await sendForSignature(db, storage, actor, id, TEST);
  // Rewards never apply to free test requests; treat this one as a real, paid request.
  await own.db.execute(
    sql`update signing_requests set is_test = false where id = ${sent.requestId}::uuid`,
  );
  const tokens = Object.fromEntries(sent.invitations.map((i) => [i.email, i.token]));
  return { requestId: sent.requestId, tokens };
}

async function sign(token: string, asUser: string | null) {
  if (asUser) await markSignerAccount(db, token, asUser);
  const { session } = (await startSigning(db, token)) as { session: string };
  const v = await getSignerView(db, token, session);
  await giveConsent(db, token, session, { disclosureVersion: v.disclosure.version, agree: true });
  const wsp = await getSigningWorkspace(db, token, session);
  const sig = await adoptSignature(db, token, session, {
    kind: 'signature',
    method: 'drawn',
    pngBase64: png(),
  });
  return completeSigning(db, storage, token, session, {
    intent: true,
    values: [{ fieldId: wsp.fields.find((f) => f.type === 'signature')!.id, signatureId: sig.id }],
  });
}

const promotional = async (workspaceId: string) =>
  (
    await withBillingSystem(db, (tx) =>
      tx
        .select({ n: sql<number>`coalesce(sum(delta),0)::int` })
        .from(schema.documentCreditLedger)
        .where(sql`workspace_id = ${workspaceId}::uuid and pool = 'promotional'`),
    )
  )[0]!.n;

let savedApprovals: { value: unknown } | undefined;

beforeAll(async () => {
  sender = await makeUser('rw_sender');
  alice = await makeUser('rw_alice');
  bob = await makeUser('rw_bob');
  ws = (await createWorkspace(db, { userId: sender }, { name: 'Sender Co' })).id;
  aliceWs = (await createWorkspace(db, { userId: alice }, { name: 'Alice' })).id;
  savedApprovals = (
    (await own.db.execute(
      sql`select value from app_config where key = 'pricing.approvals'`,
    )) as unknown as { value: unknown }[]
  )[0];
  // Rewards pay only once approved for the credit rate in force (Founder Admin).
  await own.db.execute(sql`
    insert into app_config (key, value, description)
    select 'pricing.approvals', jsonb_build_object('rewardsRateId', id), 'test'
    from credit_rate_versions where currency = 'USD' and status = 'published'
      and coalesce(effective_at, published_at) <= now()
    order by coalesce(effective_at, published_at) desc limit 1
    on conflict (key) do update set value = excluded.value`);
});
afterAll(async () => {
  await own.db.execute(sql`delete from app_config where key = 'pricing.approvals'`);
  // Put back what the migrations seeded, for later suites and the e2e run on this database.
  if (savedApprovals)
    await own.db.execute(sql`
      insert into app_config (key, value, description)
      values ('pricing.approvals', ${JSON.stringify(savedApprovals.value)}::jsonb, 'Pricing approvals')`);
  await own.close();
  await close();
});

describe('sign-in signing rewards', () => {
  it('shows potential credits without promising them', () => {
    const policy = signingRewardPolicySchema.parse({});
    expect(
      potentialSigningRewards(
        policy,
        [
          { role: 'signer', email: 'a@x.test' },
          { role: 'signer', email: 'b@x.test' },
          { role: 'cc', email: 'c@x.test' },
          { role: 'signer', email: 'me@x.test' },
        ],
        'me@x.test',
      ),
    ).toEqual({ eligible: 2, requester: 200, perRecipient: 100 });
  });

  it('issues nothing at a credit rate whose reward economics are not approved', async () => {
    await own.db.execute(sql`delete from app_config where key = 'pricing.approvals'`);
    try {
      const { requestId, tokens } = await send([{ name: 'Alice', email: email(alice) }], true);
      await sign(tokens[email(alice)]!, alice);
      await finalizeRequest(db, storage, { token: tokens[email(alice)]! }, requestId);
      expect(await fulfillSigningRewards(db, requestId)).toMatchObject({
        skipped: 'awaiting_approval',
        issued: 0,
      });
      expect(await promotional(ws)).toBe(0);
    } finally {
      await own.db.execute(sql`
      insert into app_config (key, value, description)
      select 'pricing.approvals', jsonb_build_object('rewardsRateId', id), 'test'
      from credit_rate_versions where currency = 'USD' and status = 'published'
      on conflict (key) do update set value = excluded.value`);
    }
  });

  it('pays once per eligible signed-in signer after completion; never twice', async () => {
    const { requestId, tokens } = await send(
      [
        { name: 'Alice', email: email(alice) },
        { name: 'Bob', email: email(bob) },
        { name: 'Copy', email: 'copy@x.test', role: 'cc' },
      ],
      true,
    );
    // Someone else's account cannot be recorded against Alice's link.
    expect(await markSignerAccount(db, tokens[email(alice)]!, bob)).toBe(false);
    await sign(tokens[email(alice)]!, alice);
    // Not completed yet: nothing is paid.
    expect(await fulfillSigningRewards(db, requestId)).toMatchObject({
      skipped: 'not_completed',
      issued: 0,
    });
    const res = await sign(tokens[email(bob)]!, bob);
    expect(res.readyToFinalize).toBe(true);
    await finalizeRequest(db, storage, { token: tokens[email(bob)]! }, requestId);
    // Requester: 100 per eligible signer (2). Alice: 100 into her workspace. Bob has no workspace yet.
    expect(await promotional(ws)).toBe(200);
    expect(await promotional(aliceWs)).toBe(100);
    // A repeated completion event pays nothing more.
    expect(await fulfillSigningRewards(db, requestId)).toMatchObject({ issued: 0 });
    expect(await promotional(ws)).toBe(200);
    // Bob's reward waits for his workspace, then is paid once.
    const bobWs = (await createWorkspace(db, { userId: bob }, { name: 'Bob' })).id;
    expect((await retryPendingSigningRewards(db, bob)).issued).toBe(1);
    expect((await retryPendingSigningRewards(db, bob)).issued).toBe(0);
    expect(await promotional(bobWs)).toBe(100);
    // Balances are visible to the workspace, by pool.
    expect(await documentCreditBalances(db, { userId: sender }, ws)).toMatchObject({
      promotional: 200,
      purchased: 0,
    });
    expect(await documentCreditBalances(db, { userId: alice }, ws)).toMatchObject({ total: 0 });
  });

  it('sign-in off, unsigned-in signers and self-invitations earn nothing', async () => {
    const off = await send([{ name: 'Alice', email: email(alice) }], false);
    await sign(off.tokens[email(alice)]!, null);
    await finalizeRequest(db, storage, { token: off.tokens[email(alice)]! }, off.requestId);
    expect(await fulfillSigningRewards(db, off.requestId)).toMatchObject({
      skipped: 'sign_in_off',
    });

    const before = await promotional(ws);
    const self = await send([{ name: 'Me', email: email(sender) }], true);
    await sign(self.tokens[email(sender)]!, sender);
    await finalizeRequest(db, storage, { token: self.tokens[email(sender)]! }, self.requestId);
    expect(await promotional(ws)).toBe(before);
    const rows = await own.db
      .select()
      .from(schema.signingRewardEvents)
      .where(sql`request_id = ${self.requestId}::uuid`);
    expect(rows.map((r) => [r.beneficiaryRole, r.status, r.reason]).sort()).toEqual([
      ['recipient', 'rejected', 'self_referral'],
      ['requester', 'rejected', 'self_referral'],
    ]);
  });

  it('reversal adds a compensating entry and keeps the record', async () => {
    const { requestId, tokens } = await send([{ name: 'Alice', email: email(alice) }], true);
    await sign(tokens[email(alice)]!, alice);
    await finalizeRequest(db, storage, { token: tokens[email(alice)]! }, requestId);
    const [ev] = await own.db
      .select()
      .from(schema.signingRewardEvents)
      .where(sql`request_id = ${requestId}::uuid and beneficiary_role = 'recipient'`);
    const before = await promotional(aliceWs);
    await reverseSigningReward(db, ev!.id, 'Confirmed duplicate account');
    expect(await promotional(aliceWs)).toBe(before - 100);
    await expect(reverseSigningReward(db, ev!.id, 'again')).rejects.toMatchObject({
      code: 'conflict',
    });
  });
});

describe('founder admin reward policy', () => {
  it('only platform admins can change the policy, and the change is audited', async () => {
    const staff = await makeUser('rw_staff');
    const nobody = await makeUser('rw_nobody');
    await own.db.insert(schema.platformAdmins).values({ userId: staff, role: 'founder' });
    await expect(saveSigningRewardPolicy(db, nobody, { requesterCredits: 50 })).rejects.toThrow();
    const before = await getSigningRewardPolicy(db);
    await saveSigningRewardPolicy(db, staff, { ...before, requesterCredits: 12 });
    expect((await getSigningRewardPolicy(db)).requesterCredits).toBe(12);
    const audit = (await own.db.execute(
      sql`select count(*)::int as n from audit_events where action = 'rewards.policy_updated' and actor_user_id = ${staff}`,
    )) as unknown as { n: number }[];
    expect(audit[0]!.n).toBe(1);
    expect(Array.isArray(await signingRewardSummary(db, staff))).toBe(true);
    await expect(signingRewardSummary(db, nobody)).rejects.toThrow();
    await saveSigningRewardPolicy(db, staff, before);
  });
});
