import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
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
import { recordAudit } from './audit';
import { getConfigValue } from './config';
import { reverseReferralForPayment, type ReferralNotice } from './referrals';
import { activeGlobalVersionId, planTermsFor } from './pricing';
import { resolveCheckoutPrice } from './pricing-engine-db';
import {
  grantPurchasedCredits,
  grantSubscriptionAllowance,
  rateForAccount,
  reversePurchasedCredits,
  reinstateDisputedCredits,
  refundableCreditPurchases,
  insertLedger,
  CREDIT_REFUND_WINDOW_DAYS,
} from './credits/service';
import { creditsForAmount, priceForCredits, quantityProblem } from './credits/rates';
import { findTool } from './document-tools/catalog';
import { findPack, loadCreditOffers, requestOptionOf } from './credit-offers';

/**
 * Billing and credits (spec Part 3). One signing request costs one credit. Credits come from
 * purchases (never expire) or a subscription's monthly allowance (lasts one billing period). The
 * ledger is append-only: balances are sums, and every movement has a unique idempotency key.
 *
 * This module never talks to Stripe. The web layer creates Checkout sessions and verifies webhook
 * signatures, then hands plain, already-verified facts to the functions here.
 */

type Meta = { ipAddress?: string | null; userAgent?: string | null };
export type CreditBucket = 'purchased' | 'allowance' | 'referral';
/** Where a send comes from. Referral credits pay only for web sends, never the API. */
export type SendChannel = 'web' | 'api';
/** How a send was paid for. `complimentary` spends nothing (see isComplimentary). */
export type SendCredit = CreditBucket | 'complimentary';

/**
 * app_config key listing workspaces that sign for free with no limit (the founder workspace). The
 * value is a JSON array of workspace ids. Only the database owner can change app_config, so no
 * customer can put their own workspace on the list. Removing an id turns normal billing back on.
 */
export const COMPLIMENTARY_WORKSPACES_KEY = 'billing.complimentary_workspaces';

const uuid = z.string().uuid();
const ACTIVE_SUB = ['active', 'trialing', 'past_due'];

async function permitted(tx: Tx, workspaceId: string, perm: string): Promise<boolean> {
  const [row] = (await tx.execute(
    sql`select st_has_permission(${workspaceId}::uuid, ${perm}) as ok`,
  )) as unknown as { ok: boolean }[];
  return Boolean(row?.ok);
}

async function requireBillingManager(tx: Tx, workspaceId: string) {
  if (!(await permitted(tx, workspaceId, 'billing.manage')))
    throw new AppError('forbidden', 'Only workspace owners and admins can manage billing.');
}

// ---------------------------------------------------------------------------------------------
// Balances and holds

