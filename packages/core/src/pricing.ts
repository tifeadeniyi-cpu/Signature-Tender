import { z } from 'zod';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  schema,
  withActor,
  withBillingSystem,
  type ActorContext,
  type Database,
  type Tx,
} from '@st/db';
import { AppError } from './errors';
import { getConfigValue } from './config';
import { toMinorUnits } from './currency';
import type { PriceBookResult } from './price-book';

/**
 * Price versions: draft → pending approval → scheduled or active → superseded. A version is fixed
 * once it leaves draft (the database refuses edits), so payments and subscriptions that point at
 * one always show what was charged. Only staff with settings.manage can change pricing; every
 * step is written to pricing_audit_events.
 */

export type PriceVersion = typeof schema.priceVersions.$inferSelect;

const PRODUCT_CODE =
  /^(single_request|bundle_\d{1,4}|plan:[a-z_]{2,30}:(month|year)|studio_design|self_sign)$/;

const draftInput = z
  .object({
    productCode: z.string().regex(PRODUCT_CODE, 'Unknown product'),
    scope: z.enum(['global', 'country', 'region']).default('global'),
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullish(),
    regionCode: z.string().min(1).max(40).nullish(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    /** Major units as the person typed them (e.g. 1.99); converted with the currency's rules. */
    amount: z.number().nonnegative(),
    overage: z.number().nonnegative().nullish(),
    includedRequests: z.number().int().positive().max(100000).nullish(),
    credits: z.number().int().positive().max(100000).nullish(),
    reason: z.string().trim().min(3, 'Give a reason for the change').max(500),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'country' && !v.countryCode)
      ctx.addIssue({ code: 'custom', message: 'Choose a country' });
    if (v.scope === 'region' && !v.regionCode)
      ctx.addIssue({ code: 'custom', message: 'Choose a region' });
    const plan = v.productCode.startsWith('plan:');
    if (plan && (v.includedRequests == null || v.overage == null))
      ctx.addIssue({
        code: 'custom',
        message: 'Plans need an allowance and an extra-request price',
      });
  });
export type DraftInput = z.input<typeof draftInput>;

async function requireStaff(tx: Tx) {
  const [r] = (await tx.execute(sql`select st_pricing_staff() as ok`)) as unknown as {
    ok: boolean;
  }[];
  if (!r?.ok) throw new AppError('forbidden', 'Only staff who manage settings can change prices.');
}

async function audit(
  tx: Tx,
  actorUserId: string | null,
  action: string,
  v: Partial<PriceVersion> | null,
  extra: {
    previousAmount?: number | null;
    approval?: string | null;
    outcome?: string;
    reason?: string;
    details?: Record<string, unknown>;
  } = {},
) {
  await tx.insert(schema.pricingAuditEvents).values({
    actorUserId,
    action,
    priceVersionId: v?.id ?? null,
    productCode: v?.productCode ?? null,
    countryCode: v?.countryCode ?? null,
    regionCode: v?.regionCode ?? null,
    currency: v?.currency ?? null,
    previousAmount: extra.previousAmount ?? null,
    newAmount: v?.unitAmount ?? null,
    effectiveAt: v?.effectiveStart ?? null,
    approval: extra.approval ?? null,
    outcome: extra.outcome ?? 'success',
    reason: extra.reason ?? v?.reason ?? '',
    details: extra.details ?? {},
  });
}

const sameKey = (v: PriceVersion) =>
  and(
    eq(schema.priceVersions.productCode, v.productCode),
    eq(schema.priceVersions.scope, v.scope),
    sql`coalesce(${schema.priceVersions.countryCode}, '') = ${v.countryCode ?? ''}`,
    sql`coalesce(${schema.priceVersions.regionCode}, '') = ${v.regionCode ?? ''}`,
    eq(schema.priceVersions.currency, v.currency),
  );

async function load(tx: Tx, id: string): Promise<PriceVersion> {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('not_found', 'Price not found');
  const [v] = await tx
    .select()
    .from(schema.priceVersions)
    .where(eq(schema.priceVersions.id, id))
    .for('update');
  if (!v) throw new AppError('not_found', 'Price not found');
  return v;
}

