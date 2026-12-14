import 'server-only';
import { cache } from 'react';
import {
  COUNTRY_CURRENCY,
  formatMoney,
  getPricing,
  listSelectableMarkets,
  localizedCatalog,
  type ResolvedPrice,
} from '@st/core';
import { db } from './db';
import { getVisitorCountry } from './market';

/**
 * Public prices for the visitor's country, settled on the server so the first paint is already
 * in the right currency (no flash of USD). Only active, approved price versions are read. If a
 * product has no active version yet, the current price table is used, exactly as before.
 */
export const getLocalizedPricing = cache(async () => {
  const visitor = await getVisitorCountry();
  const [{ plans, prices }, catalog] = await Promise.all([
    getPricing(db()),
    localizedCatalog(db(), visitor.country).catch(() => null),
  ]);
  const resolved = (code: string): ResolvedPrice | null => {
    const r = catalog?.prices[code];
    return r && r.priceVersionId ? r : null;
  };

  const localPrices = prices.map((p) => {
    const r = resolved(p.code);
    return r
      ? { ...p, amountCents: r.unitAmount, currency: r.currency, display: r.display }
      : { ...p, display: formatMoney(p.amountCents, p.currency) };
  });
  const localPlans = plans.map((p) => {
    const r = resolved(`plan:${p.code}:month`);
    return {
      ...p,
      displayMonthly: r
        ? r.display
        : p.monthlyPriceCents !== null
          ? formatMoney(p.monthlyPriceCents, p.currency)
          : null,
      displayOverage: r
        ? r.displayOverage
        : p.overagePriceCents !== null
          ? formatMoney(p.overagePriceCents, p.currency)
          : null,
    };
  });

  const single = resolved('single_request');
  const chargedIn = single?.currency ?? 'USD';
  const localCurrency = COUNTRY_CURRENCY[visitor.country] ?? 'USD';
  const unavailable = single && !single.purchasable && single.mode === 'unavailable';
  const note = unavailable
    ? single.reason
    : chargedIn !== localCurrency
      ? 'Prices are in US dollars (USD).'
      : null;

  return {
    country: visitor.country,
    explicit: visitor.explicit,
    prices: localPrices,
    plans: localPlans,
    note,
  };
});

export const getSelectableMarkets = cache(async () =>
  (await listSelectableMarkets(db()).catch(() => [])).map((m) => ({
    countryCode: m.countryCode,
    name: m.name,
    currency: m.currency,
  })),
);
