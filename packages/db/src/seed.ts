import { sql } from 'drizzle-orm';
import { createDb } from './client';
import * as s from './schema';
import {
  PERMISSIONS,
  SYSTEM_ROLES,
  LAUNCH_PLANS,
  LAUNCH_PRICES,
  FEATURE_FLAGS,
  APP_CONFIG,
  PRICING_REGIONS,
  REBASELINE_US_DRAFTS,
  PRICING_CONFIG,
} from './reference';

/** Idempotent reference-data seed. Safe to run repeatedly; never inserts customer data. */
export async function seedReferenceData(url: string): Promise<void> {
  const { db, close } = createDb(url, { max: 1 });
  try {
    await db.transaction(async (tx) => {
      for (const [key, description] of Object.entries(PERMISSIONS)) {
        await tx
          .insert(s.permissions)
          .values({ key, description })
          .onConflictDoUpdate({ target: s.permissions.key, set: { description } });
      }
      for (const [key, role] of Object.entries(SYSTEM_ROLES)) {
        const existing = await tx
          .select()
          .from(s.roles)
          .where(sql`${s.roles.workspaceId} is null and ${s.roles.key} = ${key}`);
        let roleId = existing[0]?.id;
        if (!roleId) {
          const [row] = await tx
            .insert(s.roles)
            .values({ key, name: role.name, description: role.description, isSystem: true })
            .returning();
          roleId = row!.id;
        } else {
          await tx
            .update(s.roles)
            .set({ name: role.name, description: role.description })
            .where(sql`${s.roles.id} = ${roleId}`);
        }
        await tx.delete(s.rolePermissions).where(sql`${s.rolePermissions.roleId} = ${roleId}`);
        if (role.permissions.length) {
          await tx
            .insert(s.rolePermissions)
            .values(role.permissions.map((p) => ({ roleId: roleId!, permissionKey: p })));
        }
      }
      for (const p of LAUNCH_PLANS) {
        await tx
          .insert(s.subscriptionPlans)
          .values({ ...p })
          .onConflictDoNothing({ target: s.subscriptionPlans.code });
      }
      for (const p of LAUNCH_PRICES) {
        await tx
          .insert(s.prices)
          .values({ ...p })
          .onConflictDoNothing({ target: s.prices.code });
      }
      for (const f of FEATURE_FLAGS) {
        await tx
          .insert(s.featureFlags)
          .values({ ...f, environments: 'environments' in f ? [...f.environments] : [] })
          .onConflictDoNothing({ target: s.featureFlags.key });
      }
      for (const c of PRICING_CONFIG) {
        await tx
          .insert(s.appConfig)
          .values({ ...c })
          .onConflictDoNothing({ target: s.appConfig.key });
      }
      await seedPricing(tx);
      for (const c of APP_CONFIG) {
        await tx
          .insert(s.appConfig)
          .values({ ...c })
          .onConflictDoNothing({ target: s.appConfig.key });
      }
    });
  } finally {
    await close();
  }
}

type SeedTx = Parameters<Parameters<ReturnType<typeof createDb>['db']['transaction']>[0]>[0];

/**
 * Pricing baseline: regions, the U.S. market, one active global USD version for every price the
 * site charges today (copied from the live tables, so nothing changes), and the approved U.S.
 * rebaseline as drafts. Existing subscribers get their current plan version saved as their terms.
 * Runs on every deploy; each step only fills what is missing.
 */