export async function createPriceDraft(db: Database, actor: ActorContext, raw: DraftInput) {
  const input = draftInput.parse(raw);
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    let unitAmount: number;
    let overageAmount: number | null = null;
    try {
      unitAmount = toMinorUnits(input.amount, input.currency);
      if (input.overage != null) overageAmount = toMinorUnits(input.overage, input.currency);
    } catch (err) {
      throw new AppError('invalid', (err as Error).message);
    }
    const interval = /:(month|year)$/.exec(input.productCode)?.[1] ?? null;
    const [row] = await tx
      .insert(schema.priceVersions)
      .values({
        productCode: input.productCode,
        scope: input.scope,
        countryCode: input.scope === 'country' ? input.countryCode! : null,
        regionCode: input.scope === 'region' ? input.regionCode! : null,
        currency: input.currency,
        unitAmount,
        credits: input.credits ?? null,
        includedRequests: input.includedRequests ?? null,
        overageAmount,
        billingInterval: interval,
        status: 'draft',
        reason: input.reason,
        createdBy: actor.userId,
      })
      .returning();
    await audit(tx, actor.userId, 'pricing.draft_created', row!);
    return row!;
  });
}

/** Deletes a draft that was never submitted. Anything past draft is kept for the record. */
export async function discardPriceDraft(db: Database, actor: ActorContext, id: string) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const v = await load(tx, id);
    if (v.status !== 'draft') throw new AppError('conflict', 'Only drafts can be discarded.');
    await audit(tx, actor.userId, 'pricing.draft_discarded', v);
    await tx.delete(schema.priceVersions).where(eq(schema.priceVersions.id, id));
  });
}

export async function submitPriceForApproval(db: Database, actor: ActorContext, id: string) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const v = await load(tx, id);
    if (v.status !== 'draft') throw new AppError('conflict', 'This price is not a draft.');
    const [row] = await tx
      .update(schema.priceVersions)
      .set({
        status: 'pending_approval',
        submittedBy: actor.userId,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.priceVersions.id, id))
      .returning();
    await audit(tx, actor.userId, 'pricing.submitted', row!);
    return row!;
  });
}

/**
 * Approves a submitted price. With two-person approval on (app_config pricing.approval), the
 * approver must be someone other than the person who created or submitted it.
 */
export async function approvePrice(db: Database, actor: ActorContext, id: string) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const v = await load(tx, id);
    if (v.status !== 'pending_approval')
      throw new AppError('conflict', 'Submit this price for approval first.');
    const rules = await getConfigValue<{ twoPerson?: boolean }>(
      tx as unknown as Database,
      'pricing.approval',
      { twoPerson: false },
    );
    if (rules.twoPerson && (v.createdBy === actor.userId || v.submittedBy === actor.userId)) {
      await audit(tx, actor.userId, 'pricing.approval_refused', v, {
        outcome: 'denied',
        reason: 'Two-person approval: the approver must be a different staff member',
      });
      throw new AppError('forbidden', 'Another staff member must approve this price.');
    }
    const [row] = await tx
      .update(schema.priceVersions)
      .set({ approvedBy: actor.userId, approvedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.priceVersions.id, id))
      .returning();
    await audit(tx, actor.userId, 'pricing.approved', row!, {
      approval: rules.twoPerson ? 'two_person' : 'single',
    });
    return row!;
  });
}

async function activate(tx: Tx, actorUserId: string | null, v: PriceVersion, now: Date) {
  const [current] = await tx
    .select()
    .from(schema.priceVersions)
    .where(and(sameKey(v), eq(schema.priceVersions.status, 'active')))
    .for('update');
  if (current) {
    await tx
      .update(schema.priceVersions)
      .set({ status: 'superseded', effectiveEnd: now, updatedAt: now })
      .where(eq(schema.priceVersions.id, current.id));
  }
  const [row] = await tx
    .update(schema.priceVersions)
    .set({
      status: 'active',
      effectiveStart: v.effectiveStart && v.effectiveStart <= now ? v.effectiveStart : now,
      supersedesId: current?.id ?? null,
      updatedAt: now,
    })
    .where(eq(schema.priceVersions.id, v.id))
    .returning();
  await tx.execute(sql`select st_pricing_sync_legacy(${v.id}::uuid)`);
  await audit(tx, actorUserId, 'pricing.published', row!, {
    previousAmount: current?.unitAmount ?? null,
    details: { supersedes: current?.id ?? null },
  });
  return row!;
}

