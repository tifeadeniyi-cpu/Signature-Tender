import 'server-only';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { getBillingCountry, resolveCountry, type CountrySource } from '@st/core';
import { db } from './db';
import { getSession, WORKSPACE_COOKIE } from './session';

/** First-party preference cookie, set only when a visitor picks a country (or "auto"). */
export const COUNTRY_COOKIE = 'st_country';
export const COUNTRY_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/**
 * The country to show prices for on this request. Order: the visitor's explicit choice, the
 * signed-in workspace's billing country, the hosting edge's country (Vercel sets
 * x-vercel-ip-country on every request and replaces any value a browser sends), the browser
 * language's region, then the U.S. No IP address is read or stored. This picks what to display
 * only; checkout confirms the billing country and the server prices it again.
 */
export const getVisitorCountry = cache(
  async (): Promise<{ country: string; source: CountrySource; explicit: boolean }> => {
    const [h, c] = await Promise.all([headers(), cookies()]);
    const saved = c.get(COUNTRY_COOKIE)?.value ?? null;
    let account: string | null = null;
    if (!saved || saved === 'auto') {
      const session = await getSession().catch(() => null);
      const ws = c.get(WORKSPACE_COOKIE)?.value;
      if (session && ws)
        account = await getBillingCountry(db(), { userId: session.user.id }, ws).catch(() => null);
    }
    const r = resolveCountry({
      saved,
      account,
      edge: h.get('x-vercel-ip-country'),
      acceptLanguage: h.get('accept-language'),
    });
    return { ...r, explicit: r.source === 'saved' };
  },
);