/** Serializes credit movements per workspace so two sends can never spend the same credit. */
async function lockCredits(tx: Tx, workspaceId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'credits:' + workspaceId}, 0))`,
  );
}

export interface Balances {
  allowance: number;
  purchased: number;
  /** Give 1, Get 2 credits: web sends only, no cash value. */
  referral: number;
  /** Everything a web send can use (allowance + referral + purchased). */
  available: number;
  reserved: number;
  /** True for a complimentary workspace: sends never need a credit. */
  unlimited: boolean;
}

/** Whether this workspace signs for free, without credits or payment. */
export async function isComplimentary(tx: Tx, workspaceId: string): Promise<boolean> {
  const ids = await getConfigValue<unknown>(
    tx as unknown as Database,
    COMPLIMENTARY_WORKSPACES_KEY,
    [],
  );
  return Array.isArray(ids) && ids.includes(workspaceId);
}

export async function getBalances(tx: Tx, workspaceId: string): Promise<Balances> {
  const rows = await tx
    .select({
      bucket: schema.creditLedger.bucket,
      total: sql<number>`coalesce(sum(${schema.creditLedger.delta}), 0)::int`,
    })
    .from(schema.creditLedger)
    .where(eq(schema.creditLedger.workspaceId, workspaceId))
    .groupBy(schema.creditLedger.bucket);
  const [held] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.creditHolds)
    .where(
      and(
        eq(schema.creditHolds.workspaceId, workspaceId),
        eq(schema.creditHolds.status, 'reserved'),
      ),
    );
  const allowance = Math.max(0, rows.find((r) => r.bucket === 'allowance')?.total ?? 0);
  const purchased = Math.max(0, rows.find((r) => r.bucket === 'purchased')?.total ?? 0);
  const referral = Math.max(0, rows.find((r) => r.bucket === 'referral')?.total ?? 0);
  return {
    allowance,
    purchased,
    referral,
    available: allowance + purchased + referral,
    reserved: held?.n ?? 0,
    unlimited: await isComplimentary(tx, workspaceId),
  };
}

/** app_config key: the order credit buckets are spent in. Unknown names are ignored. */
export const REDEMPTION_ORDER_KEY = 'billing.redemption_order';
const DEFAULT_ORDER: CreditBucket[] = ['allowance', 'referral', 'purchased'];

async function redemptionOrder(tx: Tx, channel: SendChannel): Promise<CreditBucket[]> {
  const raw = await getConfigValue<unknown>(
    tx as unknown as Database,
    REDEMPTION_ORDER_KEY,
    DEFAULT_ORDER,
  );
  const list = (Array.isArray(raw) ? raw : DEFAULT_ORDER).filter((b): b is CreditBucket =>
    ['allowance', 'referral', 'purchased'].includes(String(b)),
  );
  const order = [...new Set(list.length ? list : DEFAULT_ORDER)];
  return channel === 'api' ? order.filter((b) => b !== 'referral') : order;
}

/**
 * Sets one credit aside for a request. By default the expiring monthly allowance goes first, then
 * referral credits, then purchased credits (app_config billing.redemption_order). API sends never
 * use referral credits. Returns the bucket used, `complimentary` for a workspace that signs for
 * free (nothing is spent or held), or null when the workspace has no credit available.
 */
export async function reserveCredit(
  tx: Tx,
  input: { workspaceId: string; requestId: string; userId: string; channel?: SendChannel },
): Promise<SendCredit | null> {
  await lockCredits(tx, input.workspaceId);
  const [existing] = await tx
    .select()
    .from(schema.creditHolds)
    .where(eq(schema.creditHolds.requestId, input.requestId));
  if (existing && existing.status !== 'restored') return existing.bucket;
  const b = await getBalances(tx, input.workspaceId);
  if (b.unlimited) return 'complimentary';
  const order = await redemptionOrder(tx, input.channel ?? 'web');
  const bucket = order.find((k) => b[k] > 0) ?? null;
  if (!bucket) return null;
  const attempt = existing ? 2 : 1;
  await tx.insert(schema.creditLedger).values({
    workspaceId: input.workspaceId,
    entryType: 'reserve',
    bucket,
    delta: -1,
    requestId: input.requestId,
    idempotencyKey: `reserve:${input.requestId}:${attempt}`,
    createdBy: input.userId,
  });
  if (existing) {
    await tx
      .update(schema.creditHolds)
      .set({ bucket, status: 'reserved', updatedAt: new Date() })
      .where(eq(schema.creditHolds.id, existing.id));
  } else {
    await tx
      .insert(schema.creditHolds)
      .values({ workspaceId: input.workspaceId, requestId: input.requestId, bucket });
  }
  return bucket;
}

/** Marks the request's credit as used. Called in the same transaction that sends the request. */
export async function consumeHold(tx: Tx, requestId: string) {
  await tx
    .update(schema.creditHolds)
    .set({ status: 'consumed', updatedAt: new Date() })
    .where(
      and(eq(schema.creditHolds.requestId, requestId), eq(schema.creditHolds.status, 'reserved')),
    );
}

/**
 * Gives a request's credit back. `whenConsumed` decides whether an already-used credit returns too
 * (the cancellation policy); a reserved credit always returns. Returns true when a credit came back.
 */
export async function restoreHold(
  tx: Tx,
  input: { requestId: string; userId: string; whenConsumed: boolean; note: string },
): Promise<boolean> {
  const [hold] = await tx
    .select()
    .from(schema.creditHolds)
    .where(eq(schema.creditHolds.requestId, input.requestId))
    .for('update');
  if (!hold || hold.status === 'restored') return false;
  if (hold.status === 'consumed' && !input.whenConsumed) return false;
  await lockCredits(tx, hold.workspaceId);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.creditLedger)
    .where(
      and(
        eq(schema.creditLedger.requestId, input.requestId),
        eq(schema.creditLedger.entryType, 'restore'),
      ),
    );
  await tx.insert(schema.creditLedger).values({
    workspaceId: hold.workspaceId,
    entryType: 'restore',
    bucket: hold.bucket,
    delta: 1,
    requestId: input.requestId,
    idempotencyKey: `restore:${input.requestId}:${n + 1}`,
    note: input.note,
    createdBy: input.userId,
  });
  await tx
    .update(schema.creditHolds)
    .set({ status: 'restored', updatedAt: new Date() })
    .where(eq(schema.creditHolds.id, hold.id));
  return true;
}

/** Applies the configured cancellation policy to a request that is being cancelled. */
export async function restoreOnCancel(tx: Tx, requestId: string, userId: string): Promise<boolean> {
  const policy = await getConfigValue<string>(
    tx as unknown as Database,
    'billing.cancel_credit_policy',
    'restore_if_unopened',
  );
  let whenConsumed = false;
  if (policy === 'restore_if_unopened') {
    const [opened] = await tx
      .select({ id: schema.requestRecipients.id })
      .from(schema.requestRecipients)
      .where(
        and(
          eq(schema.requestRecipients.requestId, requestId),
          sql`(${schema.requestRecipients.viewedAt} is not null or ${schema.requestRecipients.status} in ('viewed','signed','declined'))`,
        ),
      )
      .limit(1);
    whenConsumed = !opened;
  }
  return restoreHold(tx, {
    requestId,
    userId,
    whenConsumed,
    note: 'Request cancelled',
  });
}

// ---------------------------------------------------------------------------------------------
// Prices

async function accountRow(tx: Tx, workspaceId: string) {
  const [acct] = await tx
    .select()
    .from(schema.billingAccounts)
    .where(eq(schema.billingAccounts.workspaceId, workspaceId));
  return acct ?? null;
}

function subscribed(acct: Awaited<ReturnType<typeof accountRow>>) {
  return Boolean(acct?.stripeSubscriptionId && ACTIVE_SUB.includes(acct.subscriptionStatus ?? ''));
}

export interface RequestPrice {
  amountCents: number;
  currency: string;
  /** `overage` is a subscriber's additional-request price; `single` is pay-as-you-go. */
  source: 'single' | 'overage';
  planCode: string;
  /** The price version this amount comes from, recorded on the payment (null if unversioned). */
  priceVersionId?: string | null;
}

/** What one more request costs this workspace at checkout, from the database prices. */
export async function priceForOneRequest(tx: Tx, workspaceId: string): Promise<RequestPrice> {
  const acct = await accountRow(tx, workspaceId);
  if (subscribed(acct)) {
    // The subscriber's saved plan terms, so a later price change never alters their overage.
    const terms = await planTermsFor(tx, acct, acct!.planCode);
    if (terms?.overageAmount != null)
      return {
        amountCents: terms.overageAmount,
        currency: terms.currency,
        source: 'overage',
        planCode: terms.planCode,
        priceVersionId: terms.versionId,
      };
  }
  const [single] = await tx
    .select()
    .from(schema.prices)
    .where(and(eq(schema.prices.code, 'single_request'), eq(schema.prices.active, true)));
  if (!single) throw new Error('The single_request price is not configured');
  return {
    amountCents: single.amountCents,
    currency: single.currency,
    source: 'single',
    planCode: 'payg',
    priceVersionId: await activeGlobalVersionId(
      tx,
      'single_request',
      single.currency.toUpperCase(),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Sign it yourself: a request whose only recipient is its sender

/** The flat price for signing your own document. Set `billing.self_sign_price` to change it. */
export const SELF_SIGN_DEFAULT_PRICE = { amountCents: 99, currency: 'USD' };
export const SELF_SIGN_PRICE_CODE = 'self_sign';

/** True when the sender is the one and only recipient, and they sign. */
export function isSelfSignRecipients(
  recipients: { email: string; role: string }[],
  senderEmail: string | null | undefined,
) {
  return (
    recipients.length === 1 &&
    recipients[0]!.role === 'signer' &&
    Boolean(senderEmail) &&
    recipients[0]!.email.trim().toLowerCase() === senderEmail!.trim().toLowerCase()
  );
}

export async function isSelfSignRequest(tx: Tx, requestId: string) {
  const [req] = await tx
    .select({ senderEmail: schema.signingRequests.senderEmail })
    .from(schema.signingRequests)
    .where(eq(schema.signingRequests.id, requestId));
  if (!req) return false;
  const recips = await tx
    .select({ email: schema.requestRecipients.email, role: schema.requestRecipients.role })
    .from(schema.requestRecipients)
    .where(eq(schema.requestRecipients.requestId, requestId));
  return isSelfSignRecipients(recips, req.senderEmail);
}

/** The signed-in person sent this self-signing request (so they may pay for it). */
async function isOwnSelfSign(tx: Tx, requestId: string, userId: string) {
  if (!uuid.safeParse(requestId).success) return false;
  const [req] = await tx
    .select({ sentBy: schema.signingRequests.sentBy })
    .from(schema.signingRequests)
    .where(eq(schema.signingRequests.id, requestId));
  return req?.sentBy === userId && (await isSelfSignRequest(tx, requestId));
}

export async function selfSignPrice(tx: Tx): Promise<RequestPrice> {
  const [row] = await tx
    .select()
    .from(schema.appConfig)
    .where(eq(schema.appConfig.key, 'billing.self_sign_price'));
  const v = (row?.value ?? {}) as { amountCents?: unknown; currency?: unknown };
  const amountCents =
    Number.isInteger(v.amountCents) && (v.amountCents as number) >= 50
      ? (v.amountCents as number)
      : SELF_SIGN_DEFAULT_PRICE.amountCents;
  const currency = typeof v.currency === 'string' ? v.currency : SELF_SIGN_DEFAULT_PRICE.currency;
  return { amountCents, currency, source: 'single', planCode: SELF_SIGN_PRICE_CODE };
}

/** A self-signing request is paid for once its own $0.99 payment has been confirmed by Stripe. */
/** A Document Credits reservation that pays for sending this request (Send for Signature). */
export async function hasDocCreditSendHold(tx: Tx, requestId: string) {
  const [h] = await tx
    .select({ id: schema.documentCreditHolds.id })
    .from(schema.documentCreditHolds)
    .where(
      and(
        eq(schema.documentCreditHolds.service, 'send-for-signature'),
        eq(schema.documentCreditHolds.referenceType, 'signing_request'),
        eq(schema.documentCreditHolds.referenceId, requestId),
        inArray(schema.documentCreditHolds.status, ['reserved', 'consumed']),
      ),
    );
  return Boolean(h);
}

export async function hasPaidSelfSign(tx: Tx, requestId: string) {
  const [p] = await tx
    .select({ id: schema.payments.id })
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.requestId, requestId),
        eq(schema.payments.priceCode, SELF_SIGN_PRICE_CODE),
        eq(schema.payments.status, 'paid'),
      ),
    );
  if (p) return true;
  // Or paid with Document Credits: a reservation (or redemption) for this request.
  const [h] = await tx
    .select({ id: schema.documentCreditHolds.id })
    .from(schema.documentCreditHolds)
    .where(
      and(
        eq(schema.documentCreditHolds.service, 'self-sign'),
        eq(schema.documentCreditHolds.referenceType, 'signing_request'),
        eq(schema.documentCreditHolds.referenceId, requestId),
        inArray(schema.documentCreditHolds.status, ['reserved', 'consumed']),
      ),
    );
  return Boolean(h);
}

// ---------------------------------------------------------------------------------------------
// Overview for the Billing & Credits page

export async function getBillingOverview(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  /** The country the visitor is shopping from; the workspace's billing country wins. */
  shopCountry: string | null = null,
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    const canManage = await permitted(tx, workspaceId, 'billing.manage');
    const canSend = await permitted(tx, workspaceId, 'documents.send');
    if (!canManage && !canSend)
      throw new AppError('forbidden', 'Your role does not include billing access.');
    const acct = await accountRow(tx, workspaceId);
    const balances = await getBalances(tx, workspaceId);
    const [referralTotals] = (await tx.execute(sql`
      select
        coalesce(sum(delta) filter (where entry_type in ('referral_welcome','referral_reward','referral_adjustment') and delta > 0), 0)::int as earned,
        coalesce(-sum(delta) filter (where entry_type in ('reserve','restore')), 0)::int as used,
        coalesce(-sum(delta) filter (where entry_type in ('referral_reversal') or (entry_type = 'referral_adjustment' and delta < 0)), 0)::int as removed
      from credit_ledger where workspace_id = ${workspaceId}::uuid and bucket = 'referral'`)) as unknown as {
      earned: number;
      used: number;
      removed: number;
    }[];
    const plans = await tx
      .select()
      .from(schema.subscriptionPlans)
      .where(eq(schema.subscriptionPlans.active, true))
      .orderBy(asc(schema.subscriptionPlans.sortOrder));
    const prices = await tx
      .select()
      .from(schema.prices)
      .where(eq(schema.prices.active, true))
      .orderBy(asc(schema.prices.sortOrder));
    const isSubscribed = subscribed(acct);
    const plan = plans.find((p) => p.code === (isSubscribed ? acct!.planCode : 'payg')) ?? null;
    const requestPrice = await priceForOneRequest(tx, workspaceId);

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const [usage] = (await tx.execute(sql`
      select
        count(*) filter (where r.sent_at >= ${monthStart.toISOString()}::timestamptz and not r.is_test)::int as sent_this_month,
        count(*) filter (where r.status = 'completed' and not r.is_test)::int as completed,
        count(*) filter (where r.status = 'cancelled' and not r.is_test)::int as cancelled,
        count(*) filter (where r.status in ('awaiting_payment','payment_processing'))::int as awaiting_payment
      from signing_requests r where r.workspace_id = ${workspaceId}::uuid
    `)) as unknown as {
      sent_this_month: number;
      completed: number;
      cancelled: number;
      awaiting_payment: number;
    }[];
    const [ledgerTotals] = (await tx.execute(sql`
      select
        coalesce(sum(delta) filter (where entry_type in ('purchase','promotional','admin_adjustment') and delta > 0), 0)::int as purchased,
        coalesce(-sum(delta) filter (where entry_type = 'reserve'), 0)::int
          - coalesce(sum(delta) filter (where entry_type = 'restore'), 0)::int as consumed,
        coalesce(-sum(delta) filter (where entry_type = 'reserve' and bucket = 'allowance'
          and created_at >= ${(acct?.currentPeriodStart ?? monthStart).toISOString()}::timestamptz), 0)::int
          - coalesce(sum(delta) filter (where entry_type = 'restore' and bucket = 'allowance'
          and created_at >= ${(acct?.currentPeriodStart ?? monthStart).toISOString()}::timestamptz), 0)::int as allowance_used
      from credit_ledger where workspace_id = ${workspaceId}::uuid
    `)) as unknown as { purchased: number; consumed: number; allowance_used: number }[];

    let payments: (typeof schema.payments.$inferSelect)[] = [];
    let invoiceRows: (typeof schema.invoices.$inferSelect)[] = [];
    let ledger: (typeof schema.creditLedger.$inferSelect)[] = [];
    let spend = { total: 0, month: 0 };
    if (canManage) {
      payments = await tx
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.workspaceId, workspaceId),
            sql`${schema.payments.stripeCheckoutSessionId} is not null or ${schema.payments.kind} = 'subscription'`,
          ),
        )
        .orderBy(desc(schema.payments.createdAt))
        .limit(200);
      invoiceRows = await tx
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.workspaceId, workspaceId))
        .orderBy(desc(schema.invoices.issuedAt))
        .limit(200);
      ledger = await tx
        .select()
        .from(schema.creditLedger)
        .where(eq(schema.creditLedger.workspaceId, workspaceId))
        .orderBy(desc(schema.creditLedger.seq))
        .limit(200);
      const paid = payments.filter((p) =>
        ['paid', 'partially_refunded', 'disputed'].includes(p.status),
      );
      spend = {
        total: paid.reduce((s, p) => s + p.amountCents - p.amountRefundedCents, 0),
        month: paid
          .filter((p) => (p.paidAt ?? p.createdAt) >= monthStart)
          .reduce((s, p) => s + p.amountCents - p.amountRefundedCents, 0),
      };
    }

    // Show the same prices checkout will charge: approved local prices where they apply.
    const country =
      acct?.billingCountry ?? (shopCountry && /^[A-Z]{2}$/.test(shopCountry) ? shopCountry : null);
    const safeLocal = (code: string) => localPrice(tx, acct, code, country).catch(() => null);
    const localPrices = await Promise.all(
      prices.map(async (p) => {
        const l = await safeLocal(p.code);
        return l ? { ...p, amountCents: l.amountCents, currency: l.currency } : p;
      }),
    );
    const localPlans = await Promise.all(
      plans.map(async (p) => {
        if (isSubscribed || p.isCustom || !p.monthlyPriceCents) return p;
        const l = await safeLocal(`plan:${p.code}:month`);
        if (!l) return p;
        const [v] = await tx
          .select({ overage: schema.priceVersions.overageAmount })
          .from(schema.priceVersions)
          .where(eq(schema.priceVersions.id, l.priceVersionId));
        return {
          ...p,
          monthlyPriceCents: l.amountCents,
          overagePriceCents: v?.overage ?? p.overagePriceCents,
          currency: l.currency,
        };
      }),
    );
    const localSingle = requestPrice.source === 'single' ? await safeLocal('single_request') : null;
    const localRequest = localSingle ? { ...requestPrice, ...localSingle } : requestPrice;
    return {
      canManage,
      complimentary: balances.unlimited,
      account: acct
        ? {
            planCode: acct.planCode,
            subscriptionStatus: acct.subscriptionStatus,
            currentPeriodEnd: acct.currentPeriodEnd,
            cancelAtPeriodEnd: acct.cancelAtPeriodEnd,
            hasCustomer: Boolean(acct.stripeCustomerId),
          }
        : null,
      isSubscribed,
      plan,
      plans: localPlans,
      prices: localPrices,
      requestPrice: localRequest,
      billingCountry: country,
      balances,
      referral: {
        earned: referralTotals?.earned ?? 0,
        used: Math.max(0, referralTotals?.used ?? 0),
        removed: referralTotals?.removed ?? 0,
      },
      usage: {
        sentThisMonth: usage?.sent_this_month ?? 0,
        completed: usage?.completed ?? 0,
        cancelled: usage?.cancelled ?? 0,
        awaitingPayment: usage?.awaiting_payment ?? 0,
        creditsPurchased: ledgerTotals?.purchased ?? 0,
        creditsConsumed: ledgerTotals?.consumed ?? 0,
        allowanceUsed: ledgerTotals?.allowance_used ?? 0,
      },
      spend,
      payments,
      invoices: invoiceRows,
      ledger,
    };
  });
}

/** Payments marked paid whose credits never reached the ledger, or the reverse. Should be empty. */
export async function reconcileCredits(db: Database, actor: ActorContext, workspaceId: string) {
  return withActor(db, actor, async (tx) => {
    await requireBillingManager(tx, workspaceId);
    const rows = (await tx.execute(sql`
      select p.id, p.description, p.status, p.credits,
        coalesce((select sum(l.delta) from credit_ledger l
                  where l.payment_id = p.id and l.entry_type = 'purchase'), 0)::int as granted
      from payments p
      where p.workspace_id = ${workspaceId}::uuid and p.kind in ('credits','request')
    `)) as unknown as {
      id: string;
      description: string;
      status: string;
      credits: number;
      granted: number;
    }[];
    const paidStates = ['paid', 'refunded', 'partially_refunded', 'disputed'];
    return rows.filter((r) =>
      paidStates.includes(r.status) ? r.granted !== r.credits : r.granted !== 0,
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Starting a checkout (signed-in billing manager)

/**
 * The country the customer is shopping from, as shown on the page (their saved choice or the
 * hosting edge's country). It only chooses between approved price lists; amounts always come
 * from the database. A workspace's saved billing country wins over it.
 */
const shopCountry = z
  .string()
  .regex(/^[A-Z]{2}$/)
  .optional();
export const checkoutInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('credits'),
    priceCode: z.string().min(1).max(64),
    countryCode: shopCountry,
  }),
  z.object({
    kind: z.literal('request'),
    requestId: uuid,
    countryCode: shopCountry,
    /** single: this request only. pack: a credit pack that also pays for this request.
     *  single_plus_pack: this request plus a pack for later. Prices always come from the server. */
    option: z.enum(['single', 'pack', 'single_plus_pack']).default('single'),
    packCode: z.string().min(1).max(64).optional(),
  }),
  z.object({
    kind: z.literal('subscription'),
    planCode: z.string().min(1).max(64),
    countryCode: shopCountry,
  }),
  z.object({
    kind: z.literal('document_credits'),
    /** A preset: the number of credits. */
    credits: z.number().int().positive().max(10_000_000).optional(),
    /**
     * A custom amount in the account's currency (minor units). The server turns it into whole
     * credits at the published rate and charges exactly their price; the browser never sets both.
     */
    amountMinor: z.number().int().positive().max(1_000_000_000).optional(),
    countryCode: shopCountry,
    /** Where to send the buyer back (a document or tool they were working on). */
    returnPath: z
      .string()
      .max(300)
      .regex(/^\/app\/[^\s]*$/)
      .refine((v) => !v.startsWith('//'))
      .nullish(),
  }),
  z.object({
    kind: z.literal('tool_operation'),
    /** Pay Once: one run of one Document Tools session, priced in Founder Admin. */
    toolSessionId: uuid,
    countryCode: shopCountry,
    returnPath: z
      .string()
      .max(300)
      .regex(/^\/app\/[^\s]*$/)
      .refine((v) => !v.startsWith('//'))
      .nullish(),
  }),
]);

interface LocalPrice {
  amountCents: number;
  currency: string;
  priceVersionId: string;
}

/**
 * The approved local price for a product, or null to charge the U.S. dollar price. Local
 * prices apply only once local-currency checkout is switched on (pricing.local_checkout) and
 * the market is open for checkout. A disabled market cannot buy at all. A workspace with a
 * subscription keeps paying in its subscription's currency, because Stripe ties a customer's
 * invoices to one currency.
 */
export async function localPrice(
  tx: Tx,
  acct: { planPriceVersionId: string | null } | null | undefined,
  productCode: string,
  countryCode: string | null,
): Promise<LocalPrice | null> {
  if (!countryCode || countryCode === 'US') return null;
  const r = await resolveCheckoutPrice(tx, { productCode, countryCode });
  if (r.mode === 'unavailable')
    throw new AppError('conflict', r.reason ?? 'Purchases are not available in your country.');
  if ((r.mode !== 'country' && r.mode !== 'regional') || !r.purchasable || !r.priceVersionId)
    return null;
  const cfg = await getConfigValue<{ enabled?: boolean }>(
    tx as unknown as Database,
    'pricing.local_checkout',
    { enabled: false },
  );
  if (!cfg.enabled) return null;
  if (acct?.planPriceVersionId) {
    const [sub] = await tx
      .select({ currency: schema.priceVersions.currency })
      .from(schema.priceVersions)
      .where(eq(schema.priceVersions.id, acct.planPriceVersionId));
    if (sub && sub.currency !== r.currency) return null;
  }
  return { amountCents: r.unitAmount, currency: r.currency, priceVersionId: r.priceVersionId };
}
export type CheckoutInput = z.input<typeof checkoutInput>;

type LineItem = { name: string; description: string; amountCents: number; currency: string };

export interface CheckoutPlan {
  paymentId: string;
  workspaceId: string;
  workspaceName: string;
  customerId: string | null;
  customerEmail: string;
  mode: 'payment' | 'subscription';
  lineItem: LineItem;
  /** Everything on the receipt, in order. Their amounts add up to the payment's amount. */
  lineItems: LineItem[];
  /** Codes only, never document content: safe to give to Stripe as metadata. */
  option: string | null;
  packCode: string | null;
  planCode: string | null;
  requestId: string | null;
  documentId: string | null;
  /** Paid by the person signing it themselves, who may not manage the workspace's billing. */
  canLinkCustomer: boolean;
}

/**
 * Records a pending payment with the amount fixed from the database, before the customer reaches
 * Stripe. The webhook later grants credits only if Stripe's totals match this row.
 */
export async function beginCheckout(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: CheckoutInput,
): Promise<CheckoutPlan> {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const input = checkoutInput.parse(raw);
  return withActor(db, actor, async (tx) => {
    // Billing managers pay for anything. Anyone may pay $0.99 for a document they sign themselves.
    const ownSelfSign =
      input.kind === 'request' && (await isOwnSelfSign(tx, input.requestId, actor.userId));
    // Pay Once: the person paying for their own tool run (their session; RLS shows only theirs).
    const ownToolRun = input.kind === 'tool_operation';
    if (!ownSelfSign && !ownToolRun) await requireBillingManager(tx, workspaceId);
    if (await isComplimentary(tx, workspaceId))
      throw new AppError('conflict', 'This workspace signs for free, so there is nothing to pay.');
    const acct = await accountRow(tx, workspaceId);
    const country = acct?.billingCountry ?? input.countryCode ?? null;
    const [ws] = await tx
      .select({ name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId));
    const [me] = await tx
      .select({ email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.id, actor.userId));

    let values: typeof schema.payments.$inferInsert;
    let plan: CheckoutPlan['lineItem'];
    let mode: CheckoutPlan['mode'] = 'payment';
    let documentId: string | null = null;
    let extra: LineItem | null = null;
    let option: string | null = null;
    let packCode: string | null = null;

    if (input.kind === 'tool_operation') {
      const [ts] = await tx
        .select()
        .from(schema.documentToolSessions)
        .where(
          and(
            eq(schema.documentToolSessions.id, input.toolSessionId),
            eq(schema.documentToolSessions.createdBy, actor.userId),
            eq(schema.documentToolSessions.workspaceId, workspaceId),
          ),
        );
      if (!ts) throw new AppError('not_found', 'Session not found');
      const slug = String((ts.draft as { slug?: string }).slug ?? ts.tool);
      const admin = await getConfigValue<{ oneTimeCents?: Record<string, number> }>(
        tx as unknown as Database,
        'document_tools.admin',
        {},
      );
      const cents = admin.oneTimeCents?.[slug];
      if (!cents || !Number.isInteger(cents) || cents < 50)
        throw new AppError('invalid', 'Pay Once is not offered for this tool.');
      const [unused] = await tx
        .select({ id: schema.payments.id })
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.toolSessionId, ts.id),
            eq(schema.payments.status, 'paid'),
            sql`not exists (select 1 from document_tool_operations o where o.payment_id = ${schema.payments.id} and o.status = 'succeeded')`,
          ),
        );
      if (unused) throw new AppError('conflict', 'This run is already paid for. Run the tool.');
      const label = findTool(slug)?.name ?? 'Document tool';
      plan = {
        name: `Signature Tender: ${label} (one use)`,
        description: `One use of ${label} for “${ts.title}”.`,
        amountCents: cents,
        currency: 'USD',
      };
      values = {
        workspaceId,
        kind: 'tool_operation',
        description: `${label} (one use)`,
        credits: 0,
        amountCents: cents,
        currency: 'USD',
        toolSessionId: ts.id,
        toolSlug: slug,
        returnPath: input.returnPath ?? `/app/tools/${slug}?session=${ts.id}`,
        billingCountry: country,
        createdBy: actor.userId,
      };
    } else if (input.kind === 'document_credits') {
      // The amount is computed here from the published rate; the browser only sends a preset
      // quantity or a custom money amount, never a price.
      const { rate } = await rateForAccount(tx, country);
      if ((input.credits === undefined) === (input.amountMinor === undefined))
        throw new AppError('invalid', 'Choose an amount.');
      const credits = input.credits ?? creditsForAmount(rate, input.amountMinor!);
      if (input.credits !== undefined && !rate.packages.includes(credits) && !rate.allowCustom)
        throw new AppError('invalid', 'Choose one of the listed amounts.');
      const problem = quantityProblem(rate, credits);
      if (problem) throw new AppError('invalid', problem);
      const amount = priceForCredits(rate, credits);
      const n = credits.toLocaleString('en-US');
      plan = {
        name: `Signature Tender: ${n} Document Credits`,
        description: `${n} Document Credits for eligible document signing and document tools. Credits are not cash and cannot be withdrawn.`,
        amountCents: amount,
        currency: rate.currency,
      };
      values = {
        workspaceId,
        kind: 'document_credits',
        description: `${n} Document Credits`,
        credits: 0,
        documentCredits: credits,
        amountCents: amount,
        currency: rate.currency,
        creditRateVersionId: rate.id,
        returnPath: input.returnPath ?? null,
        billingCountry: country,
        createdBy: actor.userId,
      };
    } else if (input.kind === 'credits') {
      const [price] = await tx
        .select()
        .from(schema.prices)
        .where(and(eq(schema.prices.code, input.priceCode), eq(schema.prices.active, true)));
      if (!price) throw new AppError('invalid', 'That credit pack is not available.');
      const local = await localPrice(tx, acct, price.code, country);
      plan = {
        name: `Signature Tender: ${price.name}`,
        description: `${price.credits} signing request credit${price.credits === 1 ? '' : 's'}. Purchased credits do not expire.`,
        amountCents: local?.amountCents ?? price.amountCents,
        currency: local?.currency ?? price.currency,
      };
      values = {
        workspaceId,
        kind: 'credits',
        description: price.name,
        priceCode: price.code,
        credits: price.credits,
        amountCents: local?.amountCents ?? price.amountCents,
        currency: local?.currency ?? price.currency,
        priceVersionId:
          local?.priceVersionId ??
          (await activeGlobalVersionId(tx, price.code, price.currency.toUpperCase())),
        billingCountry: country,
        createdBy: actor.userId,
      };
    } else if (input.kind === 'request') {
      const [req] = await tx
        .select()
        .from(schema.signingRequests)
        .where(eq(schema.signingRequests.id, input.requestId))
        .for('update');
      if (!req || req.workspaceId !== workspaceId)
        throw new AppError('not_found', 'Request not found');
      if (!['awaiting_payment', 'payment_processing'].includes(req.status))
        throw new AppError('conflict', 'This request does not need payment.');
      const [canSend] = (await tx.execute(
        sql`select st_can_send_request(${req.id}::uuid) as ok`,
      )) as unknown as { ok: boolean }[];
      if (!canSend?.ok)
        throw new AppError('forbidden', 'Your role does not allow sending this document.');
      // Signing your own document is a flat fee that never buys or uses a credit.
      const self = await isSelfSignRequest(tx, req.id);
      const base = self ? await selfSignPrice(tx) : await priceForOneRequest(tx, workspaceId);
      const local =
        !self && base.source === 'single'
          ? await localPrice(tx, acct, 'single_request', country)
          : null;
      const price = local ? { ...base, ...local } : base;
      documentId = req.documentId;
      // Stripe sees product names and codes only; the document title stays in our own records.
      plan = self
        ? {
            name: 'Signature Tender: sign it yourself',
            description: 'Sign your own document, with a Certificate of Completion.',
            amountCents: price.amountCents,
            currency: price.currency,
          }
        : {
            name: `Signature Tender: signing request`,
            description: 'Send one document for signature. Includes up to five signers.',
            amountCents: price.amountCents,
            currency: price.currency,
          };
      const title = req.title.slice(0, 120);
      values = {
        workspaceId,
        kind: 'request',
        description: self ? `Sign it yourself: ${title}` : `Signing request: ${title}`,
        priceCode: self
          ? SELF_SIGN_PRICE_CODE
          : price.source === 'single'
            ? 'single_request'
            : `overage:${price.planCode}`,
        credits: self ? 0 : 1,
        amountCents: price.amountCents,
        currency: price.currency,
        requestId: req.id,
        dispatchAs: req.sentBy,
        priceVersionId: self ? null : (price.priceVersionId ?? null),
        billingCountry: country,
        createdBy: actor.userId,
      };
      // Credit upsell: a pack bought in the same checkout. Never offered for "sign it yourself".
      if (input.option !== 'single') {
        if (self)
          throw new AppError('invalid', 'Credit packs cannot be added when you sign it yourself.');
        // Priced for the same country as the request, so both share one currency.
        const pack = findPack(await loadCreditOffers(tx, workspaceId, country), input.packCode);
        if (pack && pack.currency.toUpperCase() !== price.currency.toUpperCase())
          throw new AppError('invalid', 'That credit pack is not available.');
        if (!pack) throw new AppError('invalid', 'That credit pack is not available.');
        const packItem: LineItem = {
          name: `Signature Tender: ${pack.credits} signing credits`,
          description:
            input.option === 'pack'
              ? `${pack.credits} prepaid signing credits. One pays for the request you are sending now. Purchased credits do not expire.`
              : `${pack.credits} prepaid signing credits for future documents. Purchased credits do not expire.`,
          amountCents: pack.amountCents,
          currency: pack.currency,
        };
        if (input.option === 'pack') {
          plan = packItem;
          values = {
            ...values,
            description: `${pack.name}, 1 used for: ${title}`,
            priceCode: pack.code,
            credits: pack.credits,
            amountCents: pack.amountCents,
            priceVersionId:
              pack.priceVersionId ??
              (await activeGlobalVersionId(tx, pack.code, pack.currency.toUpperCase())),
          };
        } else {
          extra = packItem;
          values = {
            ...values,
            description: `Signing request + ${pack.credits} credits: ${title}`,
            credits: 1 + pack.credits,
            amountCents: price.amountCents + pack.amountCents,
          };
        }
        option = input.option;
        packCode = pack.code;
        await recordAudit(tx, {
          workspaceId,
          actorUserId: actor.userId,
          action: 'billing.credit_upsell_selected',
          targetType: 'signing_request',
          targetId: req.id,
          metadata: {
            option: input.option,
            packCode: pack.code,
            packCredits: pack.credits,
            packAmountCents: pack.amountCents,
            requestAmountCents: input.option === 'pack' ? 0 : price.amountCents,
            currency: pack.currency,
          },
        });
      } else if (!self) {
        option = 'single';
      }
    } else {
      const [p] = await tx
        .select()
        .from(schema.subscriptionPlans)
        .where(
          and(
            eq(schema.subscriptionPlans.code, input.planCode),
            eq(schema.subscriptionPlans.active, true),
          ),
        );
      if (!p || p.isCustom || !p.monthlyPriceCents)
        throw new AppError('invalid', 'That plan cannot be bought online.');
      if (subscribed(acct))
        throw new AppError(
          'conflict',
          'This workspace already has a subscription. Change plans instead.',
        );
      mode = 'subscription';
      const local = await localPrice(tx, acct, `plan:${p.code}:month`, country);
      plan = {
        name: `Signature Tender ${p.name}`,
        description: `${p.includedRequests} signing requests each month. Additional requests are charged per request.`,
        amountCents: local?.amountCents ?? p.monthlyPriceCents,
        currency: local?.currency ?? p.currency,
      };
      values = {
        workspaceId,
        kind: 'subscription',
        description: `${p.name} plan, first month`,
        planCode: p.code,
        credits: 0,
        amountCents: local?.amountCents ?? p.monthlyPriceCents,
        currency: local?.currency ?? p.currency,
        priceVersionId:
          local?.priceVersionId ??
          (await activeGlobalVersionId(tx, `plan:${p.code}:month`, p.currency.toUpperCase())),
        billingCountry: country,
        createdBy: actor.userId,
      };
    }
    const [row] = await tx.insert(schema.payments).values(values).returning();
    return {
      paymentId: row!.id,
      workspaceId,
      workspaceName: ws?.name ?? '',
      customerId: acct?.stripeCustomerId ?? null,
      customerEmail: me?.email ?? '',
      mode,
      lineItem: plan,
      lineItems: extra ? [plan, extra] : [plan],
      option,
      packCode: packCode ?? (input.kind === 'credits' ? input.priceCode : null),
      planCode: values.planCode ?? null,
      requestId: values.requestId ?? null,
      documentId,
      canLinkCustomer:
        (!ownSelfSign && !ownToolRun) || (await permitted(tx, workspaceId, 'billing.manage')),
    };
  });
}

/** Stores the workspace's Stripe customer the first time a checkout needs one. */
export async function linkStripeCustomer(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  customerId: string,
) {
  if (!/^cus_[A-Za-z0-9]+$/.test(customerId)) throw new Error('Invalid Stripe customer id');
  await withActor(db, actor, (tx) => requireBillingManager(tx, workspaceId));
  await withBillingSystem(db, async (tx) => {
    await tx
      .insert(schema.billingAccounts)
      .values({ workspaceId, stripeCustomerId: customerId })
      .onConflictDoUpdate({
        target: schema.billingAccounts.workspaceId,
        set: { stripeCustomerId: customerId, updatedAt: new Date() },
        setWhere: sql`${schema.billingAccounts.stripeCustomerId} is null`,
      });
  });
}

/** Links the pending payment to its Stripe Checkout session; a paid request waits for the webhook. */
export async function attachCheckoutSession(
  db: Database,
  actor: ActorContext,
  paymentId: string,
  sessionId: string,
  meta: Meta = {},
) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error('Invalid Checkout session id');
  await withActor(db, actor, async (tx) => {
    const [p] = await tx
      .update(schema.payments)
      .set({ stripeCheckoutSessionId: sessionId, updatedAt: new Date() })
      .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.status, 'pending')))
      .returning();
    if (!p) throw new AppError('not_found', 'Payment not found');
    if (p.kind === 'request' && p.requestId) {
      await tx
        .update(schema.signingRequests)
        .set({ status: 'payment_processing', updatedAt: new Date() })
        .where(
          and(
            eq(schema.signingRequests.id, p.requestId),
            eq(schema.signingRequests.status, 'awaiting_payment'),
          ),
        );
    }
    await recordAudit(tx, {
      workspaceId: p.workspaceId,
      actorUserId: actor.userId,
      action: 'billing.checkout_started',
      targetType: 'payment',
      targetId: p.id,
      metadata: {
        kind: p.kind,
        option: requestOptionOf(p),
        priceCode: p.priceCode,
        credits: p.credits,
        amountCents: p.amountCents,
        currency: p.currency,
      },
      ...meta,
    });
  });
}

/** Marks a pending payment failed when Stripe refused to create the session. */
export async function abandonCheckout(
  db: Database,
  actor: ActorContext,
  paymentId: string,
  reason: string,
) {
  await withActor(db, actor, async (tx) => {
    await tx
      .update(schema.payments)
      .set({ status: 'failed', failureReason: reason.slice(0, 300), updatedAt: new Date() })
      .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.status, 'pending')));
  });
}

/** The workspace's Stripe ids, for opening the customer portal or changing a plan. */
export async function getStripeLinks(db: Database, actor: ActorContext, workspaceId: string) {
  return withActor(db, actor, async (tx) => {
    await requireBillingManager(tx, workspaceId);
    const acct = await accountRow(tx, workspaceId);
    return {
      customerId: acct?.stripeCustomerId ?? null,
      subscriptionId: subscribed(acct) ? acct!.stripeSubscriptionId : null,
      planCode: subscribed(acct) ? acct!.planCode : 'payg',
    };
  });
}

/** Checks a plan change and returns what Stripe needs. Downgrades apply from the next bill. */
export async function planChange(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  planCode: string,
) {
  return withActor(db, actor, async (tx) => {
    await requireBillingManager(tx, workspaceId);
    const acct = await accountRow(tx, workspaceId);
    if (!subscribed(acct)) throw new AppError('conflict', 'Subscribe to a plan first.');
    if (acct!.planCode === planCode)
      throw new AppError('conflict', 'You are already on this plan.');
    const plans = await tx.select().from(schema.subscriptionPlans);
    const from = plans.find((p) => p.code === acct!.planCode);
    const to = plans.find((p) => p.code === planCode && p.active);
    if (!to || to.isCustom || !to.monthlyPriceCents)
      throw new AppError('invalid', 'That plan cannot be chosen online.');
    const upgrade = (to.monthlyPriceCents ?? 0) > (from?.monthlyPriceCents ?? 0);
    // A subscription stays in the currency it was bought in (Stripe requires it), so a
    // local-currency subscription moves to the target plan's approved price in that currency.
    let amountCents = to.monthlyPriceCents;
    let currency = to.currency;
    const [current] = acct!.planPriceVersionId
      ? await tx
          .select({ currency: schema.priceVersions.currency })
          .from(schema.priceVersions)
          .where(eq(schema.priceVersions.id, acct!.planPriceVersionId))
      : [];
    if (current && current.currency !== to.currency.toUpperCase()) {
      const r = acct!.billingCountry
        ? await resolveCheckoutPrice(tx, {
            productCode: `plan:${to.code}:month`,
            countryCode: acct!.billingCountry,
          })
        : null;
      if (!r || r.currency !== current.currency || !['country', 'regional'].includes(r.mode))
        throw new AppError(
          'conflict',
          `The ${to.name} plan has no approved ${current.currency} price yet. Contact support to change plans.`,
        );
      amountCents = r.unitAmount;
      currency = r.currency;
    }
    return {
      subscriptionId: acct!.stripeSubscriptionId!,
      upgrade,
      plan: {
        code: to.code,
        name: to.name,
        amountCents,
        currency,
        includedRequests: to.includedRequests ?? 0,
      },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Webhook side (runs as the billing system after Stripe's signature has been verified)

/** Returns false when this Stripe event was already processed, so a retry does nothing twice. */
export async function claimStripeEvent(
  db: Database,
  e: { id: string; type: string; livemode: boolean },
): Promise<boolean> {
  return withBillingSystem(db, async (tx) => {
    const [row] = await tx
      .insert(schema.stripeEvents)
      .values({ id: e.id, type: e.type, livemode: e.livemode, attempts: 1 })
      .onConflictDoUpdate({
        target: schema.stripeEvents.id,
        set: { attempts: sql`${schema.stripeEvents.attempts} + 1` },
      })
      .returning();
    return !row!.processedAt;
  });
}

export async function finishStripeEvent(db: Database, id: string, error: string | null) {
  await withBillingSystem(db, async (tx) => {
    await tx
      .update(schema.stripeEvents)
      .set(error ? { error: error.slice(0, 1000) } : { processedAt: new Date(), error: null })
      .where(eq(schema.stripeEvents.id, id));
  });
}

async function grant(
  tx: Tx,
  e: {
    workspaceId: string;
    entryType: 'purchase' | 'subscription_allowance' | 'expire' | 'reversal';
    bucket: CreditBucket;
    delta: number;
    key: string;
    paymentId?: string | null;
    periodEnd?: Date | null;
    note?: string;
  },
) {
  if (e.delta === 0) return;
  await tx
    .insert(schema.creditLedger)
    .values({
      workspaceId: e.workspaceId,
      entryType: e.entryType,
      bucket: e.bucket,
      delta: e.delta,
      paymentId: e.paymentId ?? null,
      idempotencyKey: e.key,
      periodEnd: e.periodEnd ?? null,
      note: e.note ?? null,
    })
    .onConflictDoNothing({ target: schema.creditLedger.idempotencyKey });
}

export interface CheckoutFacts {
  sessionId: string;
  mode: string;
  paymentStatus: string;
  amountSubtotal: number | null;
  currency: string | null;
  paymentIntentId: string | null;
  invoiceId: string | null;
  customerId: string | null;
  subscriptionId: string | null;
}

export type CheckoutOutcome =
  | { action: 'none'; reason: string }
  | { action: 'granted'; workspaceId: string; credits: number }
  | {
      action: 'dispatch';
      workspaceId: string;
      requestId: string;
      dispatchAs: string;
      paymentId: string;
    };

/**
 * Checkout finished. Credits are granted only when Stripe says it is paid and its subtotal and
 * currency equal the amount we fixed before checkout. Safe to call any number of times.
 */
export async function applyCheckoutCompleted(
  db: Database,
  f: CheckoutFacts,
): Promise<CheckoutOutcome> {
  return withBillingSystem(db, async (tx) => {
    const [p] = await tx
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.stripeCheckoutSessionId, f.sessionId))
      .for('update');
    if (!p) return { action: 'none', reason: 'unknown_session' };

    if (f.customerId && p.priceCode !== SELF_SIGN_PRICE_CODE) {
      await tx
        .insert(schema.billingAccounts)
        .values({ workspaceId: p.workspaceId, stripeCustomerId: f.customerId })
        .onConflictDoUpdate({
          target: schema.billingAccounts.workspaceId,
          set: { stripeCustomerId: f.customerId, updatedAt: new Date() },
          setWhere: sql`${schema.billingAccounts.stripeCustomerId} is null`,
        });
    }

    if (p.kind === 'subscription') {
      // The allowance arrives with the subscription's paid invoice; here we only link it.
      if (f.subscriptionId) {
        await tx
          .update(schema.billingAccounts)
          .set({ stripeSubscriptionId: f.subscriptionId, updatedAt: new Date() })
          .where(eq(schema.billingAccounts.workspaceId, p.workspaceId));
      }
      await tx
        .update(schema.payments)
        .set({
          status: f.paymentStatus === 'paid' ? 'paid' : 'processing',
          paidAt: f.paymentStatus === 'paid' ? new Date() : null,
          stripeInvoiceId: f.invoiceId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.payments.id, p.id),
            inArray(schema.payments.status, ['pending', 'processing']),
          ),
        );
      return { action: 'none', reason: 'subscription_linked' };
    }

    if (f.paymentStatus !== 'paid') {
      // Bank debits and similar settle later; checkout.session.async_payment_succeeded follows.
      await tx
        .update(schema.payments)
        .set({
          status: 'processing',
          stripePaymentIntentId: f.paymentIntentId,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.payments.id, p.id), eq(schema.payments.status, 'pending')));
      return { action: 'none', reason: 'awaiting_settlement' };
    }

    const amountOk =
      f.amountSubtotal === p.amountCents &&
      (f.currency ?? '').toLowerCase() === p.currency.toLowerCase();
    if (!amountOk) {
      await tx
        .update(schema.payments)
        .set({
          status: 'failed',
          failureReason: `Amount mismatch: Stripe ${f.amountSubtotal} ${f.currency}, expected ${p.amountCents} ${p.currency}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.payments.id, p.id));
      throw new Error(`Checkout ${f.sessionId} amount does not match payment ${p.id}`);
    }

    if (['pending', 'processing', 'expired', 'failed'].includes(p.status)) {
      await tx
        .update(schema.payments)
        .set({
          status: 'paid',
          paidAt: new Date(),
          stripePaymentIntentId: f.paymentIntentId,
          stripeInvoiceId: f.invoiceId,
          failureReason: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.payments.id, p.id));
    }
    await grant(tx, {
      workspaceId: p.workspaceId,
      entryType: 'purchase',
      bucket: 'purchased',
      delta: p.credits,
      key: `purchase:${p.id}`,
      paymentId: p.id,
      note: p.description,
    });
    if (p.kind === 'document_credits') {
      await grantPurchasedCredits(tx, p);
      return { action: 'granted', workspaceId: p.workspaceId, credits: p.documentCredits };
    }
    if (p.kind === 'request' && p.requestId && p.dispatchAs)
      return {
        action: 'dispatch',
        workspaceId: p.workspaceId,
        requestId: p.requestId,
        dispatchAs: p.dispatchAs,
        paymentId: p.id,
      };
    return { action: 'granted', workspaceId: p.workspaceId, credits: p.credits };
  });
}