/**
 * Publishes an approved price now, or schedules it for `effectiveStart`. Publishing never changes
 * an existing subscription: subscribers keep the plan version saved on their billing account.
 * The web layer must require a recent sign-in before calling this.
 */
export async function publishPrice(
  db: Database,
  actor: ActorContext,
  id: string,
  opts: { effectiveStart?: Date | null; confirm: true },
) {
  if (opts.confirm !== true) throw new AppError('invalid', 'Confirm the price change first.');
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const v = await load(tx, id);
    if (v.status !== 'pending_approval' || !v.approvedBy)
      throw new AppError('conflict', 'This price has not been approved.');
    if (v.scope === 'country') {
      const [m] = await tx
        .select({ status: schema.pricingMarkets.status })
        .from(schema.pricingMarkets)
        .where(eq(schema.pricingMarkets.countryCode, v.countryCode!));
      if (!m || m.status === 'disabled' || m.status === 'draft')
        throw new AppError('conflict', 'Verify this market before publishing its prices.');
    }
    const now = new Date();
    if (opts.effectiveStart && opts.effectiveStart > now) {
      const [row] = await tx
        .update(schema.priceVersions)
        .set({ status: 'scheduled', effectiveStart: opts.effectiveStart, updatedAt: now })
        .where(eq(schema.priceVersions.id, id))
        .returning();
      await audit(tx, actor.userId, 'pricing.scheduled', row!);
      return row!;
    }
    return activate(tx, actor.userId, v, now);
  });
}

