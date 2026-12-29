import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  schema,
  withActor,
  withBillingSystem,
  type Database,
  type ActorContext,
  type Tx,
} from '@st/db';
import { AppError } from './errors';
import { getConfigValue } from './config';
import { hashSecret, isPlausibleSecret } from './signing-crypto';
import { approvedForCurrentRate } from './credits/service';

/**
 * Sign-in signing rewards ("Sign In & Earn 10 Credits Each").
 *
 * Only for requests sent with "Require recipients to sign in to sign". When such a request is
 * completed, each eligible recipient who signed while signed in to a verified account earns
 * Document Credits, and the requester earns credits per eligible recipient. Nothing is paid for
 * signing up alone, for unfinished requests, for test requests, or to someone rewarding
 * themselves. Every reward has a unique key, so a repeated completion event pays nothing twice.
 *
 * Credits go to the universal Document Credits ledger (promotional pool), never to the
 * per-request signing credits. Reversals add a compensating entry; nothing is deleted.
 */

export const SIGNING_REWARD_POLICY_KEY = 'rewards.signing_sign_in';

export const signingRewardPolicySchema = z.object({
  enabled: z.boolean().default(true),
  /** Recorded on each reward so later policy changes never rewrite history. */
  version: z.string().default('2026-12-100-per-usd'),
  requesterCredits: z.number().int().min(0).max(100_000).default(100),
  recipientCredits: z.number().int().min(0).max(100_000).default(100),
  eligibleRoles: z.array(z.string()).default(['signer', 'approver']),
  /** At most this many recipients per request earn rewards (and the requester for them). */
  maxRecipientsPerRequest: z.number().int().min(1).max(100).default(2),
  /** A recipient account earns at most this many rewards in 30 days. */
  maxRecipientRewardsPer30Days: z.number().int().min(1).max(1000).default(5),
  /** A requester earns at most this many credits in 30 days. */
  maxRequesterCreditsPer30Days: z.number().int().min(1).max(10_000_000).default(2000),
});
export type SigningRewardPolicy = z.infer<typeof signingRewardPolicySchema>;

export async function getSigningRewardPolicy(db: Database): Promise<SigningRewardPolicy> {
  const raw = await getConfigValue<unknown>(db, SIGNING_REWARD_POLICY_KEY, {});
  const parsed = signingRewardPolicySchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : signingRewardPolicySchema.parse({});
}

/**
 * The policy as it applies right now: switched off while its economics are not approved for the
 * credit rate in force, so senders are never shown rewards that would not be issued.
 */
export async function getEffectiveSigningRewardPolicy(db: Database): Promise<SigningRewardPolicy> {
  const policy = await getSigningRewardPolicy(db);
  if (!policy.enabled) return policy;
  return (await approvedForCurrentRate(db, 'rewards')) ? policy : { ...policy, enabled: false };
}

/** What the sender sees before sending: potential credits, never a promise. */
export function potentialSigningRewards(
  policy: SigningRewardPolicy,
  recipients: { role: string; email: string }[],
  senderEmail: string,
) {
  if (!policy.enabled) return { eligible: 0, requester: 0, perRecipient: 0 };
  const eligible = new Set(
    recipients
      .filter((r) => policy.eligibleRoles.includes(r.role))
      .map((r) => r.email.trim().toLowerCase())
      .filter((e) => e && e !== senderEmail.trim().toLowerCase()),
  ).size;
  const n = Math.min(eligible, policy.maxRecipientsPerRequest);
  return {
    eligible: n,
    requester: n * policy.requesterCredits,
    perRecipient: policy.recipientCredits,
  };
}

type Fact = {
  request_status: string;
  require_sign_in: boolean;
  is_test: boolean;
  sent_by: string;
  workspace_id: string;
  recipient_id: string;
  role: string;
  recipient_status: string;
  signed_in_user_id: string | null;
  recipient_workspace: string | null;
};

export interface RewardOutcome {
  issued: number;
  pending: number;
  rejected: number;
  credits: number;
  skipped?:
    | 'not_completed'
    | 'sign_in_off'
    | 'test_request'
    | 'policy_off'
    | 'not_found'
    | 'awaiting_approval';
}