/** Checkout expired or an async payment failed: nothing is granted and the request can be paid again. */
export async function applyCheckoutClosed(
  db: Database,
  sessionId: string,
  status: 'expired' | 'failed',
): Promise<{ requestId: string; dispatchAs: string } | null> {
  const p = await withBillingSystem(db, async (tx) => {
    const [row] = await tx
      .update(schema.payments)
      .set({ status, updatedAt: new Date() })
      .where(
        and(
          eq(schema.payments.stripeCheckoutSessionId, sessionId),
          inArray(schema.payments.status, ['pending', 'processing']),
        ),
      )
      .returning();
    return row ?? null;
  });
  if (!p?.requestId || !p.dispatchAs) return null;
  // Put the request back to awaiting payment, acting as its sender (the system cannot edit requests).
  await withActor(db, { userId: p.dispatchAs }, async (tx) => {
    await tx
      .update(schema.signingRequests)
      .set({ status: 'awaiting_payment', updatedAt: new Date() })
      .where(
        and(
          eq(schema.signingRequests.id, p.requestId!),
          eq(schema.signingRequests.status, 'payment_processing'),
        ),
      );
  });
  return { requestId: p.requestId, dispatchAs: p.dispatchAs };
}

export interface SubscriptionFacts {
  subscriptionId: string;
  customerId: string;
  status: string;
  planCode: string | null;
  workspaceId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  deleted: boolean;
  /** The subscription's currency and monthly amount, to find the price version it runs on. */
  currency?: string | null;
  unitAmount?: number | null;
}

