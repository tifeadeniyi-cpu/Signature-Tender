import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from '../errors';
import {
  DOC_POOLS,
  creditPriceMinor,
  priceForCredits,
  resolveCreditSettings,
  type CreditSettings,
} from './rates';
import { diffPriceLists, priceListProblems, servicePriceListSchema } from './pricing';
import {
  activeServicePricing,
  activeUsdRate,
  getCreditSettings,
  getPricingApprovals,
  approvedForCurrentRate,
  PRICING_APPROVALS_KEY,
  publishedRates,
  quoteServiceCredits,
  type PricingApprovals,
} from './service';
import { getSigningRewardPolicy } from '../signing-rewards';

/**
 * Founder Admin controls for Document Credits. Rates are versioned: a change is saved as a draft
 * and takes effect only when published, which retires the previous rate for that currency. Past
 * payments keep the rate they were charged at. Every change is audited by the database.
 */

export async function requirePlatformAdmin(db: Database, actor: ActorContext) {
  const ok = await withActor(db, actor, async (tx) => {
    const [r] = (await tx.execute(sql`select st_is_platform_admin() as ok`)) as unknown as {
      ok: boolean;
    }[];
    return Boolean(r?.ok);
  });
  if (!ok) throw new AppError('forbidden', 'Founder Admin access is required.');
}

export async function listCreditRates(db: Database, actor: ActorContext) {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.creditRateVersions)
      .orderBy(schema.creditRateVersions.currency, desc(schema.creditRateVersions.createdAt)),
  );
}

export const rateDraftInput = z.object({
  currency: z.enum(['USD', 'CAD', 'GBP', 'AUD']),
  per100Minor: z.number().int().min(1).max(1_000_000),
  minCredits: z.number().int().min(1).max(1_000_000),
  maxCredits: z.number().int().min(1).max(10_000_000),
  packages: z.array(z.number().int().min(1).max(10_000_000)).min(1).max(12),
  allowCustom: z.boolean(),
  reviewAboveCredits: z.number().int().min(1).max(10_000_000).nullish(),
  note: z.string().trim().min(3, 'Say why the rate is changing').max(500),
});
export type RateDraftInput = z.infer<typeof rateDraftInput>;

export async function createCreditRateDraft(
  db: Database,
  actor: ActorContext,
  raw: RateDraftInput,
) {
  const input = rateDraftInput.parse(raw);
  if (input.maxCredits < input.minCredits)
    throw new AppError('invalid', 'The maximum must be at least the minimum.');
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .insert(schema.creditRateVersions)
      .values({
        ...input,
        packages: [...new Set(input.packages)].sort((a, b) => a - b),
        status: 'draft',
        createdBy: actor.userId,
      })
      .returning();
    return row!;
  });
}

