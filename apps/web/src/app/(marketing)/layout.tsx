import { getConfigValue } from '@st/core';
import { MarketingHeader, MarketingFooter } from '@/components/marketing';
import { SiteHeader } from '@/components/site/site-header';
import { SiteFooter } from '@/components/site/site-footer';
import { toolMenuGroups } from '@/components/site/tool-menu';
import { JsonLd } from '@/components/json-ld';
import { organizationJsonLd } from '@/lib/seo';
import { getPublicToolStates, marketingV2Enabled } from '@/lib/marketing-v2';
import { getLocalizedPricing, getSelectableMarkets } from '@/lib/localized-pricing';
import { db } from '@/lib/db';
import { GoogleTag } from '@/components/analytics/google-tag';
import { VisitBeacon } from '@/components/analytics/measure';

export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  // The redesigned header and footer are switched on for staging only; production keeps these.
  if (!(await marketingV2Enabled()))
    return (
      <>
        <JsonLd data={organizationJsonLd()} />
        <MarketingHeader />
        <main id="main">{children}</main>
        <MarketingFooter />
        <GoogleTag />
        <VisitBeacon />
      </>
    );
  const [states, pricing, markets, supportEmail] = await Promise.all([
    getPublicToolStates(),
    getLocalizedPricing(),
    getSelectableMarkets(),
    getConfigValue(db(), 'support.email', 'support@signaturetender.com').catch(
      () => 'support@signaturetender.com',
    ),
  ]);
  return (
    <>
      <JsonLd data={organizationJsonLd()} />
      <SiteHeader
        toolGroups={toolMenuGroups(states)}
        markets={markets}
        country={pricing.country}
        explicit={pricing.explicit}
      />
      <main id="main">{children}</main>
      <SiteFooter supportEmail={supportEmail} />
      <GoogleTag />
      <VisitBeacon />
    </>
  );
}