async function expireAllowance(tx: Tx, workspaceId: string, key: string) {
  await lockCredits(tx, workspaceId);
  const b = await getBalances(tx, workspaceId);
  await grant(tx, {
    workspaceId,
    entryType: 'expire',
    bucket: 'allowance',
    delta: -b.allowance,
    key,
    note: 'Unused monthly allowance expired',
  });
}

/** Mirrors a subscription created, changed, cancelled or ended in Stripe. */
/**
 * The plan price version a Stripe subscription was sold at, matched on plan, currency and
 * monthly amount (a local-currency plan has its own version). Prefers the live version.
 */
async function versionForSubscription(
  tx: Tx,
  planCode: string,
  f: SubscriptionFacts,
): Promise<string | null> {
  if (!f.currency || f.unitAmount == null) return null;
  const [v] = await tx
    .select({ id: schema.priceVersions.id })
    .from(schema.priceVersions)
    .where(
      and(
        eq(schema.priceVersions.productCode, `plan:${planCode}:month`),
        eq(schema.priceVersions.currency, f.currency.toUpperCase()),
        eq(schema.priceVersions.unitAmount, f.unitAmount),
        inArray(schema.priceVersions.status, ['active', 'superseded']),
      ),
    )
    .orderBy(
      sql`${schema.priceVersions.status} = 'active' desc`,
      desc(schema.priceVersions.effectiveStart),
    )
    .limit(1);
  return v?.id ?? null;
}