async function seedPricing(tx: SeedTx) {
  for (const r of PRICING_REGIONS) {
    await tx
      .insert(s.pricingRegions)
      .values({ ...r })
      .onConflictDoNothing();
  }
  await tx
    .insert(s.pricingMarkets)
    .values({
      countryCode: 'US',
      name: 'United States',
      currency: 'USD',
      regionCode: 'standard',
      status: 'checkout_enabled',
      paymentEligibility: 'yes',
      currencySupport: 'yes',
      paymentMethods: ['card'],
      notes: 'Home market: the site has charged in USD since launch.',
    })
    .onConflictDoNothing();

  const hasActive = async (productCode: string) =>
    (
      await tx.execute(sql`select 1 from price_versions
        where product_code = ${productCode} and scope = 'global' and status = 'active' limit 1`)
    ).length > 0;
  const activate = async (v: typeof s.priceVersions.$inferInsert) => {
    if (await hasActive(v.productCode)) return;
    await tx.insert(s.priceVersions).values({
      ...v,
      scope: 'global',
      status: 'active',
      effectiveStart: new Date(),
      reason: 'Baseline: the price live when versioning started',
    });
  };
  for (const p of await tx.select().from(s.prices)) {
    if (!p.active) continue;
    await activate({
      productCode: p.code,
      currency: p.currency.toUpperCase(),
      unitAmount: p.amountCents,
      credits: p.credits,
    });
  }
  for (const p of await tx.select().from(s.subscriptionPlans)) {
    if (p.isCustom || !p.monthlyPriceCents) continue;
    await activate({
      productCode: `plan:${p.code}:month`,
      currency: p.currency.toUpperCase(),
      unitAmount: p.monthlyPriceCents,
      includedRequests: p.includedRequests,
      overageAmount: p.overagePriceCents,
      billingInterval: 'month',
    });
  }
  const [studio] = await tx
    .select()
    .from(s.appConfig)
    .where(sql`${s.appConfig.key} = 'signature_studio.settings'`);
  const studioCents = Number((studio?.value as { priceCents?: unknown } | undefined)?.priceCents);
  await activate({
    productCode: 'studio_design',
    currency: 'USD',
    unitAmount: Number.isInteger(studioCents) && studioCents > 0 ? studioCents : 99,
  });

  for (const d of REBASELINE_US_DRAFTS) {
    const open = await tx.execute(sql`select 1 from price_versions
      where product_code = ${d.productCode} and scope = 'global' and currency = 'USD'
        and status in ('draft', 'pending_approval', 'scheduled') limit 1`);
    const sameActive = await tx.execute(sql`select 1 from price_versions
      where product_code = ${d.productCode} and scope = 'global' and currency = 'USD'
        and status = 'active' and unit_amount = ${d.unitAmount}
        and coalesce(included_requests, -1) = ${'includedRequests' in d ? d.includedRequests : -1}
        and coalesce(overage_amount, -1) = ${'overageAmount' in d ? d.overageAmount : -1} limit 1`);
    if (open.length || sameActive.length) continue;
    const seeded = await tx.execute(sql`select 1 from pricing_audit_events
      where action = 'pricing.rebaseline_seeded' and product_code = ${d.productCode} limit 1`);
    if (seeded.length) continue; // drafts were seeded once and later handled by staff
    const [row] = await tx
      .insert(s.priceVersions)
      .values({
        ...d,
        scope: 'global',
        currency: 'USD',
        status: 'draft',
        reason: 'December 2026 U.S. pricing rebaseline (proposed)',
      })
      .returning({ id: s.priceVersions.id });
    await tx.insert(s.pricingAuditEvents).values({
      action: 'pricing.rebaseline_seeded',
      priceVersionId: row!.id,
      productCode: d.productCode,
      currency: 'USD',
      newAmount: d.unitAmount,
      reason: 'Draft created by the deploy seed; needs approval before it is charged',
    });
  }

  // Subscribers from before versioning keep the plan terms they have today.
  await tx.execute(sql`
    update billing_accounts b set plan_price_version_id = v.id, updated_at = now()
    from price_versions v
    where b.plan_price_version_id is null and b.stripe_subscription_id is not null
      and v.product_code = 'plan:' || b.plan_code || ':month' and v.scope = 'global'
      and v.status = 'active'`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL_OWNER;
  if (!url) throw new Error('DATABASE_URL_OWNER is required');
  await seedReferenceData(url);
  console.log('Reference data seeded');
}