/** Publishes a draft rate now, or on a later date (it stays inactive until then). */
export async function publishCreditRate(
  db: Database,
  actor: ActorContext,
  id: string,
  effectiveAt?: Date | null,
) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('not_found', 'Rate not found');
  await requirePlatformAdmin(db, actor);
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_credit_rate_publish(${id}::uuid, ${effectiveAt ? effectiveAt.toISOString() : null}::timestamptz)`,
    ),
  );
}

export const creditSettingsInput = z.object({
  serviceCosts: z
    .array(
      z.object({
        service: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9:_-]+$/),
        label: z.string().trim().min(1).max(80),
        category: z.enum(['signing', 'tools', 'ai', 'templates', 'other']),
        credits: z.number().int().min(1).max(100_000),
        status: z.enum(['proposed', 'approved']),
      }),
    )
    .max(60),
  planAllowances: z.record(
    z.string().regex(/^[a-z_]{2,30}$/),
    z.number().int().min(0).max(10_000_000),
  ),
  redemptionOrder: z.array(z.enum(DOC_POOLS as [string, ...string[]])).min(1),
});

export async function saveCreditSettings(
  db: Database,
  actor: ActorContext,
  raw: z.input<typeof creditSettingsInput>,
) {
  const input = creditSettingsInput.parse(raw);
  const next: CreditSettings = resolveCreditSettings(input);
  await requirePlatformAdmin(db, actor);
  await withActor(db, actor, (tx) =>
    tx.execute(sql`select st_credit_save_settings(${JSON.stringify(next)}::jsonb)`),
  );
  return next;
}

export interface CreditReport {
  purchases: {
    currency: string;
    country: string;
    payments: number;
    credits: number;
    gross: number;
    refunded: number;
  }[];
  usageByService: { service: string; credits: number; operations: number }[];
  balances: { pool: string; credits: number }[];
  orgConsumption: { workspaces: number; credits: number };
  subscriptions: { currency: string; payments: number; gross: number }[];
  /** Unspent purchased credits at the published USD rate. A reference figure, not an accounting entry. */
  outstandingPurchasedReferenceMinor: number;
}

export async function getCreditReport(db: Database, actor: ActorContext): Promise<CreditReport> {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, async (tx) => {
    const [r] = (await tx.execute(sql`select st_document_credit_report() as r`)) as unknown as {
      r: Record<string, unknown[]>;
    }[];
    const raw = r?.r ?? {};
    const num = (v: unknown) => Number(v ?? 0);
    const balances = ((raw.balances ?? []) as { pool: string; credits: number }[]).map((b) => ({
      pool: b.pool,
      credits: num(b.credits),
    }));
    const [usd] = await tx
      .select()
      .from(schema.creditRateVersions)
      .where(
        sql`${schema.creditRateVersions.currency} = 'USD' and ${schema.creditRateVersions.status} = 'published'`,
      );
    const purchasedLeft = balances.find((b) => b.pool === 'purchased')?.credits ?? 0;
    const org = ((raw.org_consumption ?? []) as { workspaces: number; credits: number }[])[0];
    return {
      purchases: ((raw.purchases ?? []) as CreditReport['purchases']).map((p) => ({
        currency: p.currency,
        country: p.country,
        payments: num(p.payments),
        credits: num(p.credits),
        gross: num(p.gross),
        refunded: num(p.refunded),
      })),
      usageByService: ((raw.usage_by_service ?? []) as CreditReport['usageByService']).map((u) => ({
        service: u.service,
        credits: num(u.credits),
        operations: num(u.operations),
      })),
      balances,
      orgConsumption: { workspaces: num(org?.workspaces), credits: num(org?.credits) },
      subscriptions: ((raw.subscriptions ?? []) as CreditReport['subscriptions']).map((s) => ({
        currency: s.currency,
        payments: num(s.payments),
        gross: num(s.gross),
      })),
      outstandingPurchasedReferenceMinor: usd
        ? priceForCredits(usd, Math.max(0, purchasedLeft))
        : 0,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Service price versions

export async function listServicePriceVersions(db: Database, actor: ActorContext) {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.servicePriceVersions)
      .orderBy(desc(schema.servicePriceVersions.createdAt))
      .limit(50),
  );
}

const minChargeInput = z.record(
  z.string().regex(/^[A-Z]{3}$/),
  z.number().int().min(0).max(100_000),
);

/** Starts a draft from the active version (or another version). Only one draft at a time. */
export async function createServicePriceDraft(
  db: Database,
  actor: ActorContext,
  input: { fromVersionId?: string | null; note?: string } = {},
) {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, async (tx) => {
    const [draft] = await tx
      .select()
      .from(schema.servicePriceVersions)
      .where(eq(schema.servicePriceVersions.status, 'draft'))
      .limit(1);
    if (draft) return draft;
    const source = input.fromVersionId
      ? (
          await tx
            .select()
            .from(schema.servicePriceVersions)
            .where(eq(schema.servicePriceVersions.id, input.fromVersionId))
        )[0]
      : null;
    const active = await activeServicePricing(tx);
    const [row] = await tx
      .insert(schema.servicePriceVersions)
      .values({
        status: 'draft',
        prices: (source?.prices ?? active.prices) as unknown[],
        minChargeMinor: source?.minChargeMinor ?? active.minChargeMinor,
        note: input.note ?? '',
        createdBy: actor.userId,
      })
      .returning();
    return row!;
  });
}

export async function updateServicePriceDraft(
  db: Database,
  actor: ActorContext,
  id: string,
  raw: { prices: unknown; minChargeMinor: unknown; note: string },
) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('not_found', 'Draft not found');
  const prices = servicePriceListSchema.safeParse(raw.prices);
  if (!prices.success) {
    const i = prices.error.issues[0];
    throw new AppError('invalid', `${i?.path.join(' ')}: ${i?.message ?? 'Check the prices.'}`);
  }
  const minCharge = minChargeInput.safeParse(raw.minChargeMinor);
  if (!minCharge.success) throw new AppError('invalid', 'Check the minimum charge.');
  await requirePlatformAdmin(db, actor);
  const rows = await withActor(db, actor, (tx) =>
    tx
      .update(schema.servicePriceVersions)
      .set({
        prices: prices.data as unknown[],
        minChargeMinor: minCharge.data,
        note: raw.note.trim().slice(0, 500),
      })
      .where(
        and(
          eq(schema.servicePriceVersions.id, id),
          eq(schema.servicePriceVersions.status, 'draft'),
        ),
      )
      .returning(),
  );
  if (!rows[0]) throw new AppError('conflict', 'Only a draft can be edited.');
  return rows[0];
}

/** What publishing would change, and anything that blocks it. */
export async function previewServicePriceDraft(db: Database, actor: ActorContext, id: string) {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, async (tx) => {
    const [draft] = await tx
      .select()
      .from(schema.servicePriceVersions)
      .where(eq(schema.servicePriceVersions.id, id));
    if (!draft || draft.status !== 'draft') throw new AppError('not_found', 'Draft not found');
    const prices = servicePriceListSchema.parse(draft.prices);
    const active = await activeServicePricing(tx);
    const usd = (await publishedRates(tx)).find((r) => r.currency === 'USD');
    return {
      changes: diffPriceLists(active.prices, prices),
      problems: priceListProblems(prices, draft.minChargeMinor, usd ? creditPriceMinor(usd) : 100),
      minChargeChanged:
        JSON.stringify(draft.minChargeMinor) !== JSON.stringify(active.minChargeMinor),
    };
  });
}

export async function publishServicePrices(
  db: Database,
  actor: ActorContext,
  id: string,
  effectiveAt?: Date | null,
) {
  const preview = await previewServicePriceDraft(db, actor, id);
  if (preview.problems.length) throw new AppError('invalid', preview.problems[0]!);
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_service_prices_publish(${id}::uuid, ${effectiveAt ? effectiveAt.toISOString() : null}::timestamptz)`,
    ),
  );
}