export async function applySubscription(db: Database, f: SubscriptionFacts) {
  await withBillingSystem(db, async (tx) => {
    const [byCustomer] = await tx
      .select()
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.stripeCustomerId, f.customerId));
    const workspaceId = byCustomer?.workspaceId ?? f.workspaceId;
    if (!workspaceId) throw new Error(`No workspace for Stripe customer ${f.customerId}`);
    if (byCustomer?.stripeSubscriptionId && byCustomer.stripeSubscriptionId !== f.subscriptionId) {
      // An older subscription ending must not wipe out the current one.
      if (f.deleted || !ACTIVE_SUB.includes(f.status)) return;
    }
    const plan = f.planCode
      ? (
          await tx
            .select()
            .from(schema.subscriptionPlans)
            .where(eq(schema.subscriptionPlans.code, f.planCode))
        )[0]
      : undefined;
    const ended = f.deleted || ['canceled', 'incomplete_expired', 'unpaid'].includes(f.status);
    const nextPlan = ended ? 'payg' : (plan?.code ?? byCustomer?.planCode ?? 'payg');
    // Save the plan terms this subscription runs on. They change only when the plan itself
    // changes (an upgrade or downgrade), never because a plan's public price was updated.
    const keepTerms =
      !ended &&
      byCustomer?.planPriceVersionId &&
      byCustomer.planCode === nextPlan &&
      byCustomer.stripeSubscriptionId === f.subscriptionId;
    const planPriceVersionId = ended
      ? null
      : keepTerms
        ? byCustomer!.planPriceVersionId
        : ((await versionForSubscription(tx, nextPlan, f)) ??
          (await planTermsFor(tx, null, nextPlan))?.versionId ??
          null);
    await tx
      .insert(schema.billingAccounts)
      .values({ workspaceId, stripeCustomerId: f.customerId })
      .onConflictDoNothing({ target: schema.billingAccounts.workspaceId });
    await tx
      .update(schema.billingAccounts)
      .set({
        stripeSubscriptionId: ended ? null : f.subscriptionId,
        subscriptionStatus: f.status,
        planCode: nextPlan,
        planPriceVersionId,
        currentPeriodStart: ended ? null : f.currentPeriodStart,
        currentPeriodEnd: ended ? null : f.currentPeriodEnd,
        cancelAtPeriodEnd: ended ? false : f.cancelAtPeriodEnd,
        updatedAt: new Date(),
      })
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    if (ended) await expireAllowance(tx, workspaceId, `expire:sub_end:${f.subscriptionId}`);

    // Lifecycle for reporting: cancellations requested or withdrawn, and subscriptions ending.
    const planCode = plan?.code ?? byCustomer?.planCode ?? null;
    if (ended) {
      await recordSubscriptionEvent(tx, workspaceId, 'ended', f.subscriptionId, planCode);
    } else if (byCustomer && f.cancelAtPeriodEnd !== byCustomer.cancelAtPeriodEnd) {
      const period = f.currentPeriodEnd?.getTime() ?? 0;
      await recordSubscriptionEvent(
        tx,
        workspaceId,
        f.cancelAtPeriodEnd ? 'cancel_requested' : 'cancel_withdrawn',
        `${f.subscriptionId}:${period}`,
        planCode,
      );
    }
  });
}

