import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { schema, withActor, type ActorContext, type Database, type Tx } from '@st/db';
import { bundleSavingsPercent } from './config';
import { getBalances, localPrice, priceForOneRequest, type RequestPrice } from './billing';
import { recordAudit } from './audit';
import { callAdminReport } from './admin-analytics';
import type { Period } from './period';

/**
 * What a workspace can buy right now: one signing request, and the prepaid credit packs.
 *
 * This is the single place the checkout upsell, the Buy Credits modal and the Billing page read
 * prices from. Today it reads priceForOneRequest() and the active rows of `prices`. When the global
 * pricing engine lands, only this function changes (it then asks the engine for each product code
 * and the workspace's billing country), so no component holds its own copy of a price.
 */

/** Pay-per-request choices at checkout. */
export type RequestOption = 'single' | 'pack' | 'single_plus_pack';
export const REQUEST_OPTIONS: RequestOption[] = ['single', 'pack', 'single_plus_pack'];

export interface CreditPack {
  code: string;
  name: string;
  credits: number;
  amountCents: number;
  currency: string;
  /** Price per signing request, rounded to the cent (for display only). */
  perRequestCents: number;
  /** Real saving per request against this workspace's request price; 0 when there is none. */
  savingsPercent: number;
  /** True only for the one pack with the strictly lowest price per request. */
  bestValue: boolean;
  /** The approved local price version, when the pack is priced in a local currency. */
  priceVersionId: string | null;
}

export interface CreditOffers {
  currency: string;
  /** What one request costs this workspace: pay-as-you-go, or a subscriber's extra request. */
  request: RequestPrice & { code: string };
  packs: CreditPack[];
}

export async function loadCreditOffers(
  tx: Tx,
  workspaceId: string,
  /** The billing or shopping country; approved local prices apply as they do at checkout. */
  country: string | null = null,
): Promise<CreditOffers> {
  const base = await priceForOneRequest(tx, workspaceId);
  const [acct] = await tx
    .select()
    .from(schema.billingAccounts)
    .where(eq(schema.billingAccounts.workspaceId, workspaceId));
  const local = (code: string) => localPrice(tx, acct ?? null, code, country).catch(() => null);
  const reqLocal = base.source === 'single' ? await local('single_request') : null;
  const request: RequestPrice = reqLocal
    ? { ...base, amountCents: reqLocal.amountCents, currency: reqLocal.currency }
    : base;
  const rows = await tx
    .select()
    .from(schema.prices)
    .where(and(eq(schema.prices.active, true), gt(schema.prices.credits, 1)))
    .orderBy(asc(schema.prices.sortOrder), asc(schema.prices.credits));
  const priced = await Promise.all(
    rows.map(async (r) => {
      const l = await local(r.code);
      return l
        ? {
            ...r,
            amountCents: l.amountCents,
            currency: l.currency,
            priceVersionId: l.priceVersionId,
          }
        : { ...r, priceVersionId: null as string | null };
    }),
  );
  // A pack in another currency could not share one checkout with the request, so it is left out.
  const same = priced.filter((r) => r.currency.toUpperCase() === request.currency.toUpperCase());
  const unit = (r: { amountCents: number; credits: number }) => r.amountCents / r.credits;
  const lowest = same.length ? Math.min(...same.map(unit)) : Infinity;
  const atLowest = same.filter((r) => unit(r) === lowest);
  const packs: CreditPack[] = same.map((r) => ({
    code: r.code,
    name: r.name,
    credits: r.credits,
    amountCents: r.amountCents,
    currency: r.currency,
    perRequestCents: Math.round(unit(r)),
    savingsPercent: bundleSavingsPercent({ amountCents: request.amountCents, credits: 1 }, r),
    // "Best value" is a factual claim: one pack, cheaper per request than every other option.
    bestValue:
      atLowest.length === 1 && atLowest[0]!.code === r.code && unit(r) < request.amountCents,
    priceVersionId: r.priceVersionId,
  }));
  return {
    currency: request.currency,
    request: {
      ...request,
      code: request.source === 'single' ? 'single_request' : `overage:${request.planCode}`,
    },
    packs,
  };
}

/** The pack with this code, or null when it is not on sale to this workspace. */
export function findPack(offers: CreditOffers, code: string | undefined | null): CreditPack | null {
  if (!code) return null;
  return offers.packs.find((p) => p.code === code) ?? null;
}

/**
 * How a request payment was put together, read back from the payment row alone (no extra columns):
 * a pack code as the price code means the pack paid for the request; more than one credit on a
 * single-request price means extra credits were added.
 */
