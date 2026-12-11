import { z } from 'zod';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { schema, withActor, type ActorContext, type Database, type Tx } from '@st/db';
import { AppError } from './errors';
import { getConfigValue } from './config';
import { toMinorUnits } from './currency';
import { approvePrice, publishPrice, submitPriceForApproval, type PriceVersion } from './pricing';

/**
 * Founder Admin pricing: the editable price workbook, one-step approve-and-release, market
 * status changes and the pricing history. Every write goes through the same price-version
 * rules (drafts only are editable; releasing writes an approval and a publish to the history).
 */

const uuid = z.string().uuid();

async function requireStaff(tx: Tx) {
  const [r] = (await tx.execute(sql`select st_pricing_staff() as ok`)) as unknown as {
    ok: boolean;
  }[];
  if (!r?.ok) throw new AppError('forbidden', 'Only staff who manage settings can change prices.');
}

/** The products shown as workbook columns, in order. */
export const WORKBOOK_PRODUCTS = [
  { code: 'single_request', label: 'Per request' },
  { code: 'bundle_5', label: '5 credits' },
  { code: 'bundle_10', label: '10 credits' },
  { code: 'bundle_25', label: '25 credits' },
  { code: 'bundle_100', label: '100 credits' },
  { code: 'plan:starter:month', label: 'Starter / month' },
  { code: 'plan:business:month', label: 'Business / month' },
  { code: 'plan:team:month', label: 'Team / month' },
  { code: 'studio_design', label: 'Studio design' },
] as const;

export interface WorkbookCell {
  active: PriceVersion | null;
  /** A draft or a price waiting for approval or its start time. */
  pending: PriceVersion | null;
}

export interface WorkbookRow {
  countryCode: string;
  name: string;
  currency: string;
  status: typeof schema.pricingMarkets.$inferSelect.status;
  readiness: string;
  cells: Record<string, WorkbookCell>;
}

/**
 * The whole price workbook: one row per market (the U.S. row holds the global USD prices),
 * with the live price and any pending change for each product.
 */
export async function getPricingWorkbook(db: Database, actor: ActorContext) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const markets = await tx.select().from(schema.pricingMarkets);
    const versions = await tx
      .select()
      .from(schema.priceVersions)
      .where(
        inArray(schema.priceVersions.status, ['draft', 'pending_approval', 'scheduled', 'active']),
      )
      .orderBy(desc(schema.priceVersions.createdAt));
    const keyOf = (v: PriceVersion) =>
      v.scope === 'global' && v.currency === 'USD'
        ? 'US'
        : v.scope === 'country'
          ? v.countryCode!
          : null;
    const cells = new Map<string, Record<string, WorkbookCell>>();
    for (const v of versions) {
      const k = keyOf(v);
      if (!k) continue;
      const row = cells.get(k) ?? {};
      const cell = (row[v.productCode] ??= { active: null, pending: null });
      if (v.status === 'active') cell.active ??= v;
      else cell.pending ??= v;
      cells.set(k, row);
    }
    const rows: WorkbookRow[] = markets
      .map((m) => ({
        countryCode: m.countryCode,
        name: m.name,
        currency: m.countryCode === 'US' ? 'USD' : m.currency,
        status: m.status,
        readiness: m.priceBookReadiness,
        cells: cells.get(m.countryCode) ?? {},
      }))
      .sort((a, b) =>
        a.countryCode === 'US' ? -1 : b.countryCode === 'US' ? 1 : a.name.localeCompare(b.name),
      );
    const pendingCount = versions.filter((v) => v.status !== 'active').length;
    return { rows, products: WORKBOOK_PRODUCTS, pendingCount };
  });
}

const editInput = z.object({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  productCode: z.string().min(3).max(40),
  amount: z.number().nonnegative(),
  overage: z.number().nonnegative().nullish(),
  includedRequests: z.number().int().positive().max(100000).nullish(),
  reason: z.string().trim().min(3, 'Give a reason for the change').max(500),
});

/**
 * Sets a price in the workbook. Creates a draft, or updates the existing draft for that cell.
 * The U.S. row edits the global USD price. Nothing reaches customers until it is released.
 */
