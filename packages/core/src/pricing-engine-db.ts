import { and, desc, eq, inArray } from 'drizzle-orm';
import { schema, type Database, type Tx } from '@st/db';
import { getConfigValue } from './config';
import { COUNTRY_CURRENCY, countryName } from './countries';
import {
  DEFAULT_MARGIN_POLICY,
  resolvePrice,
  type EngineMarket,
  type EngineVersion,
  type MarginPolicy,
  type ResolvedPrice,
} from './pricing-engine';

/**
 * Loads pricing data for the engine. Only active versions are read, so a draft can never reach a
 * customer. Public pages read with the app role (active prices and the market list are public).
 */

type Reader = Database | Tx;

export const CATALOG_PRODUCTS = [
  'single_request',
  'bundle_5',
  'bundle_10',
  'bundle_25',
  'bundle_100',
  'plan:starter:month',
  'plan:business:month',
  'plan:team:month',
  'plan:starter:year',
  'plan:business:year',
  'plan:team:year',
  'studio_design',
] as const;

export interface PricingContext {
  market: EngineMarket | null;
  versions: EngineVersion[];
  fxPerUsd: Record<string, number>;
  adaptivePricingEnabled: boolean;
  policy: MarginPolicy;
}

export async function loadPricingContext(
  db: Reader,
  countryCode: string,
  productCodes: readonly string[] = CATALOG_PRODUCTS,
): Promise<PricingContext> {
  const r = db as Database;
  const [market] = await r
    .select()
    .from(schema.pricingMarkets)
    .where(eq(schema.pricingMarkets.countryCode, countryCode));
  const versions = await r
    .select()
    .from(schema.priceVersions)
    .where(
      and(
        eq(schema.priceVersions.status, 'active'),
        inArray(schema.priceVersions.productCode, [...productCodes]),
      ),
    );
  const relevant = versions.filter(
    (v) =>
      v.scope === 'global' ||
      (v.scope === 'country' && v.countryCode === countryCode) ||
      (v.scope === 'region' && market?.regionCode && v.regionCode === market.regionCode),
  );
  const adaptive = await getConfigValue<{ enabled?: boolean }>(r, 'pricing.adaptive_pricing', {
    enabled: false,
  });
  const policy = {
    ...DEFAULT_MARGIN_POLICY,
    ...(await getConfigValue<Partial<MarginPolicy>>(r, 'pricing.margin_policy', {})),
  };
  return {
    market: market
      ? {
          countryCode: market.countryCode,
          name: market.name,
          currency: market.currency,
          regionCode: market.regionCode,
          status: market.status,
          adaptivePricing: market.adaptivePricing,
          minimumPurchase: market.minimumPurchase,
        }
      : null,
    versions: relevant,
    fxPerUsd: {},
    adaptivePricingEnabled: adaptive.enabled === true,
    policy,
  };
}

/** Every catalogue price for one country, settled by the engine. */
export async function localizedCatalog(db: Reader, countryCode: string) {
  const ctx = await loadPricingContext(db, countryCode);
  const prices: Record<string, ResolvedPrice> = {};
  for (const productCode of CATALOG_PRODUCTS) {
    prices[productCode] = resolvePrice({
      productCode,
      countryCode,
      market: ctx.market,
      versions: ctx.versions.filter((v) => v.productCode === productCode),
      fxPerUsd: ctx.fxPerUsd,
      adaptivePricingEnabled: ctx.adaptivePricingEnabled,
    });
  }
  return { countryCode, market: ctx.market, prices };
}

/**
 * The authoritative price for one checkout, settled on the server. The browser sends only the
 * product and the country the customer confirmed; amounts never come from the browser.
 */
export async function resolveCheckoutPrice(
  db: Reader,
  input: { productCode: string; countryCode: string },
): Promise<ResolvedPrice> {
  const country = /^[A-Z]{2}$/.test(input.countryCode) ? input.countryCode : 'US';
  const ctx = await loadPricingContext(db, country, [input.productCode]);
  return resolvePrice({
    productCode: input.productCode,
    countryCode: country,
    market: ctx.market,
    versions: ctx.versions,
    fxPerUsd: ctx.fxPerUsd,
    adaptivePricingEnabled: ctx.adaptivePricingEnabled,
  });
}

/**
 * Every country a customer can choose in the selector. Countries not yet in the registry are
 * listed with USD pricing (`pending_verification`), the same as today; disabled markets are
 * listed so the page can explain why purchases are unavailable.
 */
export async function listSelectableMarkets(db: Reader) {
  const rows = await (db as Database)
    .select({
      countryCode: schema.pricingMarkets.countryCode,
      name: schema.pricingMarkets.name,
      currency: schema.pricingMarkets.currency,
      status: schema.pricingMarkets.status,
    })
    .from(schema.pricingMarkets);
  const byCode = new Map(rows.map((r) => [r.countryCode, r]));
  for (const [code, currency] of Object.entries(COUNTRY_CURRENCY))
    if (!byCode.has(code))
      byCode.set(code, {
        countryCode: code,
        name: countryName(code),
        currency,
        status: 'pending_verification' as const,
      });
  return [...byCode.values()]
    .map((m) => ({ ...m, name: countryName(m.countryCode) || m.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Latest approved reference rate per currency, for staff analysis only. */
export async function latestFxRates(db: Reader): Promise<Record<string, number>> {
  const rows = await (db as Database)
    .select()
    .from(schema.fxRates)
    .orderBy(desc(schema.fxRates.asOf));
  const out: Record<string, number> = {};
  for (const r of rows) if (!(r.currency in out)) out[r.currency] = Number(r.perUsd);
  return out;
}
