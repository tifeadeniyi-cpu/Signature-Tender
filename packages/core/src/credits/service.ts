import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  schema,
  withActor,
  withBillingSystem,
  type ActorContext,
  type Database,
  type Tx,
} from '@st/db';
import { AppError } from '../errors';
import { getConfigValue } from '../config';
import {
  DOC_CREDIT_MARKETS,
  DOC_POOLS,
  creditPriceMinor,
  planRedemption,
  resolveCreditSettings,
  type CreditRate,
  type CreditSettings,
  type DocPool,
  type ServiceCost,
} from './rates';
import {
  minimumCredits,
  quoteService,
  servicePriceSchema,
  type ServicePrice,
  type ServicePricing,
  type ServiceQuote,
  type UsageUnits,
} from './pricing';

/**
 * Universal Document Credits ledger operations: balances, reservations, redemptions, allocations.
 *
 * Credits belong to a workspace (a personal account or an organization). An allocation is a
 * spending limit for one member against that one balance; it never creates credits. Every spend
 * runs under a per-workspace lock, is reserved first, and is then either redeemed once or released.
 */

const uuid = z.string().uuid();
export const CREDIT_SETTINGS_KEY = 'document_credits.settings';

export async function getCreditSettings(db: Database | Tx): Promise<CreditSettings> {
  const s = resolveCreditSettings(
    await getConfigValue<unknown>(db as unknown as Database, CREDIT_SETTINGS_KEY, null),
  );
  // Service costs come from the active published price version when there is one.
  const pricing = await activeServicePricing(db);
  if (!pricing.versionId) return s;
  const fromVersion: ServiceCost[] = pricing.prices
    .filter((p) => p.active)
    .map((p) => ({
      service: p.service,
      label: p.label,
      category: p.category,
      credits: p.credits,
      status: p.status,
    }));
  return {
    ...s,
    serviceCosts: [
      ...fromVersion,
      ...s.serviceCosts.filter((c) => !fromVersion.some((v) => v.service === c.service)),
    ],
  };
}

/** The service price version in force now (the latest published one whose date has come). */
export async function activeServicePricing(db: Database | Tx): Promise<ServicePricing> {
  const [row] = (await (db as Database).execute(sql`
    select id, prices, min_charge_minor, effective_at from service_price_versions
    where status = 'published' and coalesce(effective_at, published_at) <= now()
    order by coalesce(effective_at, published_at) desc limit 1`)) as unknown as {
    id: string;
    prices: unknown[];
    min_charge_minor: Record<string, number>;
    effective_at: string | Date | null;
  }[];
  if (!row) return { versionId: null, prices: [], minChargeMinor: { USD: 100 }, effectiveAt: null };
  const prices = (row.prices ?? [])
    .map((p) => servicePriceSchema.safeParse(p))
    .filter((r) => r.success)
    .map((r) => r.data!);
  return {
    versionId: row.id,
    prices,
    minChargeMinor: row.min_charge_minor ?? { USD: 100 },
    effectiveAt: row.effective_at ? new Date(row.effective_at) : null,
  };
}

/**
 * The credits one operation costs, from the active price version. Falls back to the flat
 * settings cost for services the version does not list. Never below the market minimum charge.
 */
export async function quoteServiceCredits(
  db: Database | Tx,
  service: string,
  usage: UsageUnits,
  fallbackCredits = 0,
): Promise<ServiceQuote & { priceVersionId: string | null; price: ServicePrice | null }> {
  const [pricing, usd] = await Promise.all([activeServicePricing(db), activeUsdRate(db)]);
  const minCredits = usd
    ? minimumCredits(pricing.minChargeMinor.USD ?? 0, creditPriceMinor(usd))
    : 0;
  const price = pricing.prices.find((p) => p.service === service && p.active) ?? null;
  if (!price) {
    const credits = fallbackCredits > 0 ? Math.max(fallbackCredits, minCredits) : 0;
    return {
      service,
      label: service,
      unit: 'document',
      units: 1,
      base: credits,
      extra: 0,
      credits,
      explanation: `${credits} credit${credits === 1 ? '' : 's'}`,
      overLimit: null,
      priceVersionId: null,
      price: null,
    };
  }
  return {
    ...quoteService(price, usage, { minCreditsForCharge: minCredits }),
    priceVersionId: pricing.versionId,
    price,
  };
}

// ---------------------------------------------------------------------------------------------
// Approvals that depend on the credit rate

export const PRICING_APPROVALS_KEY = 'pricing.approvals';
export interface PricingApprovals {
  /** Plan allowances are granted only while this is the active USD rate version. */
  allowancesRateId?: string | null;
  /** Sign-in signing rewards are issued only while this is the active USD rate version. */
  rewardsRateId?: string | null;
  allowancesApprovedAt?: string | null;
  rewardsApprovedAt?: string | null;
}

export async function getPricingApprovals(db: Database | Tx): Promise<PricingApprovals> {
  const v = await getConfigValue<PricingApprovals>(
    db as unknown as Database,
    PRICING_APPROVALS_KEY,
    {},
  );
  return v && typeof v === 'object' ? v : {};
}

