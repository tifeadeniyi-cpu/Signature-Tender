import 'server-only';
import { cache } from 'react';
import {
  activeServicePricing,
  getConfigValue,
  isFeatureEnabled,
  packageOptions,
  publicUsdRate,
  TOOLS,
  toolAvailable,
} from '@st/core';
import { db } from './db';
import { env } from './env';
import { toolFlags } from './document-tools';

/** The redesigned public site (staging only). Any failure means "off": production keeps the current site. */
export const marketingV2Enabled = cache(async () =>
  isFeatureEnabled(db(), 'marketing_v2_enabled', env().APP_ENV).catch(() => false),
);

export interface CreditProposal {
  status: 'proposed' | 'approved';
  referenceCents: number;
  currency: string;
  packages: { credits: number; amountCents: number; use: string }[];
  usage: { tool: string; label: string; detail: string; credits: number }[];
  plans: {
    code: string;
    name: string;
    monthlyCents: number;
    credits: number;
    users: number;
    recommended?: boolean;
    features: string[];
  }[];
  purchasedCreditsExpire: boolean;
}

/** The proposed Document Credits model from configuration. Never purchasable while "proposed". */
export const getCreditProposal = cache(async (): Promise<CreditProposal | null> => {
  const v = await getConfigValue<CreditProposal | null>(
    db(),
    'document_credits.proposal',
    null,
  ).catch(() => null);
  if (!v || !Array.isArray(v.packages)) return null;
  // The published sale rate is authoritative (100 credits = $1.00): public packages always match
  // what the purchase page charges.
  const usd = await publicUsdRate(db()).catch(() => null);
  if (!usd) return v;
  const uses = new Map(v.packages.map((p) => [p.credits, p.use]));
  // Typical usage shows the published service prices, never older proposal figures.
  const pricing = await activeServicePricing(db()).catch(() => null);
  const priced = new Map(pricing?.prices.map((p) => [p.service, p.credits]) ?? []);
  return {
    ...v,
    usage: (v.usage ?? []).map((u) => ({ ...u, credits: priced.get(u.tool) ?? u.credits })),
    referenceCents: usd.per100Minor / 100,
    currency: 'USD',
    packages: packageOptions(usd)
      .slice(0, 6)
      .map((p) => ({
        credits: p.credits,
        amountCents: p.amountMinor,
        use: uses.get(p.credits) ?? '',
      })),
  };
});

export type ToolState = 'available' | 'coming_soon';

/** Availability of every catalog tool from the feature registry, for public pages. */
export const getPublicToolStates = cache(async (): Promise<Record<string, ToolState>> => {
  const flags = await toolFlags().catch(() => ({}) as Record<string, boolean>);
  return Object.fromEntries(
    TOOLS.map((t) => [t.slug, toolAvailable(t, flags) ? 'available' : 'coming_soon'] as const),
  );
});

/** Fictional reviews for staging previews. Never shown in production. */
export const DEMO_REVIEWS = [
  {
    name: 'Daniel Reed',
    role: 'Operations Manager',
    initials: 'DR',
    rating: 5,
    text: 'Signature Tender brings document preparation and signing into one convenient workflow.',
  },
  {
    name: 'Emily Carter',
    role: 'Head of Administration',
    initials: 'EC',
    rating: 5,
    text: 'The ability to prepare documents and send them for signature in one place makes our work simpler.',
  },
  {
    name: 'Michael Tran',
    role: 'Small Business Owner',
    initials: 'MT',
    rating: 5,
    text: 'Being able to pay for the services I need without committing to a subscription is useful.',
  },
] as const;

export function showDemoContent() {
  return env().APP_ENV !== 'production';
}