export interface InvoiceFacts {
  invoiceId: string;
  customerId: string;
  number: string | null;
  status: string;
  description: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  hostedUrl: string | null;
  pdfUrl: string | null;
  billingReason: string | null;
  createdAt: Date;
  subscriptionId: string | null;
  planCode: string | null;
  /** The subscription period this invoice pays for, when it is a subscription invoice. */
  periodStart: Date | null;
  periodEnd: Date | null;
  /** Stripe has tried to collect payment (a renewal still open after a try has failed). */
  attempted?: boolean;
}

type SubscriptionEventKind =
  'started' | 'renewed' | 'renewal_failed' | 'cancel_requested' | 'cancel_withdrawn' | 'ended';

/** Records a subscription lifecycle event once per Stripe reference (retries are ignored). */
async function recordSubscriptionEvent(
  tx: Tx,
  workspaceId: string,
  kind: SubscriptionEventKind,
  ref: string,
  planCode: string | null,
) {
  await tx
    .insert(schema.subscriptionEvents)
    .values({ workspaceId, kind, ref, planCode })
    .onConflictDoNothing();
}

/** The lifecycle event a subscription invoice represents, if any. */
export function invoiceLifecycleKind(f: InvoiceFacts): SubscriptionEventKind | null {
  if (!f.subscriptionId) return null;
  if (f.status === 'paid' && f.billingReason === 'subscription_create') return 'started';
  if (f.billingReason !== 'subscription_cycle') return null;
  if (f.status === 'paid') return 'renewed';
  if (f.status === 'open' && f.attempted) return 'renewal_failed';
  return null;
}

/**
 * Records an invoice or receipt. A paid subscription invoice for a new period expires the unused
 * allowance and grants the plan's included requests; an upgrade tops the allowance up.
 */