/** Whether a rate-dependent benefit is approved for the credit rate in force now. */
export async function approvedForCurrentRate(
  db: Database | Tx,
  what: 'allowances' | 'rewards',
): Promise<boolean> {
  const [a, usd] = await Promise.all([getPricingApprovals(db), activeUsdRate(db)]);
  const id = what === 'allowances' ? a.allowancesRateId : a.rewardsRateId;
  if (!usd || !id) return false;
  if (id === usd.id) return true;
  // A new version that keeps the price of a credit (for example new purchase limits) keeps the
  // approval; a different price needs a new one.
  const [row] = (await (db as Database).execute(sql`
    select per_100_minor from credit_rate_versions where id = ${id}::uuid`)) as unknown as {
    per_100_minor: number;
  }[];
  return Boolean(row && Number(row.per_100_minor) === usd.per100Minor);
}

export async function permitted(tx: Tx, workspaceId: string, perm: string): Promise<boolean> {
  const [row] = (await tx.execute(
    sql`select st_has_permission(${workspaceId}::uuid, ${perm}) as ok`,
  )) as unknown as { ok: boolean }[];
  return Boolean(row?.ok);
}

export interface BillingAccess {
  manage: boolean;
  view: boolean;
  spend: boolean;
  /** Can read organization billing (invoices, all usage, payment methods). */
  finance: boolean;
}

export async function billingAccess(tx: Tx, workspaceId: string): Promise<BillingAccess> {
  const [manage, view, create, send] = await Promise.all([
    permitted(tx, workspaceId, 'billing.manage'),
    permitted(tx, workspaceId, 'billing.view'),
    permitted(tx, workspaceId, 'documents.create'),
    permitted(tx, workspaceId, 'documents.send'),
  ]);
  return { manage, view, spend: create || send, finance: manage || view };
}