async function issue(
  tx: Tx,
  ev: {
    key: string;
    requestId: string;
    recipientId: string;
    role: 'requester' | 'recipient';
    userId: string | null;
    workspaceId: string | null;
    credits: number;
    policy: SigningRewardPolicy;
    reject?: string | null;
  },
): Promise<'issued' | 'pending' | 'rejected' | 'done'> {
  const [existing] = await tx
    .select()
    .from(schema.signingRewardEvents)
    .where(eq(schema.signingRewardEvents.idempotencyKey, ev.key));
  if (existing && existing.status !== 'pending') return 'done';
  const base = {
    requestId: ev.requestId,
    recipientId: ev.recipientId,
    beneficiaryRole: ev.role,
    beneficiaryUserId: ev.userId,
    beneficiaryWorkspaceId: ev.workspaceId,
    credits: ev.credits,
    policyVersion: ev.policy.version,
    idempotencyKey: ev.key,
  };
  const save = async (
    status: 'pending' | 'rejected' | 'issued',
    patch: Record<string, unknown>,
  ) => {
    if (existing)
      await tx
        .update(schema.signingRewardEvents)
        .set({ ...base, status, ...patch })
        .where(eq(schema.signingRewardEvents.id, existing.id));
    else
      await tx
        .insert(schema.signingRewardEvents)
        .values({ ...base, status, ...patch })
        .onConflictDoNothing({ target: schema.signingRewardEvents.idempotencyKey });
  };
  if (ev.reject) {
    await save('rejected', { reason: ev.reject });
    return 'rejected';
  }
  if (!ev.workspaceId) {
    // Paid once this account has a workspace (signing up finishes onboarding).
    await save('pending', { reason: 'no_workspace' });
    return 'pending';
  }
  // Serialise rewards per workspace so caps and balances stay exact.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`doc-credits:${ev.workspaceId}`}))`);
  const since = new Date(Date.now() - 30 * 86_400_000);
  if (ev.userId) {
    const [used] = await tx
      .select({
        n: sql<number>`count(*)::int`,
        credits: sql<number>`coalesce(sum(${schema.signingRewardEvents.credits}), 0)::int`,
      })
      .from(schema.signingRewardEvents)
      .where(
        and(
          eq(schema.signingRewardEvents.beneficiaryUserId, ev.userId),
          eq(schema.signingRewardEvents.beneficiaryRole, ev.role),
          eq(schema.signingRewardEvents.status, 'issued'),
          gte(schema.signingRewardEvents.issuedAt, since),
        ),
      );
    const over =
      ev.role === 'recipient'
        ? (used?.n ?? 0) >= ev.policy.maxRecipientRewardsPer30Days
        : (used?.credits ?? 0) + ev.credits > ev.policy.maxRequesterCreditsPer30Days;
    if (over) {
      await save('rejected', { reason: 'account_cap' });
      return 'rejected';
    }
  }
  const [entry] = await tx
    .insert(schema.documentCreditLedger)
    .values({
      workspaceId: ev.workspaceId,
      pool: 'promotional',
      delta: ev.credits,
      entryType: 'signing_reward',
      referenceType: 'signing_request',
      referenceId: ev.requestId,
      idempotencyKey: `ledger:${ev.key}`,
      note:
        ev.role === 'recipient'
          ? 'Sign-in signing reward (recipient)'
          : 'Sign-in signing reward (requester, per eligible recipient)',
    })
    .onConflictDoNothing({ target: schema.documentCreditLedger.idempotencyKey })
    .returning({ id: schema.documentCreditLedger.id });
  if (!entry) return 'done';
  await save('issued', { ledgerEntryId: entry.id, issuedAt: new Date(), reason: null });
  return 'issued';
}

/**
 * Evaluates and pays the rewards for one request. Safe to call any number of times (completion,
 * retries, a later onboarding): each reward has one key and one ledger entry.
 */
export async function fulfillSigningRewards(
  db: Database,
  requestId: string,
): Promise<RewardOutcome> {
  const out: RewardOutcome = { issued: 0, pending: 0, rejected: 0, credits: 0 };
  if (!z.string().uuid().safeParse(requestId).success) return { ...out, skipped: 'not_found' };
  const policy = await getSigningRewardPolicy(db);
  return withBillingSystem(db, async (tx) => {
    const facts = (await tx.execute(
      sql`select * from st_signing_reward_facts(${requestId}::uuid)`,
    )) as unknown as Fact[];
    const head = facts[0];
    if (!head) return { ...out, skipped: 'not_found' };
    if (!head.require_sign_in) return { ...out, skipped: 'sign_in_off' };
    if (head.request_status !== 'completed') return { ...out, skipped: 'not_completed' };
    if (head.is_test) return { ...out, skipped: 'test_request' };
    if (!policy.enabled) return { ...out, skipped: 'policy_off' };
    // Rewards are worth more at a higher credit price; after a rate change none are issued until
    // the founder approves their economics for the rate in force (Founder Admin, Promotional Rewards).
    if (!(await approvedForCurrentRate(tx, 'rewards')))
      return { ...out, skipped: 'awaiting_approval' };
    const seen = new Set<string>();
    let counted = 0;
    for (const f of facts) {
      if (!policy.eligibleRoles.includes(f.role)) continue;
      if (!['signed', 'approved'].includes(f.recipient_status) || !f.signed_in_user_id) continue;
      // One person signing under two recipient rows earns once.
      if (seen.has(f.signed_in_user_id)) continue;
      seen.add(f.signed_in_user_id);
      const self = f.signed_in_user_id === f.sent_by;
      const capped = !self && counted >= policy.maxRecipientsPerRequest;
      if (!self && !capped) counted++;
      const reject = self ? 'self_referral' : capped ? 'request_cap' : null;
      const keyBase = `sir:${requestId}:${f.recipient_id}`;
      for (const role of ['recipient', 'requester'] as const) {
        const r = await issue(tx, {
          key: `${keyBase}:${role}`,
          requestId,
          recipientId: f.recipient_id,
          role,
          userId: role === 'recipient' ? f.signed_in_user_id : f.sent_by,
          workspaceId: role === 'recipient' ? f.recipient_workspace : f.workspace_id,
          credits: role === 'recipient' ? policy.recipientCredits : policy.requesterCredits,
          policy,
          reject,
        });
        if (r === 'issued') {
          out.issued++;
          out.credits += role === 'recipient' ? policy.recipientCredits : policy.requesterCredits;
        } else if (r === 'pending') out.pending++;
        else if (r === 'rejected') out.rejected++;
      }
    }
    return out;
  });
}