export async function setWorkbookPrice(
  db: Database,
  actor: ActorContext,
  raw: z.input<typeof editInput>,
) {
  const input = editInput.parse(raw);
  if (!WORKBOOK_PRODUCTS.some((p) => p.code === input.productCode))
    throw new AppError('invalid', 'Unknown product');
  const plan = input.productCode.startsWith('plan:');
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const us = input.countryCode === 'US';
    const [market] = await tx
      .select()
      .from(schema.pricingMarkets)
      .where(eq(schema.pricingMarkets.countryCode, input.countryCode));
    if (!market) throw new AppError('not_found', 'Market not found');
    const currency = us ? 'USD' : market.currency;
    let unitAmount: number;
    let overageAmount: number | null = null;
    try {
      unitAmount = toMinorUnits(input.amount, currency);
      if (plan) overageAmount = toMinorUnits(input.overage ?? 0, currency);
    } catch (err) {
      throw new AppError('invalid', (err as Error).message);
    }
    const keyConds = [
      eq(schema.priceVersions.productCode, input.productCode),
      eq(schema.priceVersions.currency, currency),
      us
        ? eq(schema.priceVersions.scope, 'global')
        : and(
            eq(schema.priceVersions.scope, 'country'),
            eq(schema.priceVersions.countryCode, input.countryCode),
          ),
    ];
    const existing = await tx
      .select()
      .from(schema.priceVersions)
      .where(and(...keyConds, ne(schema.priceVersions.status, 'superseded')))
      .orderBy(desc(schema.priceVersions.createdAt));
    if (existing.some((v) => v.status === 'pending_approval' || v.status === 'scheduled'))
      throw new AppError(
        'conflict',
        'A change to this price is already waiting. Release or withdraw it first.',
      );
    const active = existing.find((v) => v.status === 'active');
    const credits = /^bundle_(\d+)$/.exec(input.productCode)?.[1];
    const includedRequests = plan
      ? (input.includedRequests ?? active?.includedRequests ?? null)
      : null;
    if (plan && !includedRequests)
      throw new AppError('invalid', 'Plans need a monthly request allowance.');
    const values = {
      unitAmount,
      overageAmount,
      includedRequests,
      credits: credits ? Number(credits) : input.productCode === 'single_request' ? 1 : null,
      reason: input.reason,
      updatedAt: new Date(),
    };
    const draft = existing.find((v) => v.status === 'draft');
    let row: PriceVersion;
    if (draft) {
      [row] = (await tx
        .update(schema.priceVersions)
        .set(values)
        .where(eq(schema.priceVersions.id, draft.id))
        .returning()) as [PriceVersion];
    } else {
      [row] = (await tx
        .insert(schema.priceVersions)
        .values({
          productCode: input.productCode,
          scope: us ? 'global' : 'country',
          countryCode: us ? null : input.countryCode,
          currency,
          billingInterval: plan ? 'month' : null,
          status: 'draft',
          createdBy: actor.userId,
          ...values,
        })
        .returning()) as [PriceVersion];
    }
    await tx.insert(schema.pricingAuditEvents).values({
      actorUserId: actor.userId,
      action: draft ? 'pricing.draft_updated' : 'pricing.draft_created',
      priceVersionId: row.id,
      productCode: row.productCode,
      countryCode: row.countryCode,
      currency: row.currency,
      previousAmount: draft?.unitAmount ?? active?.unitAmount ?? null,
      newAmount: row.unitAmount,
      reason: input.reason,
    });
    return row;
  });
}

/**
 * Approves and releases prices in one step (the founder's sign-off). Drafts are submitted,
 * approved and published; anything already approved is published. With two-person approval
 * switched on, approval by the same person is refused, as with the single-price flow.
 * Country prices only reach customers once their market is open for checkout.
 */
export async function releasePrices(
  db: Database,
  actor: ActorContext,
  ids: string[],
  opts: { confirm: true },
) {
  if (opts.confirm !== true) throw new AppError('invalid', 'Confirm the release first.');
  const list = [...new Set(ids)].filter((id) => uuid.safeParse(id).success).slice(0, 5000);
  const released: string[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of list) {
    try {
      const [v] = await withActor(db, actor, (tx) =>
        tx.select().from(schema.priceVersions).where(eq(schema.priceVersions.id, id)),
      );
      if (!v) throw new AppError('not_found', 'Price not found');
      if (v.status === 'draft') await submitPriceForApproval(db, actor, id);
      if (v.status === 'draft' || (v.status === 'pending_approval' && !v.approvedBy))
        await approvePrice(db, actor, id);
      if (v.status === 'draft' || v.status === 'pending_approval')
        await publishPrice(db, actor, id, { confirm: true });
      released.push(id);
    } catch (err) {
      failed.push({ id, message: err instanceof Error ? err.message : 'Failed' });
    }
  }
  return { released: released.length, failed };
}