export function requestOptionOf(p: {
  kind: string;
  priceCode: string | null;
  credits: number;
}): RequestOption | null {
  if (p.kind !== 'request') return null;
  if (p.priceCode === 'self_sign') return null;
  if (
    p.priceCode &&
    !p.priceCode.startsWith('single_request') &&
    !p.priceCode.startsWith('overage:')
  )
    return 'pack';
  return p.credits > 1 ? 'single_plus_pack' : 'single';
}

// ---------------------------------------------------------------------------------------------
// One balance for every page (header, Documents, Create Document, Billing, Account)

export interface CreditSummary {
  /** Everything a web send can use right now. */
  available: number;
  purchased: number;
  /** Subscription requests left this billing period (separate from purchased credits). */
  allowance: number;
  /** Promotional credits (Give 1, Get 2 referrals). */
  promotional: number;
  unlimited: boolean;
  subscribed: boolean;
  /** When the subscription allowance resets, if there is one. */
  allowanceResetsAt: Date | null;
  canBuy: boolean;
}

/**
 * The authoritative credit balance for a workspace, read from the ledger by getBalances(). Every
 * page that shows a balance calls this, so no two places can disagree. Null when the person's role
 * cannot see billing.
 */
export async function getCreditSummary(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
): Promise<CreditSummary | null> {
  return withActor(db, actor, async (tx) => {
    const has = async (perm: string) => {
      const [row] = (await tx.execute(
        sql`select st_has_permission(${workspaceId}::uuid, ${perm}) as ok`,
      )) as unknown as { ok: boolean }[];
      return Boolean(row?.ok);
    };
    const canBuy = await has('billing.manage');
    if (!canBuy && !(await has('documents.send'))) return null;
    const b = await getBalances(tx, workspaceId);
    const [acct] = await tx
      .select()
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    const subscribed = Boolean(
      acct?.stripeSubscriptionId &&
      ['active', 'trialing', 'past_due'].includes(acct.subscriptionStatus ?? ''),
    );
    return {
      available: b.available,
      purchased: b.purchased,
      allowance: b.allowance,
      promotional: b.referral,
      unlimited: b.unlimited,
      subscribed,
      allowanceResetsAt: subscribed ? (acct?.currentPeriodEnd ?? null) : null,
      canBuy,
    };
  });
}

/** Prices for the Buy Credits modal and the checkout upsell, for anyone who can see billing. */
export async function getCreditOffers(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  /** The country the visitor is shopping from; the workspace's billing country wins. */
  shopCountry: string | null = null,
): Promise<CreditOffers> {
  return withActor(db, actor, async (tx) => {
    const [acct] = await tx
      .select({ c: schema.billingAccounts.billingCountry })
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    const shop = shopCountry && /^[A-Z]{2}$/.test(shopCountry) ? shopCountry : null;
    return loadCreditOffers(tx, workspaceId, acct?.c ?? shop);
  });
}

// ---------------------------------------------------------------------------------------------
// Upsell analytics (aggregate only; no document content)

/**
 * Records that the "Ready to Send Your Document?" choice was shown for a request, once per
 * request. The event carries only the request id (shown to staff as an opaque reference).
 */
export async function recordUpsellImpression(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  requestId: string,
): Promise<void> {
  await withActor(db, actor, async (tx) => {
    const [seen] = (await tx.execute(
      sql`select 1 as x from audit_events where workspace_id = ${workspaceId}::uuid
          and action = 'billing.credit_upsell_shown' and target_id = ${requestId} limit 1`,
    )) as unknown as { x: number }[];
    if (seen) return;
    await recordAudit(tx, {
      workspaceId,
      actorUserId: actor.userId,
      action: 'billing.credit_upsell_shown',
      targetType: 'signing_request',
      targetId: requestId,
      metadata: {},
    });
  });
}

export interface CreditUpsellReport {
  impressions: number;
  ppr_checkouts_started: number;
  ppr_checkouts_paid: number;
  selections: Partial<Record<RequestOption, number>>;
  paid_by_option: Partial<Record<RequestOption, number>>;
  additional_credit_purchases: number;
  package_request_purchases: number;
  standalone_credit_purchases: number;
  credit_checkouts_started: number;
  aov: { currency: string; cents: number; orders: number }[];
  revenue_by_package: { code: string; currency: string; orders: number; cents: number }[];
  credits_redeemed: number;
  repeat_buyers: number;
}

/** Founder Admin: credit upsell and credit purchase reporting for a period (revenue.view). */
export function getCreditUpsellReport(
  db: Database,
  actor: ActorContext,
  p: Period,
): Promise<CreditUpsellReport> {
  return callAdminReport<CreditUpsellReport>(db, actor, 'st_admin_credit_upsell', p);
}