export async function applyInvoice(db: Database, f: InvoiceFacts) {
  await withBillingSystem(db, async (tx) => {
    const [acct] = await tx
      .select()
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.stripeCustomerId, f.customerId));
    if (!acct) throw new Error(`No workspace for Stripe customer ${f.customerId}`);
    const workspaceId = acct.workspaceId;
    const row = {
      workspaceId,
      stripeInvoiceId: f.invoiceId,
      number: f.number,
      status: f.status,
      description: f.description,
      amountDueCents: f.amountDue,
      amountPaidCents: f.amountPaid,
      currency: f.currency,
      hostedUrl: f.hostedUrl,
      pdfUrl: f.pdfUrl,
      billingReason: f.billingReason,
      periodStart: f.periodStart,
      periodEnd: f.periodEnd,
      issuedAt: f.createdAt,
    };
    await tx
      .insert(schema.invoices)
      .values(row)
      .onConflictDoUpdate({
        target: schema.invoices.stripeInvoiceId,
        set: { ...row, updatedAt: new Date() },
      });

    const kind = invoiceLifecycleKind(f);
    if (kind) await recordSubscriptionEvent(tx, workspaceId, kind, f.invoiceId, f.planCode);

    if (!f.subscriptionId || f.status !== 'paid') return;
    const plan = f.planCode
      ? (
          await tx
            .select()
            .from(schema.subscriptionPlans)
            .where(eq(schema.subscriptionPlans.code, f.planCode))
        )[0]
      : undefined;

    // A payment row per subscription invoice, for the payment history.
    const [existing] = await tx
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.stripeInvoiceId, f.invoiceId));
    if (!existing) {
      await tx.insert(schema.payments).values({
        workspaceId,
        kind: 'subscription',
        status: 'paid',
        description:
          f.billingReason === 'subscription_update'
            ? `${plan?.name ?? 'Plan'} change`
            : `${plan?.name ?? 'Subscription'} plan`,
        planCode: plan?.code ?? null,
        amountCents: f.amountPaid,
        currency: f.currency.toUpperCase(),
        stripeInvoiceId: f.invoiceId,
        paidAt: new Date(),
      });
    }

    // Document Credits included with the plan (founder-approved allowances only; none by default).
    if (plan)
      await grantSubscriptionAllowance(tx, {
        workspaceId,
        invoiceId: f.invoiceId,
        planCode: plan.code,
        planName: plan.name,
        billingReason: f.billingReason,
        periodStart: f.periodStart,
        periodEnd: f.periodEnd,
      });

    // Allowance comes from the subscriber's saved terms, not the plan's current public price.
    const terms = plan ? await planTermsFor(tx, acct, plan.code) : null;
    const included = terms?.includedRequests ?? null;
    if (!plan || !included || !f.periodEnd) return;
    const periodEnd = f.periodEnd;
    const [already] = await tx
      .select({ id: schema.creditLedger.id })
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.idempotencyKey, `allowance:${f.invoiceId}`));
    if (already) return;
    if (f.billingReason === 'subscription_create' || f.billingReason === 'subscription_cycle') {
      await expireAllowance(tx, workspaceId, `expire:${f.invoiceId}`);
      await grant(tx, {
        workspaceId,
        entryType: 'subscription_allowance',
        bucket: 'allowance',
        delta: included,
        key: `allowance:${f.invoiceId}`,
        periodEnd,
        note: `${plan.name}: ${included} requests for this billing period`,
      });
    } else if (f.billingReason === 'subscription_update') {
      // Upgrade mid-period: add the difference between the new plan and what this period granted.
      const [{ granted } = { granted: 0 }] = await tx
        .select({ granted: sql<number>`coalesce(sum(${schema.creditLedger.delta}), 0)::int` })
        .from(schema.creditLedger)
        .where(
          and(
            eq(schema.creditLedger.workspaceId, workspaceId),
            eq(schema.creditLedger.entryType, 'subscription_allowance'),
            sql`${schema.creditLedger.periodEnd} >= ${new Date(periodEnd.getTime() - 86_400_000).toISOString()}::timestamptz`,
          ),
        );
      await grant(tx, {
        workspaceId,
        entryType: 'subscription_allowance',
        bucket: 'allowance',
        delta: Math.max(0, included - granted),
        key: `allowance:${f.invoiceId}`,
        periodEnd,
        note: `Upgraded to ${plan.name}: allowance topped up for this billing period`,
      });
    }
  });
}

/**
 * A refund or a dispute. Unused credits from that purchase are reversed, up to the workspace's
 * purchased balance; credits already spent on sent requests cannot be taken back.
 */
export async function applyReversal(
  db: Database,
  f: {
    paymentIntentId: string;
    kind: 'refund' | 'dispute';
    amountRefunded?: number;
    disputeId?: string;
  },
) {
  return withBillingSystem(db, async (tx) => {
    const [p] = await tx
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.stripePaymentIntentId, f.paymentIntentId))
      .for('update');
    if (!p) return { reversed: 0, found: false, referralNotices: [] as ReferralNotice[] };
    let target = p.credits;
    let status: (typeof schema.payments.$inferSelect)['status'] = 'disputed';
    let refunded = p.amountRefundedCents;
    if (f.kind === 'refund') {
      refunded = Math.min(p.amountCents, f.amountRefunded ?? 0);
      const full = refunded >= p.amountCents;
      status = full ? 'refunded' : 'partially_refunded';
      target = full ? p.credits : Math.floor((p.credits * refunded) / Math.max(1, p.amountCents));
    }
    await tx
      .update(schema.payments)
      .set({ status, amountRefundedCents: refunded, updatedAt: new Date() })
      .where(eq(schema.payments.id, p.id));
    // A refunded or disputed first paid send no longer qualifies a referral (Give 1, Get 2).
    const referralNotices: ReferralNotice[] =
      status === 'refunded' || status === 'disputed'
        ? await reverseReferralForPayment(tx, p.id, f.kind)
        : [];
    if (p.kind === 'document_credits') {
      const doc = p.documentCredits;
      const full = f.kind === 'dispute' || refunded >= p.amountCents;
      const docTarget = full ? doc : Math.floor((doc * refunded) / Math.max(1, p.amountCents));
      const r = await reversePurchasedCredits(
        tx,
        p,
        docTarget,
        `docreversal:${p.id}:${f.kind}:${f.kind === 'refund' ? refunded : (f.disputeId ?? '')}`,
        f.kind === 'refund' ? 'Refunded credit purchase' : 'Disputed credit purchase',
        f.kind === 'dispute' ? { id: f.disputeId ?? 'dispute' } : undefined,
      );
      return { reversed: r.reversed, found: true, referralNotices };
    }
    if (!p.credits) return { reversed: 0, found: true, referralNotices };
    await lockCredits(tx, p.workspaceId);
    const [{ done } = { done: 0 }] = await tx
      .select({ done: sql<number>`coalesce(-sum(${schema.creditLedger.delta}), 0)::int` })
      .from(schema.creditLedger)
      .where(
        and(eq(schema.creditLedger.paymentId, p.id), eq(schema.creditLedger.entryType, 'reversal')),
      );
    const b = await getBalances(tx, p.workspaceId);
    const n = Math.max(0, Math.min(target - done, b.purchased));
    await grant(tx, {
      workspaceId: p.workspaceId,
      entryType: 'reversal',
      bucket: 'purchased',
      delta: -n,
      key: `reversal:${p.id}:${f.kind}:${f.kind === 'refund' ? refunded : (f.disputeId ?? '')}`,
      paymentId: p.id,
      note: f.kind === 'refund' ? 'Refunded purchase' : 'Disputed payment',
    });
    return { reversed: n, found: true, referralNotices };
  });
}

/**
 * A dispute was closed. Won: the payment counts again and every Document Credit the dispute took
 * back is restored. Lost: nothing changes (the reversal already stands).
 */
export async function applyDisputeClosed(
  db: Database,
  f: { paymentIntentId: string; disputeId: string; status: string },
) {
  if (f.status !== 'won') return { restored: 0, found: true };
  return withBillingSystem(db, async (tx) => {
    const [p] = await tx
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.stripePaymentIntentId, f.paymentIntentId))
      .for('update');
    if (!p) return { restored: 0, found: false };
    if (p.status === 'disputed')
      await tx
        .update(schema.payments)
        .set({ status: 'paid', updatedAt: new Date() })
        .where(eq(schema.payments.id, p.id));
    if (p.kind !== 'document_credits') return { restored: 0, found: true };
    return { restored: await reinstateDisputedCredits(tx, p, f.disputeId), found: true };
  });
}

/** The account's credit purchases that can still be refunded (billing managers only). */
export async function listRefundableCreditPurchases(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
) {
  const ok = await withActor(db, actor, (tx) => permitted(tx, workspaceId, 'billing.manage'));
  if (!ok) throw new AppError('forbidden', 'Only billing managers can request refunds.');
  return withBillingSystem(db, (tx) => refundableCreditPurchases(tx, workspaceId));
}

/**
 * Starts a self-service refund of a purchase's unused credits. The credits are taken off the
 * balance first, so they cannot be spent while Stripe processes the refund; the caller then asks
 * Stripe for exactly `amountMinor`. If Stripe refuses, `cancelCreditRefund` gives them back.
 */
export async function beginCreditRefund(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  paymentId: string,
) {
  const ok = await withActor(db, actor, (tx) => permitted(tx, workspaceId, 'billing.manage'));
  if (!ok) throw new AppError('forbidden', 'Only billing managers can request refunds.');
  return withBillingSystem(db, async (tx) => {
    const [p] = await tx
      .select()
      .from(schema.payments)
      .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.workspaceId, workspaceId)))
      .for('update');
    if (!p || p.kind !== 'document_credits')
      throw new AppError('not_found', 'That purchase was not found.');
    const r = (await refundableCreditPurchases(tx, workspaceId)).find((x) => x.paymentId === p.id);
    if (!r)
      throw new AppError(
        'conflict',
        `Refunds are available for ${CREDIT_REFUND_WINDOW_DAYS} days after a credit purchase.`,
      );
    if (r.refundableCredits <= 0 || r.refundableMinor <= 0)
      throw new AppError(
        'conflict',
        'All credits from this purchase have been used, so there is nothing to refund.',
      );
    const refundedAfter = p.amountRefundedCents + r.refundableMinor;
    const key = `docreversal:${p.id}:refund:${refundedAfter}`;
    const [{ done } = { done: 0 }] = (await tx.execute(sql`
      select coalesce(-sum(delta), 0)::int as done from document_credit_ledger
      where payment_id = ${p.id}::uuid
        and entry_type in ('refund_adjustment', 'dispute_adjustment', 'refund_cancelled')`)) as unknown as {
      done: number;
    }[];
    const out = await reversePurchasedCredits(
      tx,
      p,
      done + r.refundableCredits,
      key,
      'Refund requested: unused credits',
    );
    return {
      paymentId: p.id,
      paymentIntentId: p.stripePaymentIntentId!,
      credits: out.reversed,
      amountMinor: r.refundableMinor,
      currency: p.currency,
      key,
    };
  });
}