/** Pays rewards that were waiting for this person to have a workspace. */
export async function retryPendingSigningRewards(
  db: Database,
  userId: string,
  opts: { rewards?: boolean } = {},
) {
  if (opts.rewards === false) return { issued: 0 };
  const requests = await withBillingSystem(db, (tx) =>
    tx
      .selectDistinct({ id: schema.signingRewardEvents.requestId })
      .from(schema.signingRewardEvents)
      .where(
        and(
          eq(schema.signingRewardEvents.beneficiaryUserId, userId),
          eq(schema.signingRewardEvents.status, 'pending'),
        ),
      ),
  );
  let issued = 0;
  for (const r of requests) issued += (await fulfillSigningRewards(db, r.id)).issued;
  return { issued };
}

/** Staff reversal for confirmed abuse: a compensating entry; the original stays on record. */
export async function reverseSigningReward(db: Database, rewardId: string, reason: string) {
  if (!z.string().uuid().safeParse(rewardId).success)
    throw new AppError('not_found', 'Reward not found');
  const why = z.string().trim().min(3).max(300).parse(reason);
  return withBillingSystem(db, async (tx) => {
    const [ev] = await tx
      .select()
      .from(schema.signingRewardEvents)
      .where(eq(schema.signingRewardEvents.id, rewardId))
      .for('update');
    if (!ev) throw new AppError('not_found', 'Reward not found');
    if (ev.status !== 'issued' || !ev.beneficiaryWorkspaceId)
      throw new AppError('conflict', 'Only an issued reward can be reversed.');
    await tx.insert(schema.documentCreditLedger).values({
      workspaceId: ev.beneficiaryWorkspaceId,
      pool: 'promotional',
      delta: -ev.credits,
      entryType: 'signing_reward_reversal',
      referenceType: 'signing_reward',
      referenceId: ev.id,
      idempotencyKey: `reversal:${ev.id}`,
      note: `Reversed: ${why}`,
    });
    await tx
      .update(schema.signingRewardEvents)
      .set({ status: 'reversed', reason: why })
      .where(eq(schema.signingRewardEvents.id, ev.id));
  });
}

/** Document Credits by pool for one workspace (people who can see its balance). */
export async function documentCreditBalances(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
) {
  if (!z.string().uuid().safeParse(workspaceId).success) return null;
  return withActor(db, actor, async (tx) => {
    const rows = await tx
      .select({
        pool: schema.documentCreditLedger.pool,
        total: sql<number>`coalesce(sum(${schema.documentCreditLedger.delta}), 0)::int`,
      })
      .from(schema.documentCreditLedger)
      .where(eq(schema.documentCreditLedger.workspaceId, workspaceId))
      .groupBy(schema.documentCreditLedger.pool);
    const by = Object.fromEntries(rows.map((r) => [r.pool, Math.max(0, r.total)]));
    return {
      purchased: by.purchased ?? 0,
      subscription: by.subscription ?? 0,
      promotional: by.promotional ?? 0,
      legacy: by.legacy ?? 0,
      total: rows.reduce((n, r) => n + Math.max(0, r.total), 0),
    };
  });
}

/**
 * Records which verified account signed, from the signing page. Only works when that account's
 * verified email is the recipient's address (checked in the database).
 */
export async function markSignerAccount(db: Database, token: string, userId: string) {
  if (!isPlausibleSecret(token)) return false;
  const [r] = (await db.execute(
    sql`select st_mark_signer_account(${hashSecret(token)}, ${userId}) as ok`,
  )) as unknown as { ok: boolean }[];
  return Boolean(r?.ok);
}

/** Founder Admin: save the reward policy (platform admins only; audited in the database). */
export async function saveSigningRewardPolicy(
  db: Database,
  staffUserId: string,
  input: z.input<typeof signingRewardPolicySchema>,
) {
  const parsed = signingRewardPolicySchema.parse(input);
  await withActor(db, { userId: staffUserId }, async (tx) => {
    await tx.execute(sql`select st_save_signing_reward_policy(${JSON.stringify(parsed)}::jsonb)`);
  });
  return parsed;
}

/** Founder Admin: reward outcomes in the last 30 days (counts and credits only). */
export async function signingRewardSummary(db: Database, staffUserId: string) {
  return withActor(db, { userId: staffUserId }, async (tx) => {
    return (await tx.execute(sql`select * from st_signing_reward_summary()`)) as unknown as {
      status: string;
      events: number;
      credits: number;
    }[];
  });
}