export async function discardServicePriceDraft(db: Database, actor: ActorContext, id: string) {
  await requirePlatformAdmin(db, actor);
  // Drafts are kept for history; discarding retires them without ever publishing.
  await withActor(db, actor, (tx) =>
    tx.execute(sql`select st_service_prices_discard(${id}::uuid)`),
  );
}

// ---------------------------------------------------------------------------------------------
// Rate-dependent approvals: plan allowances and signing rewards

/** Proposed allowances at the active rate: the plan's monthly price in credits, rounded up. */
export async function allowanceProposal(db: Database, actor: ActorContext) {
  await requirePlatformAdmin(db, actor);
  return withActor(db, actor, async (tx) => {
    const usd = (await publishedRates(tx)).find((r) => r.currency === 'USD') ?? null;
    const settings = await getCreditSettings(tx);
    const approvals = await getPricingApprovals(tx);
    const plans = await tx
      .select({
        code: schema.subscriptionPlans.code,
        name: schema.subscriptionPlans.name,
        monthly: schema.subscriptionPlans.monthlyPriceCents,
      })
      .from(schema.subscriptionPlans)
      .where(eq(schema.subscriptionPlans.active, true));
    const per = usd ? creditPriceMinor(usd) : 100;
    return {
      rateId: usd?.id ?? null,
      approvedForRate: await approvedForCurrentRate(tx, 'allowances'),
      approvedAt: approvals.allowancesApprovedAt ?? null,
      plans: plans
        .filter((p) => (p.monthly ?? 0) > 0)
        .map((p) => ({
          code: p.code,
          name: p.name,
          monthlyCents: p.monthly ?? 0,
          current: settings.planAllowances[p.code] ?? 0,
          currentValueCents: Math.round((settings.planAllowances[p.code] ?? 0) * per),
          // Whole dollars of the monthly price, rounded up, in credits ($9.99 -> 1,000 at $0.01).
          proposed: Math.ceil((p.monthly ?? 0) / 100) * Math.round(100 / per),
        })),
    };
  });
}