/** Stripe refused a refund started by `beginCreditRefund`: the credits go back. Idempotent. */
export async function cancelCreditRefund(
  db: Database,
  r: { paymentId: string; key: string; workspaceId: string; credits: number },
) {
  return withBillingSystem(db, async (tx) => {
    const [row] = (await tx.execute(sql`
      select coalesce(-sum(delta), 0)::int as n from document_credit_ledger
      where idempotency_key = ${r.key}`)) as unknown as { n: number }[];
    const n = Math.min(r.credits, row?.n ?? 0);
    if (n <= 0) return 0;
    await insertLedger(tx, {
      workspaceId: r.workspaceId,
      pool: 'purchased',
      delta: n,
      entryType: 'refund_cancelled',
      key: `${r.key}:cancelled`,
      paymentId: r.paymentId,
      note: 'Refund could not be completed: credits returned',
    });
    return n;
  });
}

// ---------------------------------------------------------------------------------------------
// Request payment state, for the document page

export async function getRequestBilling(db: Database, actor: ActorContext, requestId: string) {
  if (!uuid.safeParse(requestId).success) return null;
  return withActor(db, actor, async (tx) => {
    const [req] = await tx
      .select()
      .from(schema.signingRequests)
      .where(eq(schema.signingRequests.id, requestId));
    if (!req) return null;
    const selfSignOwn = await isOwnSelfSign(tx, requestId, actor.userId);
    // The sender of a self-signing request can pay its $0.99 even without billing access.
    const canManage = selfSignOwn || (await permitted(tx, req.workspaceId, 'billing.manage'));
    const canSee = canManage || (await permitted(tx, req.workspaceId, 'documents.send'));
    const [hold] = canSee
      ? await tx
          .select()
          .from(schema.creditHolds)
          .where(eq(schema.creditHolds.requestId, requestId))
      : [];
    const selfSign = await isSelfSignRequest(tx, requestId);
    return {
      canManage,
      selfSign,
      balances: canSee ? await getBalances(tx, req.workspaceId) : null,
      price: canSee
        ? selfSign
          ? await selfSignPrice(tx)
          : await priceForOneRequest(tx, req.workspaceId)
        : null,
      hold: hold ? { bucket: hold.bucket, status: hold.status } : null,
    };
  });
}

/** What our records say about a checkout, for the page Stripe returns to. Never Stripe's redirect. */
export async function getCheckoutStatus(db: Database, actor: ActorContext, sessionId: string) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return null;
  return withActor(db, actor, async (tx) => {
    const [p] = await tx
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.stripeCheckoutSessionId, sessionId));
    if (!p) return null;
    let documentId: string | null = null;
    let requestStatus: string | null = null;
    if (p.requestId) {
      const [r] = await tx
        .select({
          documentId: schema.signingRequests.documentId,
          status: schema.signingRequests.status,
        })
        .from(schema.signingRequests)
        .where(eq(schema.signingRequests.id, p.requestId));
      documentId = r?.documentId ?? null;
      requestStatus = r?.status ?? null;
    }
    let documentCredits: { purchased: number; before: number; after: number } | null = null;
    if (p.kind === 'document_credits') {
      // Balance just before and after this purchase was added, from the ledger order.
      const [r] = (await tx.execute(sql`
        with me as (select seq from document_credit_ledger where payment_id = ${p.id}::uuid and entry_type = 'purchase' limit 1)
        select (select seq from me) as seq,
          coalesce((select sum(delta) from document_credit_ledger l where l.workspace_id = ${p.workspaceId}::uuid
            and l.seq <= (select seq from me)), 0)::int as after`)) as unknown as {
        seq: number | null;
        after: number;
      }[];
      if (r?.seq)
        documentCredits = {
          purchased: p.documentCredits,
          before: r.after - p.documentCredits,
          after: r.after,
        };
    }
    // "Purchase successful": what was bought, what the current request used, what is left.
    const option = requestOptionOf(p);
    const [hold] = p.requestId
      ? await tx
          .select({ bucket: schema.creditHolds.bucket, status: schema.creditHolds.status })
          .from(schema.creditHolds)
          .where(eq(schema.creditHolds.requestId, p.requestId))
      : [];
    const usedNow = hold && hold.status !== 'restored' ? 1 : 0;
    let receiptUrl: string | null = null;
    if (p.stripeInvoiceId) {
      const [inv] = await tx
        .select({ hostedUrl: schema.invoices.hostedUrl, pdfUrl: schema.invoices.pdfUrl })
        .from(schema.invoices)
        .where(eq(schema.invoices.stripeInvoiceId, p.stripeInvoiceId));
      receiptUrl = inv?.hostedUrl ?? inv?.pdfUrl ?? null;
    }
    const canSeeBalance =
      (await permitted(tx, p.workspaceId, 'billing.manage')) ||
      (await permitted(tx, p.workspaceId, 'documents.send'));
    const balances = canSeeBalance ? await getBalances(tx, p.workspaceId) : null;
    return {
      kind: p.kind,
      status: p.status,
      description: p.description,
      documentCredits,
      purchasedCredits: p.documentCredits,
      returnPath: p.returnPath,
      toolSessionId: p.toolSessionId,
      credits: p.credits,
      amountCents: p.amountCents,
      currency: p.currency,
      documentId,
      requestStatus,
      selfSign: p.priceCode === SELF_SIGN_PRICE_CODE,
      option,
      usedNow,
      receiptUrl,
      purchasedBalance: balances?.purchased ?? null,
      availableBalance: balances?.available ?? null,
    };
  });
}

/** What sending one more request will cost this workspace, for the review step. */
export async function getSendQuote(db: Database, actor: ActorContext, workspaceId: string) {
  return withActor(db, actor, async (tx) => {
    if (!(await permitted(tx, workspaceId, 'documents.send'))) return null;
    return {
      balances: await getBalances(tx, workspaceId),
      price: await priceForOneRequest(tx, workspaceId),
      canBuy: await permitted(tx, workspaceId, 'billing.manage'),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Card on file (required to add team members)

export const CARD_REQUIRED_MESSAGE =
  'Add a card on file for this workspace before adding team members.';

export interface CardOnFile {
  /** False for workspaces that sign for free: they never need a card. */
  required: boolean;
  /** A saved card, or an active subscription (which always has one). */
  hasCard: boolean;
  brand: string | null;
  last4: string | null;
}

export async function cardOnFile(tx: Tx, workspaceId: string): Promise<CardOnFile> {
  const [row] = (await tx.execute(
    sql`select has_card, brand, last4 from st_workspace_card(${workspaceId}::uuid)`,
  )) as unknown as { has_card: boolean; brand: string | null; last4: string | null }[];
  return {
    required: !(await isComplimentary(tx, workspaceId)),
    hasCard: Boolean(row?.has_card),
    brand: row?.brand ?? null,
    last4: row?.last4 ?? null,
  };
}

export async function getCardOnFile(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, (tx) => cardOnFile(tx, workspaceId));
}

/** Blocks adding people until the company has a card on file. */
export async function requireCardForTeam(tx: Tx, workspaceId: string) {
  const c = await cardOnFile(tx, workspaceId);
  if (c.required && !c.hasCard) throw new AppError('conflict', CARD_REQUIRED_MESSAGE);
}

/** What Stripe needs to open Checkout in setup mode to save the company's card. */
export async function beginCardSetup(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    await requireBillingManager(tx, workspaceId);
    const acct = await accountRow(tx, workspaceId);
    const [ws] = await tx
      .select({ name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId));
    const [me] = await tx
      .select({ email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.id, actor.userId));
    return {
      customerId: acct?.stripeCustomerId ?? null,
      customerEmail: me?.email ?? '',
      workspaceName: ws?.name ?? '',
    };
  });
}

export interface CardFacts {
  workspaceId: string;
  customerId: string;
  paymentMethodId: string;
  brand: string | null;
  last4: string | null;
}

/**
 * Stripe confirmed a saved card (setup-mode checkout). Recorded only for the workspace whose
 * Stripe customer it belongs to. Safe to repeat.
 */
export async function recordCardOnFile(db: Database, f: CardFacts) {
  if (!uuid.safeParse(f.workspaceId).success) return false;
  return withBillingSystem(db, async (tx) => {
    const rows = await tx
      .update(schema.billingAccounts)
      .set({
        cardPaymentMethodId: f.paymentMethodId,
        cardBrand: f.brand?.slice(0, 20) ?? null,
        cardLast4: f.last4 && /^\d{4}$/.test(f.last4) ? f.last4 : null,
        cardSavedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.billingAccounts.workspaceId, f.workspaceId),
          eq(schema.billingAccounts.stripeCustomerId, f.customerId),
        ),
      )
      .returning({ id: schema.billingAccounts.workspaceId });
    return rows.length > 0;
  });
}

/** The saved card was removed in Stripe: the workspace no longer has it on file. */
export async function clearCardOnFile(db: Database, paymentMethodId: string) {
  return withBillingSystem(db, async (tx) => {
    const rows = await tx
      .update(schema.billingAccounts)
      .set({
        cardPaymentMethodId: null,
        cardBrand: null,
        cardLast4: null,
        cardSavedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.billingAccounts.cardPaymentMethodId, paymentMethodId))
      .returning({ id: schema.billingAccounts.workspaceId });
    return rows.length > 0;
  });
}

// ---------------------------------------------------------------------------------------------
// Billing country (global pricing)

/**
 * Saves the workspace's chosen billing country. Prices are shown for it; checkout still confirms
 * the country and Stripe collects the billing address. Changing it never changes an existing
 * subscription's currency or price.
 */
export async function saveBillingCountry(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  countryCode: string | null,
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const code = countryCode === null ? null : countryCode.trim().toUpperCase();
  if (code !== null && !/^[A-Z]{2}$/.test(code)) throw new AppError('invalid', 'Choose a country');
  await withActor(db, actor, (tx) => requireBillingManager(tx, workspaceId));
  await withBillingSystem(db, async (tx) => {
    await tx
      .insert(schema.billingAccounts)
      .values({ workspaceId, billingCountry: code })
      .onConflictDoUpdate({
        target: schema.billingAccounts.workspaceId,
        set: { billingCountry: code, updatedAt: new Date() },
      });
  });
}

export async function getBillingCountry(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
): Promise<string | null> {
  if (!uuid.safeParse(workspaceId).success) return null;
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .select({ c: schema.billingAccounts.billingCountry })
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    return row?.c ?? null;
  });
}