async function lockDocCredits(tx: Tx, workspaceId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'doccredits:' + workspaceId}, 0))`,
  );
}

// ---------------------------------------------------------------------------------------------
// Rates

function toRate(r: typeof schema.creditRateVersions.$inferSelect): CreditRate {
  return {
    id: r.id,
    currency: r.currency,
    per100Minor: r.per100Minor,
    minCredits: r.minCredits,
    maxCredits: r.maxCredits,
    packages: r.packages,
    allowCustom: r.allowCustom,
    reviewAboveCredits: r.reviewAboveCredits ?? null,
    effectiveAt: r.effectiveAt ?? r.publishedAt ?? null,
  };
}

/**
 * The rate in force for each currency: the latest published version whose effective date has
 * come. A version scheduled for later changes nothing until then.
 */
export async function publishedRates(tx: Tx | Database): Promise<CreditRate[]> {
  const rows = await (tx as Database)
    .select()
    .from(schema.creditRateVersions)
    .where(
      and(
        eq(schema.creditRateVersions.status, 'published'),
        sql`coalesce(${schema.creditRateVersions.effectiveAt}, ${schema.creditRateVersions.publishedAt}) <= now()`,
      ),
    )
    .orderBy(
      desc(
        sql`coalesce(${schema.creditRateVersions.effectiveAt}, ${schema.creditRateVersions.publishedAt})`,
      ),
    );
  const seen = new Set<string>();
  const out: CreditRate[] = [];
  for (const r of rows) {
    if (seen.has(r.currency)) continue;
    seen.add(r.currency);
    out.push(toRate(r));
  }
  return out;
}

export async function activeUsdRate(db: Database | Tx): Promise<CreditRate | null> {
  return (await publishedRates(db)).find((r) => r.currency === 'USD') ?? null;
}

/** Everything a purchase form needs for this workspace: its currency's rate and presets. */
export async function buyRateFor(db: Database, workspaceId: string) {
  const { packageOptions, rateHeadline } = await import('./rates');
  const { getTaxSettings } = await import('../billing-tax');
  return withBillingSystem(db, async (tx) => {
    const [acct] = await tx
      .select({ country: schema.billingAccounts.billingCountry })
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    const { rate } = await rateForAccount(tx, acct?.country ?? null);
    return {
      currency: rate.currency,
      per100Minor: rate.per100Minor,
      minCredits: rate.minCredits,
      maxCredits: rate.maxCredits,
      allowCustom: rate.allowCustom,
      reviewAboveCredits: rate.reviewAboveCredits ?? null,
      packages: rate.packages,
      headline: rateHeadline(rate),
      options: packageOptions(rate),
      taxAtCheckout: (await getTaxSettings(db)).enabled,
    };
  });
}

/** The published USD rate, for public pages (no account needed). */
export async function publicUsdRate(db: Database): Promise<CreditRate | null> {
  return activeUsdRate(db);
}

/**
 * The rate an account buys at: its saved billing country's approved currency when that currency
 * has a published schedule, otherwise USD. A visitor's travel location never changes an account
 * that already has a billing country.
 */
export async function rateForAccount(
  tx: Tx,
  billingCountry: string | null,
): Promise<{ rate: CreditRate; usd: CreditRate; localUnavailable: boolean }> {
  const rates = await publishedRates(tx);
  const usd = rates.find((r) => r.currency === 'USD');
  if (!usd) throw new AppError('conflict', 'Document Credits are not on sale right now.');
  const wanted = billingCountry ? DOC_CREDIT_MARKETS[billingCountry] : undefined;
  const local = wanted ? rates.find((r) => r.currency === wanted) : undefined;
  return {
    rate: local ?? usd,
    usd,
    localUnavailable: Boolean(wanted && wanted !== 'USD' && !local),
  };
}

// ---------------------------------------------------------------------------------------------
// Balances

export interface DocBalances {
  /** Ledger total per pool (what has been granted minus redeemed, refunded or expired). */
  ledger: Record<DocPool, number>;
  /** Held for operations in progress. */
  reserved: Record<DocPool, number>;
  /** Spendable now, per pool. */
  available: Record<DocPool, number>;
  totalAvailable: number;
  totalReserved: number;
  /** End of the current subscription allowance, when one is active. */
  subscriptionPeriodEnd: Date | null;
  /**
   * Credits owed after a payment dispute took back credits that were already used. While anything
   * is owed, credit services are paused; the next purchase pays it back first.
   */
  owed: number;
}

const zeroPools = (): Record<DocPool, number> => ({
  subscription: 0,
  promotional: 0,
  purchased: 0,
  legacy: 0,
});

export async function docBalances(tx: Tx, workspaceId: string): Promise<DocBalances> {
  const rows = (await tx.execute(sql`
    select pool::text as pool, coalesce(sum(delta), 0)::int as n
    from document_credit_ledger where workspace_id = ${workspaceId}::uuid group by pool`)) as unknown as {
    pool: DocPool;
    n: number;
  }[];
  const holds = (await tx.execute(sql`
    select key as pool, coalesce(sum(value::int), 0)::int as n
    from document_credit_holds, jsonb_each_text(plan)
    where workspace_id = ${workspaceId}::uuid and status = 'reserved' group by key`)) as unknown as {
    pool: DocPool;
    n: number;
  }[];
  const [sub] = (await tx.execute(sql`
    select period_end from document_credit_ledger
    where workspace_id = ${workspaceId}::uuid and pool = 'subscription' and entry_type = 'subscription_grant'
    order by seq desc limit 1`)) as unknown as { period_end: Date | string | null }[];
  const subEnd = sub?.period_end ? new Date(sub.period_end) : null;
  const ledger = zeroPools();
  const reserved = zeroPools();
  for (const r of rows) if (r.pool in ledger) ledger[r.pool] = r.n;
  for (const h of holds) if (h.pool in reserved) reserved[h.pool] = h.n;
  const available = zeroPools();
  for (const p of DOC_POOLS) available[p] = Math.max(0, ledger[p] - reserved[p]);
  // An allowance whose period has ended cannot be spent, even before its expiry is written.
  const subActive = Boolean(subEnd && subEnd.getTime() > Date.now());
  if (!subActive) available.subscription = 0;
  const owed = Math.max(0, -ledger.purchased);
  if (owed > 0) for (const p of DOC_POOLS) available[p] = 0;
  return {
    ledger,
    reserved,
    available,
    totalAvailable: DOC_POOLS.reduce((s, p) => s + available[p], 0),
    totalReserved: DOC_POOLS.reduce((s, p) => s + reserved[p], 0),
    subscriptionPeriodEnd: subActive ? subEnd : null,
    owed,
  };
}

/** Writes the expiry of an allowance whose billing period has ended. Billing system only. */
export async function expireEndedAllowance(tx: Tx, workspaceId: string) {
  const b = await docBalances(tx, workspaceId);
  if (b.subscriptionPeriodEnd) return;
  const left = b.ledger.subscription - b.reserved.subscription;
  if (left <= 0) return;
  const [last] = (await tx.execute(sql`
    select id from document_credit_ledger where workspace_id = ${workspaceId}::uuid
      and pool = 'subscription' and entry_type = 'subscription_grant' order by seq desc limit 1`)) as unknown as {
    id: string;
  }[];
  if (!last) return;
  await insertLedger(tx, {
    workspaceId,
    pool: 'subscription',
    delta: -left,
    entryType: 'expiration',
    key: `docexpire:${last.id}`,
    note: 'Monthly allowance ended with the billing period',
  });
}

export interface LedgerInsert {
  workspaceId: string;
  pool: DocPool;
  delta: number;
  entryType:
    | 'purchase'
    | 'subscription_grant'
    | 'redemption'
    | 'refund_adjustment'
    | 'dispute_adjustment'
    | 'dispute_reinstated'
    | 'refund_cancelled'
    | 'promotional_grant'
    | 'expiration'
    | 'correction';
  key: string;
  userId?: string | null;
  service?: string | null;
  paymentId?: string | null;
  holdId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  periodEnd?: Date | null;
  note?: string | null;
  priceVersionId?: string | null;
}

/** Appends one ledger entry; a repeated idempotency key is a no-op. Returns whether it was new. */
export async function insertLedger(tx: Tx, e: LedgerInsert): Promise<boolean> {
  if (e.delta === 0) return false;
  const rows = await tx
    .insert(schema.documentCreditLedger)
    .values({
      workspaceId: e.workspaceId,
      pool: e.pool,
      delta: e.delta,
      entryType: e.entryType,
      idempotencyKey: e.key,
      userId: e.userId ?? null,
      service: e.service ?? null,
      paymentId: e.paymentId ?? null,
      holdId: e.holdId ?? null,
      referenceType: e.referenceType ?? null,
      referenceId: e.referenceId ?? null,
      periodEnd: e.periodEnd ?? null,
      note: e.note ?? null,
      priceVersionId: e.priceVersionId ?? null,
    })
    .onConflictDoNothing({ target: schema.documentCreditLedger.idempotencyKey })
    .returning({ id: schema.documentCreditLedger.id });
  return rows.length > 0;
}

// ---------------------------------------------------------------------------------------------
// Allocations

export type AllocType = 'fixed' | 'monthly' | 'shared' | 'none';

export interface MemberAllocation {
  type: AllocType;
  limit: number | null;
  /** Spent or held against the limit in the current allocation period. */
  used: number;
  remaining: number | null;
  periodStart: Date;
  /** True when no row exists and the workspace default applies. */
  isDefault: boolean;
}

function monthStart(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/** The start of the window a member's usage is counted in. */
export function allocationWindow(type: AllocType, periodStart: Date, now = new Date()): Date {
  if (type !== 'monthly') return periodStart;
  const m = monthStart(now);
  return periodStart > m ? periodStart : m;
}

async function memberUsed(tx: Tx, workspaceId: string, userId: string, since: Date) {
  const [r] = (await tx.execute(sql`
    select coalesce(sum(amount), 0)::int as n from document_credit_holds
    where workspace_id = ${workspaceId}::uuid and user_id = ${userId}
      and status in ('reserved', 'consumed') and created_at >= ${since.toISOString()}::timestamptz`)) as unknown as {
    n: number;
  }[];
  return r?.n ?? 0;
}

export async function profileRow(tx: Tx, workspaceId: string) {
  const [p] = await tx
    .select()
    .from(schema.billingProfiles)
    .where(eq(schema.billingProfiles.workspaceId, workspaceId));
  return p ?? null;
}

export async function memberAllocation(
  tx: Tx,
  workspaceId: string,
  userId: string,
  memberDefault: 'shared' | 'none' = 'shared',
): Promise<MemberAllocation> {
  const [a] = await tx
    .select()
    .from(schema.creditAllocations)
    .where(
      and(
        eq(schema.creditAllocations.workspaceId, workspaceId),
        eq(schema.creditAllocations.userId, userId),
      ),
    );
  const type = (a?.allocType ?? memberDefault) as AllocType;
  const periodStart = a?.periodStart ?? new Date(0);
  const used = await memberUsed(tx, workspaceId, userId, allocationWindow(type, periodStart));
  const limit = a?.limitCredits ?? null;
  return {
    type,
    limit,
    used,
    remaining: limit === null ? null : Math.max(0, limit - used),
    periodStart,
    isDefault: !a,
  };
}

/** Remaining limits of fixed and monthly allocations held for other members ("reserved" mode). */
async function reservedForOthers(tx: Tx, workspaceId: string, exceptUser: string | null) {
  const rows = await tx
    .select()
    .from(schema.creditAllocations)
    .where(eq(schema.creditAllocations.workspaceId, workspaceId));
  let total = 0;
  for (const a of rows) {
    if (a.userId === exceptUser) continue;
    if (a.allocType !== 'fixed' && a.allocType !== 'monthly') continue;
    const used = await memberUsed(
      tx,
      workspaceId,
      a.userId,
      allocationWindow(a.allocType as AllocType, a.periodStart),
    );
    total += Math.max(0, (a.limitCredits ?? 0) - used);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------
// Reserve, redeem, release

export const reserveInput = z.object({
  service: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9:_-]+$/),
  credits: z.number().int().positive().max(1_000_000),
  referenceType: z.string().max(40).nullish(),
  referenceId: z.string().max(120).nullish(),
  idempotencyKey: z.string().min(8).max(200),
  /** The service price version and usage the amount was quoted from (recorded on the hold). */
  priceVersionId: z.string().uuid().nullish(),
  units: z.record(z.string(), z.number()).nullish(),
});
export type ReserveInput = z.infer<typeof reserveInput>;

export interface Reservation {
  holdId: string;
  plan: Record<string, number>;
  status: 'reserved' | 'consumed' | 'released';
  /** Available after this reservation. */
  availableAfter: number;
}

/**
 * Sets credits aside for one operation. Safe to repeat with the same idempotency key (returns the
 * same hold). Fails, charging nothing, when the balance or the member's allocation is too small.
 */
export async function reserveDocumentCredits(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: ReserveInput,
): Promise<Reservation> {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const input = reserveInput.parse(raw);
  const access = await withActor(db, actor, (tx) => billingAccess(tx, workspaceId));
  if (!access.spend)
    throw new AppError('forbidden', 'Your role does not allow using this workspace’s credits.');
  const key = `${workspaceId}:${actor.userId}:${input.idempotencyKey}`;
  return withBillingSystem(db, async (tx) => {
    await lockDocCredits(tx, workspaceId);
    const [existing] = await tx
      .select()
      .from(schema.documentCreditHolds)
      .where(eq(schema.documentCreditHolds.idempotencyKey, key));
    if (existing) {
      const b = await docBalances(tx, workspaceId);
      return {
        holdId: existing.id,
        plan: existing.plan,
        status: existing.status as Reservation['status'],
        availableAfter: b.totalAvailable,
      };
    }
    await expireEndedAllowance(tx, workspaceId);
    const settings = await getCreditSettings(tx);
    const profile = await profileRow(tx, workspaceId);
    const alloc = await memberAllocation(
      tx,
      workspaceId,
      actor.userId,
      (profile?.memberDefault as 'shared' | 'none') ?? 'shared',
    );
    if (alloc.type === 'none')
      throw new AppError(
        'forbidden',
        'You do not have access to spend this organization’s credits. Ask a billing administrator.',
      );
    if (alloc.remaining !== null && input.credits > alloc.remaining)
      throw new AppError(
        'conflict',
        `This needs ${input.credits.toLocaleString('en-US')} credits but your allocation has ${alloc.remaining.toLocaleString('en-US')} left. Ask a billing administrator to raise it.`,
      );
    const b = await docBalances(tx, workspaceId);
    if (b.owed > 0)
      throw new AppError(
        'conflict',
        `Credit services are paused: a payment was reversed after ${b.owed.toLocaleString('en-US')} of its credits were used. Your next credit purchase settles this first.`,
      );
    let spendable = b.totalAvailable;
    // Reserved mode: other members' unspent fixed allocations are set aside for them.
    if (profile?.allocationMode === 'reserved' && alloc.limit === null)
      spendable -= await reservedForOthers(tx, workspaceId, actor.userId);
    if (input.credits > spendable)
      throw new AppError(
        'conflict',
        `Not enough Document Credits: this needs ${input.credits.toLocaleString('en-US')} and ${Math.max(0, spendable).toLocaleString('en-US')} are available.`,
      );
    const plan = planRedemption(b.available, input.credits, settings.redemptionOrder);
    if (!plan)
      throw new AppError(
        'conflict',
        'Not enough eligible Document Credits for this service. No credits were used.',
      );
    const [hold] = await tx
      .insert(schema.documentCreditHolds)
      .values({
        workspaceId,
        userId: actor.userId,
        service: input.service,
        referenceType: input.referenceType ?? null,
        referenceId: input.referenceId ?? null,
        amount: input.credits,
        plan,
        idempotencyKey: key,
        priceVersionId: input.priceVersionId ?? null,
        units: input.units ?? null,
      })
      .returning();
    return {
      holdId: hold!.id,
      plan,
      status: 'reserved',
      availableAfter: b.totalAvailable - input.credits,
    };
  });
}

/** Turns a reservation into a redemption, once. Called when the operation succeeded. */
export async function redeemDocumentCredits(db: Database, holdId: string) {
  if (!uuid.safeParse(holdId).success) throw new AppError('not_found', 'Reservation not found');
  return withBillingSystem(db, async (tx) => {
    const [h] = await tx
      .select()
      .from(schema.documentCreditHolds)
      .where(eq(schema.documentCreditHolds.id, holdId))
      .for('update');
    if (!h) throw new AppError('not_found', 'Reservation not found');
    if (h.status === 'consumed') return { status: 'consumed' as const, credits: h.amount };
    if (h.status === 'released')
      throw new AppError('conflict', 'This reservation was released and cannot be charged.');
    await lockDocCredits(tx, h.workspaceId);
    for (const [pool, n] of Object.entries(h.plan))
      await insertLedger(tx, {
        workspaceId: h.workspaceId,
        pool: pool as DocPool,
        delta: -n,
        entryType: 'redemption',
        key: `redeem:${h.id}:${pool}`,
        userId: h.userId,
        service: h.service,
        holdId: h.id,
        referenceType: h.referenceType,
        referenceId: h.referenceId,
        priceVersionId: h.priceVersionId,
      });
    await tx
      .update(schema.documentCreditHolds)
      .set({ status: 'consumed', settledAt: new Date() })
      .where(eq(schema.documentCreditHolds.id, h.id));
    return { status: 'consumed' as const, credits: h.amount };
  });
}

/** Gives reserved credits back (the operation failed or was cancelled). Never undoes a redemption. */
export async function releaseDocumentCredits(db: Database, holdId: string) {
  if (!uuid.safeParse(holdId).success) throw new AppError('not_found', 'Reservation not found');
  return withBillingSystem(db, async (tx) => {
    const [h] = await tx
      .update(schema.documentCreditHolds)
      .set({ status: 'released', settledAt: new Date() })
      .where(
        and(
          eq(schema.documentCreditHolds.id, holdId),
          eq(schema.documentCreditHolds.status, 'reserved'),
        ),
      )
      .returning();
    if (h) return { status: 'released' as const };
    const [cur] = await tx
      .select({ status: schema.documentCreditHolds.status })
      .from(schema.documentCreditHolds)
      .where(eq(schema.documentCreditHolds.id, holdId));
    if (!cur) throw new AppError('not_found', 'Reservation not found');
    return { status: cur.status as 'consumed' | 'released' };
  });
}

// ---------------------------------------------------------------------------------------------
// Fulfillment from verified Stripe facts (called by billing.ts inside the billing system)

export async function grantPurchasedCredits(
  tx: Tx,
  p: typeof schema.payments.$inferSelect,
): Promise<boolean> {
  if (p.kind !== 'document_credits' || p.documentCredits <= 0) return false;
  await lockDocCredits(tx, p.workspaceId);
  return insertLedger(tx, {
    workspaceId: p.workspaceId,
    pool: 'purchased',
    delta: p.documentCredits,
    entryType: 'purchase',
    key: `docpurchase:${p.id}`,
    userId: p.createdBy,
    paymentId: p.id,
    note: p.description,
  });
}

/**
 * A refund or dispute of a credit purchase: removes up to the credits it bought that are still
 * unused. Credits already spent are not clawed back here; the shortfall is recorded for review.
 */
export async function reversePurchasedCredits(
  tx: Tx,
  p: typeof schema.payments.$inferSelect,
  target: number,
  key: string,
  note: string,
  dispute?: { id: string },
): Promise<{ reversed: number; shortfall: number }> {
  await lockDocCredits(tx, p.workspaceId);
  const [{ done } = { done: 0 }] = (await tx.execute(sql`
    select coalesce(-sum(delta), 0)::int as done from document_credit_ledger
    where payment_id = ${p.id}::uuid
      and entry_type in ('refund_adjustment', 'dispute_adjustment', 'refund_cancelled')`)) as unknown as {
    done: number;
  }[];
  const b = await docBalances(tx, p.workspaceId);
  const want = Math.max(0, target - done);
  const n = Math.min(want, b.available.purchased);
  const shortfall = want - n;
  if (n > 0)
    await insertLedger(tx, {
      workspaceId: p.workspaceId,
      pool: 'purchased',
      delta: -n,
      entryType: 'refund_adjustment',
      key,
      paymentId: p.id,
      note:
        shortfall > 0
          ? `${note}. ${shortfall.toLocaleString('en-US')} credits were already used.`
          : note,
    });
  // Refund policy: a refund only ever returns unused credits, so nothing is owed after one. A
  // dispute (chargeback) also takes back credits already used: the balance goes below zero by
  // that amount and credit services pause until a purchase pays it back.
  if (dispute && shortfall > 0)
    await insertLedger(tx, {
      workspaceId: p.workspaceId,
      pool: 'purchased',
      delta: -shortfall,
      entryType: 'dispute_adjustment',
      key: `docdebt:${p.id}:${dispute.id}`,
      paymentId: p.id,
      note: `Disputed payment: ${shortfall.toLocaleString('en-US')} credits already used are owed`,
    });
  return { reversed: n, shortfall };
}

/** A dispute the business won: every credit the dispute took back is returned. Idempotent. */
export async function reinstateDisputedCredits(
  tx: Tx,
  p: typeof schema.payments.$inferSelect,
  disputeId: string,
): Promise<number> {
  await lockDocCredits(tx, p.workspaceId);
  const [{ taken } = { taken: 0 }] = (await tx.execute(sql`
    select coalesce(-sum(delta), 0)::int as taken from document_credit_ledger
    where payment_id = ${p.id}::uuid
      and (idempotency_key like ${`docreversal:${p.id}:dispute:${disputeId}%`}
        or idempotency_key = ${`docdebt:${p.id}:${disputeId}`})`)) as unknown as {
    taken: number;
  }[];
  if (taken <= 0) return 0;
  await insertLedger(tx, {
    workspaceId: p.workspaceId,
    pool: 'purchased',
    delta: taken,
    entryType: 'dispute_reinstated',
    key: `docdispute-won:${p.id}:${disputeId}`,
    paymentId: p.id,
    note: 'Dispute closed in our favour: credits restored',
  });
  return taken;
}

/** Self-service refunds: unused purchased credits, within this many days of the purchase. */
export const CREDIT_REFUND_WINDOW_DAYS = 14;

export interface RefundableCreditPurchase {
  paymentId: string;
  paidAt: Date;
  credits: number;
  amountMinor: number;
  currency: string;
  /** Unused credits from this purchase that can be refunded now. */
  refundableCredits: number;
  refundableMinor: number;
  refundUntil: Date;
}

/**
 * Credit purchases still inside the refund window, with what each could refund now. Credits are
 * spent oldest purchase first in this calculation, so the newest purchases keep their unused
 * credits; plan and promotional credits are never refundable.
 */
export async function refundableCreditPurchases(
  tx: Tx,
  workspaceId: string,
): Promise<RefundableCreditPurchase[]> {
  const since = new Date(Date.now() - CREDIT_REFUND_WINDOW_DAYS * 86_400_000);
  const rows = (await tx.execute(sql`
    select p.id, p.paid_at, p.document_credits as credits, p.amount_cents, p.amount_refunded_cents, p.currency,
      coalesce((select -sum(l.delta) from document_credit_ledger l where l.payment_id = p.id
        and l.entry_type in ('refund_adjustment', 'dispute_adjustment', 'refund_cancelled')), 0)::int as reversed
    from payments p
    where p.workspace_id = ${workspaceId}::uuid and p.kind = 'document_credits'
      and p.status in ('paid', 'partially_refunded') and p.paid_at >= ${since.toISOString()}::timestamptz
      and p.document_credits > 0 and p.stripe_payment_intent_id is not null
    order by p.paid_at desc`)) as unknown as {
    id: string;
    paid_at: string | Date;
    credits: number;
    amount_cents: number;
    amount_refunded_cents: number;
    currency: string;
    reversed: number;
  }[];
  const b = await docBalances(tx, workspaceId);
  let unused = b.owed > 0 ? 0 : b.available.purchased;
  return rows.map((r) => {
    const left = Math.max(0, r.credits - r.reversed);
    const n = Math.min(left, unused);
    unused -= n;
    const per = r.amount_cents / Math.max(1, r.credits);
    const paidAt = new Date(r.paid_at);
    return {
      paymentId: r.id,
      paidAt,
      credits: r.credits,
      amountMinor: r.amount_cents,
      currency: r.currency,
      refundableCredits: n,
      refundableMinor: Math.min(r.amount_cents - r.amount_refunded_cents, Math.round(n * per)),
      refundUntil: new Date(paidAt.getTime() + CREDIT_REFUND_WINDOW_DAYS * 86_400_000),
    };
  });
}

/**
 * Grants a plan's monthly Document Credits from a paid subscription invoice. The allowance comes
 * from the founder-approved plan allowances; with none set, nothing is granted. Idempotent per
 * invoice. A new period first expires what is left of the previous allowance.
 */
export async function grantSubscriptionAllowance(
  tx: Tx,
  f: {
    workspaceId: string;
    invoiceId: string;
    planCode: string;
    planName: string;
    billingReason: string | null;
    periodStart?: Date | null;
    periodEnd: Date | null;
  },
) {
  const settings = await getCreditSettings(tx);
  // Allowances were set for a particular credit rate. After a rate change they pause until the
  // founder confirms them (or new amounts) for the new rate; nothing is recalculated silently.
  if (!(await approvedForCurrentRate(tx, 'allowances'))) return 0;
  const monthly = settings.planAllowances[f.planCode] ?? 0;
  // Allowances are monthly. An annual invoice grants twelve months at once, valid for that year.
  const months =
    f.periodStart && f.periodEnd
      ? Math.max(
          1,
          Math.round((f.periodEnd.getTime() - f.periodStart.getTime()) / (30.44 * 86_400_000)),
        )
      : 1;
  const allowance = monthly * months;
  if (!allowance || !f.periodEnd) return 0;
  await lockDocCredits(tx, f.workspaceId);
  const key = `docsub:${f.invoiceId}`;
  if (f.billingReason === 'subscription_create' || f.billingReason === 'subscription_cycle') {
    const b = await docBalances(tx, f.workspaceId);
    const left = b.ledger.subscription - b.reserved.subscription;
    if (left > 0)
      await insertLedger(tx, {
        workspaceId: f.workspaceId,
        pool: 'subscription',
        delta: -left,
        entryType: 'expiration',
        key: `docexpire:${f.invoiceId}`,
        note: 'Previous monthly allowance ended',
      });
    await insertLedger(tx, {
      workspaceId: f.workspaceId,
      pool: 'subscription',
      delta: allowance,
      entryType: 'subscription_grant',
      key,
      periodEnd: f.periodEnd,
      referenceType: 'stripe_invoice',
      referenceId: f.invoiceId,
      note: `${f.planName}: ${allowance.toLocaleString('en-US')} Document Credits for this billing period`,
    });
    return allowance;
  }
  if (f.billingReason === 'subscription_update') {
    const [{ granted } = { granted: 0 }] = (await tx.execute(sql`
      select coalesce(sum(delta), 0)::int as granted from document_credit_ledger
      where workspace_id = ${f.workspaceId}::uuid and entry_type = 'subscription_grant'
        and period_end >= ${new Date(f.periodEnd.getTime() - 86_400_000).toISOString()}::timestamptz`)) as unknown as {
      granted: number;
    }[];
    const top = Math.max(0, allowance - granted);
    await insertLedger(tx, {
      workspaceId: f.workspaceId,
      pool: 'subscription',
      delta: top,
      entryType: 'subscription_grant',
      key,
      periodEnd: f.periodEnd,
      referenceType: 'stripe_invoice',
      referenceId: f.invoiceId,
      note: `Upgraded to ${f.planName}: allowance topped up for this billing period`,
    });
    return top;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Allocation management

export const allocationInput = z.object({
  userId: z.string().min(1).max(120),
  type: z.enum(['fixed', 'monthly', 'shared', 'none']),
  limit: z.number().int().min(0).max(10_000_000).nullish(),
  reset: z.boolean().optional(),
});
export type AllocationInput = z.infer<typeof allocationInput>;

async function activeMember(tx: Tx, workspaceId: string, userId: string) {
  const [m] = await tx
    .select({ id: schema.workspaceMemberships.id })
    .from(schema.workspaceMemberships)
    .where(
      and(
        eq(schema.workspaceMemberships.workspaceId, workspaceId),
        eq(schema.workspaceMemberships.userId, userId),
        eq(schema.workspaceMemberships.status, 'active'),
      ),
    );
  return Boolean(m);
}

/**
 * Sets one member's allocation. Validates against what they have already used, and in reserved
 * mode against the organization balance. Records the change; never creates or moves credits.
 */
export async function setCreditAllocation(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: AllocationInput,
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const input = allocationInput.parse(raw);
  const limited = input.type === 'fixed' || input.type === 'monthly';
  if (limited && (input.limit === null || input.limit === undefined))
    throw new AppError('invalid', 'Enter a credit limit.');
  const snapshot = await withBillingSystem(db, async (tx) => {
    const b = await docBalances(tx, workspaceId);
    const profile = await profileRow(tx, workspaceId);
    const others = await reservedForOthers(tx, workspaceId, input.userId);
    return { available: b.totalAvailable, mode: profile?.allocationMode ?? 'caps', others };
  });
  return withActor(db, actor, async (tx) => {
    if (!(await permitted(tx, workspaceId, 'billing.manage')))
      throw new AppError('forbidden', 'Only billing administrators can change allocations.');
    if (!(await activeMember(tx, workspaceId, input.userId)))
      throw new AppError('not_found', 'That person is not an active member of this organization.');
    const [before] = await tx
      .select()
      .from(schema.creditAllocations)
      .where(
        and(
          eq(schema.creditAllocations.workspaceId, workspaceId),
          eq(schema.creditAllocations.userId, input.userId),
        ),
      );
    const periodStart = input.reset || !before ? new Date() : before.periodStart;
    // Used so far in the window this allocation will count from.
    const used = limited
      ? await (async () => {
          const [r] = (await tx.execute(sql`
            select coalesce(sum(amount), 0)::int as n from document_credit_holds
            where workspace_id = ${workspaceId}::uuid and user_id = ${input.userId}
              and status in ('reserved', 'consumed')
              and created_at >= ${allocationWindow(input.type, periodStart).toISOString()}::timestamptz`)) as unknown as {
            n: number;
          }[];
          return r?.n ?? 0;
        })()
      : 0;
    const limit = limited ? input.limit! : null;
    if (limit !== null && limit < used)
      throw new AppError(
        'invalid',
        `This member has already used ${used.toLocaleString('en-US')} credits in this period, so the limit cannot be lower than that. Reset their allowance first if a new period has started.`,
      );
    if (limit !== null && snapshot.mode === 'reserved') {
      const need = snapshot.others + (limit - used);
      if (need > snapshot.available)
        throw new AppError(
          'invalid',
          `Reserved allocations would total ${need.toLocaleString('en-US')} credits but the organization has ${snapshot.available.toLocaleString('en-US')} available. Buy credits or lower the limit.`,
        );
    }
    const row = {
      workspaceId,
      userId: input.userId,
      allocType: input.type,
      limitCredits: limit,
      periodStart,
      updatedBy: actor.userId,
      updatedAt: new Date(),
    };
    await tx
      .insert(schema.creditAllocations)
      .values(row)
      .onConflictDoUpdate({
        target: [schema.creditAllocations.workspaceId, schema.creditAllocations.userId],
        set: row,
      });
    await tx.insert(schema.creditAllocationEvents).values({
      workspaceId,
      userId: input.userId,
      action: input.reset ? 'reset' : before ? 'update' : 'create',
      before: before ? { type: before.allocType, limit: before.limitCredits } : null,
      after: { type: input.type, limit },
      actorUserId: actor.userId,
    });
    return { type: input.type, limit, used };
  });
}

/** Removes a member's allocation; they return to the organization default. History is kept. */
export async function removeCreditAllocation(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  userId: string,
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    if (!(await permitted(tx, workspaceId, 'billing.manage')))
      throw new AppError('forbidden', 'Only billing administrators can change allocations.');
    const [before] = await tx
      .delete(schema.creditAllocations)
      .where(
        and(
          eq(schema.creditAllocations.workspaceId, workspaceId),
          eq(schema.creditAllocations.userId, userId),
        ),
      )
      .returning();
    if (!before) return { removed: false };
    await tx.insert(schema.creditAllocationEvents).values({
      workspaceId,
      userId,
      action: 'remove',
      before: { type: before.allocType, limit: before.limitCredits },
      after: null,
      actorUserId: actor.userId,
    });
    return { removed: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Billing profile

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullish();
export const billingProfileInput = z.object({
  accountType: z.enum(['individual', 'organization']).nullish(),
  billingName: optText(160),
  billingEmail: z
    .string()
    .trim()
    .max(254)
    .transform((v) => v || null)
    .refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email')
    .nullish(),
  addressLine1: optText(200),
  addressLine2: optText(200),
  city: optText(120),
  region: optText(120),
  postalCode: optText(32),
  taxId: optText(64),
  receiptRecipients: z.array(z.string().trim().email()).max(10).optional(),
  notifySubscription: z.boolean().optional(),
  notifyReceipts: z.boolean().optional(),
  allocationMode: z.enum(['caps', 'reserved']).optional(),
  memberDefault: z.enum(['shared', 'none']).optional(),
});
export type BillingProfileInput = z.input<typeof billingProfileInput>;

export async function saveBillingProfile(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: BillingProfileInput,
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const input = billingProfileInput.parse(raw);
  return withActor(db, actor, async (tx) => {
    if (!(await permitted(tx, workspaceId, 'billing.manage')))
      throw new AppError('forbidden', 'Only billing administrators can change billing settings.');
    const set = Object.fromEntries(
      Object.entries(input).filter(([, v]) => v !== undefined),
    ) as Partial<typeof schema.billingProfiles.$inferInsert>;
    await tx
      .insert(schema.billingProfiles)
      .values({ workspaceId, ...set, updatedBy: actor.userId })
      .onConflictDoUpdate({
        target: schema.billingProfiles.workspaceId,
        set: { ...set, updatedBy: actor.userId, updatedAt: new Date() },
      });
  });
}

export async function getBillingProfile(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) return null;
  return withActor(db, actor, (tx) => profileRow(tx, workspaceId));
}

/** Recent allocation changes, newest first, for billing readers. */
export async function listAllocationEvents(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  limit = 20,
) {
  return withActor(db, actor, async (tx) =>
    tx
      .select()
      .from(schema.creditAllocationEvents)
      .where(eq(schema.creditAllocationEvents.workspaceId, workspaceId))
      .orderBy(desc(schema.creditAllocationEvents.createdAt))
      .limit(limit),
  );
}