/** Cron: makes scheduled prices active once their start time has passed. */
export async function activateScheduledPrices(db: Database, now = new Date()) {
  return withBillingSystem(db, async (tx) => {
    const due = await tx
      .select()
      .from(schema.priceVersions)
      .where(
        and(
          eq(schema.priceVersions.status, 'scheduled'),
          sql`${schema.priceVersions.effectiveStart} <= ${now.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(asc(schema.priceVersions.effectiveStart))
      .for('update', { skipLocked: true });
    for (const v of due) await activate(tx, null, v, now);
    return due.length;
  });
}

export async function archivePrice(db: Database, actor: ActorContext, id: string, reason: string) {
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const v = await load(tx, id);
    if (!['pending_approval', 'scheduled'].includes(v.status))
      throw new AppError('conflict', 'Only prices waiting to go live can be withdrawn.');
    const [row] = await tx
      .update(schema.priceVersions)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(schema.priceVersions.id, id))
      .returning();
    await audit(tx, actor.userId, 'pricing.archived', row!, { reason });
    return row!;
  });
}

// ---------------------------------------------------------------------------------------------
// Price book import

export interface ImportSummary {
  importId: string;
  marketsCreated: number;
  marketsUpdated: number;
  draftsCreated: number;
  draftsUpdated: number;
  unchanged: number;
  skippedPending: number;
  fxRatesRecorded: number;
  reviewRows: number;
  errors: number;
}

/**
 * Loads a checked price book as drafts. Repeatable: an identical draft is left alone, a changed
 * draft is updated, and anything already submitted, scheduled or live is never touched. New
 * markets start pending verification (or disabled when the book holds them); an existing market's
 * status is never changed by an import. The U.S. row maps to the global USD prices.
 */
export async function importPriceBook(
  db: Database,
  actor: ActorContext,
  file: { filename: string; sha256: string },
  book: PriceBookResult,
): Promise<ImportSummary> {
  if (book.summary.errors > 0)
    throw new AppError(
      'invalid',
      `The workbook has ${book.summary.errors} error(s); fix them first.`,
    );
  return withActor(db, actor, async (tx) => {
    await requireStaff(tx);
    const s: Omit<ImportSummary, 'importId'> = {
      marketsCreated: 0,
      marketsUpdated: 0,
      draftsCreated: 0,
      draftsUpdated: 0,
      unchanged: 0,
      skippedPending: 0,
      fxRatesRecorded: 0,
      reviewRows: book.summary.reviewRows,
      errors: 0,
    };
    const reason = `Price book import: ${file.filename.slice(0, 120)}`;
    const existingMarkets = new Map(
      (await tx.select().from(schema.pricingMarkets)).map((m) => [m.countryCode, m]),
    );
    for (const m of book.markets) {
      const notes = {
        name: m.name,
        currency: m.currency,
        regionCode: m.regionCode,
        roundingIncrement: m.roundingIncrement === null ? null : String(m.roundingIncrement),
        priceBookReadiness: [m.readiness, ...m.needsReview]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 2000),
        priceBookTaxNote: m.taxNote,
        updatedBy: actor.userId,
        updatedAt: new Date(),
      };
      if (!existingMarkets.has(m.countryCode)) {
        await tx.insert(schema.pricingMarkets).values({
          countryCode: m.countryCode,
          status: m.initialStatus,
          adaptivePricing: 'unknown',
          ...notes,
        });
        s.marketsCreated++;
      } else {
        const cur = existingMarkets.get(m.countryCode)!;
        // A verified market keeps its settings; only the price-book notes refresh.
        const locked = !['draft', 'pending_verification'].includes(cur.status);
        await tx
          .update(schema.pricingMarkets)
          .set(
            locked
              ? {
                  priceBookReadiness: notes.priceBookReadiness,
                  priceBookTaxNote: notes.priceBookTaxNote,
                  updatedBy: actor.userId,
                  updatedAt: new Date(),
                }
              : notes,
          )
          .where(eq(schema.pricingMarkets.countryCode, m.countryCode));
        s.marketsUpdated++;
      }
    }

    // Reference rates: one per currency, recorded for analysis only.
    const asOf = parseAsOf(book.fxReference.asOf);
    if (asOf) {
      const rates = new Map<string, number>();
      for (const m of book.markets)
        if (m.fxPerUsd && m.currency !== 'USD') rates.set(m.currency, m.fxPerUsd);
      const source = `Price book reference (${book.fxReference.source ?? 'source not stated'}); planning rate, not a checkout rate`;
      for (const [currency, perUsd] of rates) {
        const dup = await tx.execute(sql`select 1 from fx_rates where currency = ${currency}
          and as_of = ${asOf.toISOString()}::timestamptz and source = ${source} limit 1`);
        if (dup.length) continue;
        await tx.insert(schema.fxRates).values({
          currency,
          perUsd: String(perUsd),
          source,
          asOf,
          recordedBy: actor.userId,
        });
        s.fxRatesRecorded++;
      }
    }

    const open = await tx
      .select()
      .from(schema.priceVersions)
      .where(
        inArray(schema.priceVersions.status, ['draft', 'pending_approval', 'scheduled', 'active']),
      );
    const key = (p: string, scope: string, country: string | null, currency: string) =>
      `${p}|${scope}|${country ?? ''}|${currency}`;
    const byKey = new Map<string, PriceVersion[]>();
    for (const v of open) {
      const k = key(v.productCode, v.scope, v.countryCode, v.currency);
      byKey.set(k, [...(byKey.get(k) ?? []), v]);
    }
    for (const m of book.markets) {
      const global = m.countryCode === 'US' && m.currency === 'USD';
      for (const p of m.prices) {
        const scope = global ? 'global' : 'country';
        const country = global ? null : m.countryCode;
        const k = key(p.product, scope, country, m.currency);
        const existing = byKey.get(k) ?? [];
        const same = (v: PriceVersion) =>
          v.unitAmount === p.unitAmount &&
          (v.overageAmount ?? null) === p.overageAmount &&
          (v.includedRequests ?? null) === p.includedRequests;
        if (existing.some(same)) {
          s.unchanged++;
          continue;
        }
        // Already live at this price, or waiting at it: nothing to add.
        const draft = existing.find((v) => v.status === 'draft');
        if (draft) {
          await tx
            .update(schema.priceVersions)
            .set({
              unitAmount: p.unitAmount,
              overageAmount: p.overageAmount,
              includedRequests: p.includedRequests,
              credits: p.credits,
              reason,
              updatedAt: new Date(),
            })
            .where(eq(schema.priceVersions.id, draft.id));
          s.draftsUpdated++;
          continue;
        }
        if (existing.some((v) => v.status !== 'active')) {
          s.skippedPending++;
          continue;
        }
        await tx.insert(schema.priceVersions).values({
          productCode: p.product,
          scope,
          countryCode: country,
          currency: m.currency,
          unitAmount: p.unitAmount,
          credits: p.credits,
          includedRequests: p.includedRequests,
          overageAmount: p.overageAmount,
          billingInterval: p.product.startsWith('plan:') ? 'month' : null,
          status: 'draft',
          reason,
          createdBy: actor.userId,
        });
        s.draftsCreated++;
      }
    }
    const [imp] = await tx
      .insert(schema.pricingImports)
      .values({
        filename: file.filename.slice(0, 200),
        sha256: file.sha256,
        importedBy: actor.userId,
        summary: { ...s, book: book.summary, fxReference: book.fxReference },
      })
      .returning({ id: schema.pricingImports.id });
    await audit(tx, actor.userId, 'pricing.price_book_imported', null, {
      reason,
      details: { importId: imp!.id, ...s },
    });
    return { importId: imp!.id, ...s };
  });
}

function parseAsOf(text: string | null): Date | null {
  const m = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(text ?? '');
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2] ?? '00:00'}:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------------------------
// Reading prices

export async function listPriceVersions(
  db: Database,
  actor: ActorContext,
  filter: { productCode?: string; countryCode?: string; status?: PriceVersion['status'][] } = {},
) {
  return withActor(db, actor, async (tx) => {
    const conds = [];
    if (filter.productCode) conds.push(eq(schema.priceVersions.productCode, filter.productCode));
    if (filter.countryCode) conds.push(eq(schema.priceVersions.countryCode, filter.countryCode));
    if (filter.status?.length) conds.push(inArray(schema.priceVersions.status, filter.status));
    return tx
      .select()
      .from(schema.priceVersions)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(schema.priceVersions.createdAt))
      .limit(5000);
  });
}

export interface PlanTerms {
  versionId: string | null;
  planCode: string;
  includedRequests: number | null;
  overageAmount: number | null;
  currency: string;
}

/**
 * The plan terms a subscriber pays: the version saved on their billing account when it is for
 * this plan, else the plan's active version, else the legacy plan row. Never a draft.
 */
export async function planTermsFor(
  tx: Tx,
  account: { planPriceVersionId: string | null } | null | undefined,
  planCode: string,
): Promise<PlanTerms | null> {
  const productCodes = [`plan:${planCode}:month`, `plan:${planCode}:year`];
  if (account?.planPriceVersionId) {
    const [v] = await tx
      .select()
      .from(schema.priceVersions)
      .where(eq(schema.priceVersions.id, account.planPriceVersionId));
    if (v && productCodes.includes(v.productCode) && v.status !== 'draft')
      return {
        versionId: v.id,
        planCode,
        includedRequests: v.includedRequests,
        overageAmount: v.overageAmount,
        currency: v.currency,
      };
  }
  const [active] = await tx
    .select()
    .from(schema.priceVersions)
    .where(
      and(
        eq(schema.priceVersions.productCode, productCodes[0]!),
        eq(schema.priceVersions.scope, 'global'),
        eq(schema.priceVersions.status, 'active'),
      ),
    );
  if (active)
    return {
      versionId: active.id,
      planCode,
      includedRequests: active.includedRequests,
      overageAmount: active.overageAmount,
      currency: active.currency,
    };
  const [plan] = await tx
    .select()
    .from(schema.subscriptionPlans)
    .where(eq(schema.subscriptionPlans.code, planCode));
  if (!plan) return null;
  return {
    versionId: null,
    planCode,
    includedRequests: plan.includedRequests,
    overageAmount: plan.overagePriceCents,
    currency: plan.currency,
  };
}

/** The active global version id for a product, if one exists (for recording on payments). */
export async function activeGlobalVersionId(tx: Tx, productCode: string, currency = 'USD') {
  const [v] = await tx
    .select({ id: schema.priceVersions.id })
    .from(schema.priceVersions)
    .where(
      and(
        eq(schema.priceVersions.productCode, productCode),
        eq(schema.priceVersions.scope, 'global'),
        eq(schema.priceVersions.currency, currency),
        eq(schema.priceVersions.status, 'active'),
      ),
    );
  return v?.id ?? null;
}
