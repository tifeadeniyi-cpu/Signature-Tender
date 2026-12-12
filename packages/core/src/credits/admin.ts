import { desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from '../errors';
import { DOC_POOLS, priceForCredits, resolveCreditSettings, type CreditSettings } from './rates';

/**
 * Founder Admin controls for Document Credits. Rates are versioned: a change is saved as a draft
 * and takes effect only when published, which retires the previous rate for that currency. Past
 * payments keep the rate they were charged at. Every change is audited by the database.
 */

async function requirePlatformAdmin(db: Database, actor: ActorContext) {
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

export async function publishCreditRate(db: Database, actor: ActorContext, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('not_found', 'Rate not found');
  await requirePlatformAdmin(db, actor);
  await withActor(db, actor, (tx) => tx.execute(sql`select st_credit_rate_publish(${id}::uuid)`));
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
        category: z.enum(['signing', 'tools', 'templates', 'other']),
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