/** Withdraws a pending change: drafts are discarded, submitted prices archived. */
export async function withdrawPrices(
  db: Database,
  actor: ActorContext,
  ids: string[],
  reason: string,
) {
  const why = reason.trim().slice(0, 500) || 'Withdrawn from the price workbook';
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const rows = await tx
      .select()
      .from(schema.priceVersions)
      .where(
        and(
          inArray(
            schema.priceVersions.id,
            ids.filter((id) => uuid.safeParse(id).success),
          ),
          inArray(schema.priceVersions.status, ['draft', 'pending_approval', 'scheduled']),
        ),
      );
    for (const v of rows) {
      await tx.insert(schema.pricingAuditEvents).values({
        actorUserId: actor.userId,
        action: v.status === 'draft' ? 'pricing.draft_discarded' : 'pricing.archived',
        priceVersionId: v.id,
        productCode: v.productCode,
        countryCode: v.countryCode,
        currency: v.currency,
        newAmount: v.unitAmount,
        reason: why,
      });
      if (v.status === 'draft')
        await tx.delete(schema.priceVersions).where(eq(schema.priceVersions.id, v.id));
      else
        await tx
          .update(schema.priceVersions)
          .set({ status: 'archived', updatedAt: new Date() })
          .where(eq(schema.priceVersions.id, v.id));
    }
    return rows.length;
  });
}

const MARKET_STATUSES = [
  'draft',
  'pending_verification',
  'pricing_approved',
  'checkout_enabled',
  'restricted',
  'disabled',
] as const;
export type MarketStatusValue = (typeof MARKET_STATUSES)[number];

/**
 * Changes market status. Opening a non-dollar market for checkout needs local-currency checkout
 * switched on (app_config pricing.local_checkout), so a customer is never shown a local price
 * and then charged a different amount in dollars.
 */
export async function setMarketStatus(
  db: Database,
  actor: ActorContext,
  countryCodes: string[],
  status: MarketStatusValue,
  reason: string,
) {
  if (!MARKET_STATUSES.includes(status)) throw new AppError('invalid', 'Unknown status');
  const codes = countryCodes.filter((c) => /^[A-Z]{2}$/.test(c));
  const why = reason.trim();
  if (why.length < 3) throw new AppError('invalid', 'Give a reason for the change');
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const local = await getConfigValue<{ enabled?: boolean }>(
      tx as unknown as Database,
      'pricing.local_checkout',
      { enabled: false },
    );
    const markets = await tx
      .select()
      .from(schema.pricingMarkets)
      .where(inArray(schema.pricingMarkets.countryCode, codes));
    let changed = 0;
    const skipped: { countryCode: string; message: string }[] = [];
    for (const m of markets) {
      if (m.status === status) continue;
      if (m.countryCode === 'US' && status !== 'checkout_enabled') {
        skipped.push({ countryCode: 'US', message: 'The United States always stays open.' });
        continue;
      }
      if (status === 'checkout_enabled' && m.currency !== 'USD' && !local.enabled) {
        skipped.push({
          countryCode: m.countryCode,
          message: 'Local-currency checkout is not switched on yet.',
        });
        continue;
      }
      await tx
        .update(schema.pricingMarkets)
        .set({ status, updatedBy: actor.userId, updatedAt: new Date() })
        .where(eq(schema.pricingMarkets.countryCode, m.countryCode));
      await tx.insert(schema.pricingAuditEvents).values({
        actorUserId: actor.userId,
        action: 'market.status_changed',
        countryCode: m.countryCode,
        currency: m.currency,
        reason: why,
        details: { from: m.status, to: status },
      });
      changed++;
    }
    return { changed, skipped };
  });
}

/** The pricing history, newest first. */
export async function listPricingHistory(db: Database, actor: ActorContext, limit = 200) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    return tx
      .select({
        id: schema.pricingAuditEvents.id,
        action: schema.pricingAuditEvents.action,
        productCode: schema.pricingAuditEvents.productCode,
        countryCode: schema.pricingAuditEvents.countryCode,
        currency: schema.pricingAuditEvents.currency,
        previousAmount: schema.pricingAuditEvents.previousAmount,
        newAmount: schema.pricingAuditEvents.newAmount,
        reason: schema.pricingAuditEvents.reason,
        outcome: schema.pricingAuditEvents.outcome,
        details: schema.pricingAuditEvents.details,
        actorName: schema.user.name,
        createdAt: schema.pricingAuditEvents.createdAt,
      })
      .from(schema.pricingAuditEvents)
      .leftJoin(schema.user, eq(schema.user.id, schema.pricingAuditEvents.actorUserId))
      .orderBy(desc(schema.pricingAuditEvents.seq))
      .limit(Math.min(Math.max(limit, 1), 1000));
  });
}
