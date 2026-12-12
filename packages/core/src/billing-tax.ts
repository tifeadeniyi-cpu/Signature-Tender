import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ActorContext, Database } from '@st/db';
import { withActor } from '@st/db';
import { getConfigValue } from './config';
import { requirePlatformAdmin } from './credits/admin';

/**
 * Stripe Tax at checkout. Off until the founder switches it on in Founder Admin, which is allowed
 * only once Stripe reports its tax settings as active. Amounts we charge stay the same: with
 * exclusive pricing tax is added on top; with inclusive pricing (the default for GBP and AUD,
 * where consumer prices include VAT/GST) it is taken out of the price shown.
 */
export const TAX_SETTINGS_KEY = 'billing.tax';

export const taxSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Stripe product tax code for prepaid credits and document services. */
  productTaxCode: z
    .string()
    .regex(/^txcd_\d{8}$/)
    .default('txcd_10000000'),
  /** Currencies whose listed prices already include tax. */
  inclusiveCurrencies: z.array(z.string().length(3)).default(['GBP', 'AUD']),
  /** Ask business customers for a VAT/GST/tax ID at checkout. */
  collectTaxIds: z.boolean().default(true),
});
export type TaxSettings = z.infer<typeof taxSettingsSchema>;

export async function getTaxSettings(db: Database): Promise<TaxSettings> {
  const raw = await getConfigValue<unknown>(db, TAX_SETTINGS_KEY, {}).catch(() => ({}));
  const p = taxSettingsSchema.safeParse(raw ?? {});
  return p.success ? p.data : taxSettingsSchema.parse({});
}

export async function saveTaxSettings(db: Database, actor: ActorContext, input: unknown) {
  await requirePlatformAdmin(db, actor);
  const v = taxSettingsSchema.parse(input);
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_tools_save_settings(${TAX_SETTINGS_KEY}, ${JSON.stringify(v)}::jsonb)`,
    ),
  );
  return v;
}

/** Checkout parameters for Stripe Tax; empty when tax is off. */
export function checkoutTaxParams(
  t: TaxSettings,
  o: { currency: string; hasCustomer: boolean },
): {
  session: Record<string, unknown>;
  price: { tax_behavior?: 'inclusive' | 'exclusive' };
  product: { tax_code?: string };
} {
  if (!t.enabled) return { session: {}, price: {}, product: {} };
  return {
    session: {
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      ...(o.hasCustomer ? { customer_update: { address: 'auto', name: 'auto' } } : {}),
      ...(t.collectTaxIds ? { tax_id_collection: { enabled: true } } : {}),
    },
    price: {
      tax_behavior: t.inclusiveCurrencies.includes(o.currency.toUpperCase())
        ? 'inclusive'
        : 'exclusive',
    },
    product: { tax_code: t.productTaxCode },
  };
}