/**
 * Confirms plan allowances for the active credit rate (optionally with new amounts). Until then
 * no allowance is granted at that rate.
 */
export async function approvePlanAllowances(
  db: Database,
  actor: ActorContext,
  allowances: Record<string, number>,
) {
  await requirePlatformAdmin(db, actor);
  const current = await getCreditSettings(db);
  await saveCreditSettings(db, actor, {
    serviceCosts: current.serviceCosts,
    planAllowances: allowances,
    redemptionOrder: current.redemptionOrder,
  });
  await saveApprovals(db, actor, (a, usdId) => ({
    ...a,
    allowancesRateId: usdId,
    allowancesApprovedAt: new Date().toISOString(),
  }));
}

async function saveApprovals(
  db: Database,
  actor: ActorContext,
  f: (a: PricingApprovals, usdId: string) => PricingApprovals,
) {
  const usd = await activeUsdRate(db);
  if (!usd) throw new AppError('conflict', 'There is no active credit rate.');
  const next = f(await getPricingApprovals(db), usd.id);
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_tools_save_settings(${PRICING_APPROVALS_KEY}, ${JSON.stringify(next)}::jsonb)`,
    ),
  );
}

/** Economic impact of sign-in signing rewards at the active rate (for approval). */
export async function signingRewardImpact(db: Database, actor: ActorContext) {
  await requirePlatformAdmin(db, actor);
  const policy = await getSigningRewardPolicy(db);
  return withActor(db, actor, async (tx) => {
    const usd = (await publishedRates(tx)).find((r) => r.currency === 'USD') ?? null;
    const per = usd ? creditPriceMinor(usd) : 100;
    const send = await quoteServiceCredits(tx, 'send-for-signature', { recipients: 1 });
    const approvals = await getPricingApprovals(tx);
    const [hist] = (await tx.execute(sql`
      select count(*) filter (where status = 'issued')::int as issued,
        coalesce(sum(credits) filter (where status = 'issued'), 0)::int as credits,
        count(*) filter (where status = 'rejected')::int as rejected,
        count(distinct request_id) filter (where status = 'issued')::int as requests
      from signing_reward_events where created_at > now() - interval '90 days'`)) as unknown as {
      issued: number;
      credits: number;
      rejected: number;
      requests: number;
    }[];
    // Worst case for one request with one eligible signer, and with the per-request cap.
    const perSigner = policy.requesterCredits + policy.recipientCredits;
    const sendCredits = send.credits;
    return {
      policy,
      rateId: usd?.id ?? null,
      approvedForRate: await approvedForCurrentRate(tx, 'rewards'),
      approvedAt: approvals.rewardsApprovedAt ?? null,
      creditPriceMinor: per,
      sendCredits,
      perSignerCredits: perSigner,
      perSignerValueMinor: Math.round(perSigner * per),
      sendValueMinor: Math.round(sendCredits * per),
      maxPerRequestCredits: perSigner * policy.maxRecipientsPerRequest,
      maxPerRequestValueMinor: Math.round(perSigner * policy.maxRecipientsPerRequest * per),
      last90Days: {
        issued: hist?.issued ?? 0,
        credits: hist?.credits ?? 0,
        valueMinor: Math.round((hist?.credits ?? 0) * per),
        rejected: hist?.rejected ?? 0,
        requests: hist?.requests ?? 0,
      },
    };
  });
}

/** Approves (or withdraws approval of) sign-in signing rewards for the credit rate in force. */
export async function approveSigningRewards(db: Database, actor: ActorContext, approve: boolean) {
  await requirePlatformAdmin(db, actor);
  await saveApprovals(db, actor, (a, usdId) => ({
    ...a,
    rewardsRateId: approve ? usdId : null,
    rewardsApprovedAt: approve ? new Date().toISOString() : null,
  }));
}

// ---------------------------------------------------------------------------------------------
// Sales & Usage Ledger

export const LEDGER_KINDS = [
  'credit_purchase',
  'custom_credit_purchase',
  'subscription_payment',
  'pay_once',
  'signing_payment',
  'refund',
  'chargeback',
  'tool_usage',
  'signing_charge',
  'translation_charge',
  'ocr_charge',
  'promotional_credits',
  'plan_credits',
  'credit_reversal',
  'credits_issued',
  'adjustment',
] as const;

export interface SalesLedgerRow {
  occurredAt: Date;
  kind: string;
  customer: string | null;
  workspace: string;
  workspaceId: string;
  service: string | null;
  credits: number;
  amountMinor: number | null;
  currency: string | null;
  transactionId: string | null;
  pricingVersion: string | null;
  status: string | null;
  ledgerRef: string;
}

export async function salesUsageLedger(
  db: Database,
  actor: ActorContext,
  f: { from: Date; to: Date; kind?: string | null; limit?: number; offset?: number },
): Promise<SalesLedgerRow[]> {
  await requirePlatformAdmin(db, actor);
  const kind = f.kind && (LEDGER_KINDS as readonly string[]).includes(f.kind) ? f.kind : null;
  const rows = (await withActor(db, actor, (tx) =>
    tx.execute(sql`select * from st_sales_usage_ledger(${f.from.toISOString()}::timestamptz,
      ${f.to.toISOString()}::timestamptz, ${kind}, ${f.limit ?? 200}, ${f.offset ?? 0})`),
  )) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    occurredAt: new Date(r.occurred_at as string),
    kind: String(r.kind),
    customer: (r.customer as string) ?? null,
    workspace: String(r.workspace ?? ''),
    workspaceId: String(r.workspace_id),
    service: (r.service as string) ?? null,
    credits: Number(r.credits ?? 0),
    amountMinor:
      r.amount_minor === null || r.amount_minor === undefined ? null : Number(r.amount_minor),
    currency: (r.currency as string) ?? null,
    transactionId: (r.transaction_id as string) ?? null,
    pricingVersion: (r.pricing_version as string) ?? null,
    status: (r.status as string) ?? null,
    ledgerRef: String(r.ledger_ref),
  }));
}

/** Totals by kind for reconciliation: cash in, cash out, credits issued and used. */
export function reconcileLedger(rows: SalesLedgerRow[]) {
  const cash = new Map<string, { in: number; out: number }>();
  let creditsIssued = 0;
  let creditsUsed = 0;
  let promotional = 0;
  for (const r of rows) {
    if (r.amountMinor !== null && r.currency) {
      const c = cash.get(r.currency) ?? { in: 0, out: 0 };
      if (
        r.status === 'paid' ||
        r.status === 'partially_refunded' ||
        r.status === 'refunded' ||
        r.status === 'disputed'
      ) {
        if (r.amountMinor > 0) c.in += r.amountMinor;
      }
      if (r.amountMinor < 0) c.out += -r.amountMinor;
      cash.set(r.currency, c);
    } else if (r.credits > 0 && r.kind === 'promotional_credits') promotional += r.credits;
    else if (r.credits > 0) creditsIssued += r.credits;
    else if (r.credits < 0) creditsUsed += -r.credits;
  }
  return {
    cash: [...cash.entries()].map(([currency, v]) => ({ currency, ...v })),
    creditsIssued,
    creditsUsed,
    promotional,
  };
}
