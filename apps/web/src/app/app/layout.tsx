import { cookies, headers } from 'next/headers';
import { getVisitorCountry } from '@/lib/market';
import {
  formatMoney,
  getConfigValue,
  getReferralProgram,
  hasPermission,
  hasSentDocument,
  isFounder,
  isPlatformAdmin,
  shouldShowSecurityPrompt,
  getCreditOffers,
  getCreditSummary,
} from '@st/core';
import { CreditsProvider } from '@/components/billing/credits';
import { paymentsAvailable } from '@/lib/billing';
import { listLibrary } from '@st/core/studio/server';
import { AppSidebar } from '@/components/shell/sidebar';
import { SIDEBAR_COOKIE, visibleNav } from '@/components/shell/nav';
import { Topbar } from '@/components/shell/topbar';
import { ProtectAccountPrompt } from '@/components/security/protect-account-prompt';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { studioSettings } from '@/lib/studio';
import { NO_INDEX } from '@/lib/seo';
import { toolFlags } from '@/lib/document-tools';
import {
  appV2Enabled,
  productGroups,
  sidebarPlan,
  toolNavChildren,
  documentStatus,
} from '@/lib/app-v2';
import { navItemsV2 } from '@/components/shell/nav';
import { getBillingOverview, listDocuments } from '@st/core';
import { ActiveTime } from '@/components/analytics/measure';

export const dynamic = 'force-dynamic';
export const metadata = { robots: NO_INDEX };

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireWorkspace();
  const canCreate = hasPermission(ctx.membership.permissions, 'documents.create');
  const [supportEmail, returning, jar] = await Promise.all([
    getConfigValue(db(), 'support.email', 'support@signaturetender.com'),
    canCreate
      ? hasSentDocument(db(), { userId: ctx.user.id }, ctx.membership.workspace.id).catch(
          () => true,
        )
      : Promise.resolve(false),
    cookies(),
  ]);
  const appEnv = env().APP_ENV;
  const studio = await studioSettings().catch(() => null);
  const studioOn = Boolean(studio?.enabled);
  const referralsOn = await getReferralProgram(db())
    .then((p) => p.live)
    .catch(() => false);
  const flags = await toolFlags().catch(() => ({}) as Record<string, boolean>);
  const toolsOn = Boolean(flags.document_tools_enabled);
  const v2On = await appV2Enabled();
  const nav = visibleNav(
    ctx.membership.permissions,
    studioOn,
    referralsOn,
    v2On ? navItemsV2(toolNavChildren(flags)) : undefined,
    toolsOn,
  );
  // Offer Signature Studio only to people who have not bought a design yet.
  const owns = studioOn
    ? (await listLibrary(db(), ctx.user.id).catch(() => [])).some((d) => d.access === 'active')
    : true;
  const studioPrice =
    studioOn && !owns && studio ? formatMoney(studio.priceCents, studio.currency) : null;
  const cta = canCreate || studioPrice ? { returning, canCreate, studioPrice } : null;
  const staff = await isPlatformAdmin(db(), { userId: ctx.user.id }).catch(() => false);
  const staffLink = staff
    ? {
        href: '/admin',
        label: (await isFounder(db(), ctx.user.id).catch(() => false))
          ? 'Founder admin'
          : 'Staff admin',
      }
    : null;
  // "Protect your account": after a few sign-ins without two-factor or a passkey. Not on the
  // security page itself, where they set it up.
  const onSecurityPage = ((await headers()).get('x-pathname') ?? '').startsWith(
    '/app/settings/security',
  );
  const securityPrompt =
    !onSecurityPage && (await shouldShowSecurityPrompt(db(), ctx.user.id).catch(() => false));
  // Redesigned shell (staging): plan card, All Products and recent activity. Each piece fails
  // on its own without breaking the page.
  let v2: Parameters<typeof Topbar>[0]['v2'] = null;
  if (v2On) {
    const canBill = hasPermission(ctx.membership.permissions, 'billing.manage');
    const [overview, docs] = await Promise.all([
      getBillingOverview(db(), { userId: ctx.user.id }, ctx.membership.workspace.id).catch(
        () => null,
      ),
      listDocuments(db(), { userId: ctx.user.id }, ctx.membership.workspace.id).catch(() => []),
    ]);
    v2 = {
      products: productGroups(ctx.membership, flags, studioOn),
      plan: sidebarPlan(overview, canBill),
      activity: docs.slice(0, 5).map((d) => ({
        id: d.id,
        title: d.title,
        detail: documentStatus(d.status, d.requestStatus).label,
        when: d.updatedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        href: `/app/documents/${d.id}`,
      })),
    };
  }
  // One balance for every page, from the credit ledger; prices from the central price list.
  const workspaceId = ctx.membership.workspace.id;
  const credit = await getCreditSummary(db(), { userId: ctx.user.id }, workspaceId).catch(
    () => null,
  );
  const [offers, paymentsOn] =
    credit?.canBuy && !credit.unlimited
      ? await Promise.all([
          getCreditOffers(
            db(),
            { userId: ctx.user.id },
            workspaceId,
            (await getVisitorCountry()).country,
          ).catch(() => null),
          paymentsAvailable().catch(() => false),
        ])
      : [null, false];
  return (
    <CreditsProvider
      summary={
        credit
          ? { ...credit, allowanceResetsAt: credit.allowanceResetsAt?.toISOString() ?? null }
          : null
      }
      offers={
        offers
          ? {
              currency: offers.currency,
              request: {
                amountCents: offers.request.amountCents,
                currency: offers.request.currency,
                source: offers.request.source,
              },
              packs: offers.packs,
            }
          : null
      }
      paymentsOn={paymentsOn}
    >
      <div className={`flex min-h-dvh ${v2On ? 'bg-white' : ''}`}>
        {securityPrompt ? <ProtectAccountPrompt /> : null}
        <AppSidebar
          items={nav}
          cta={cta}
          plan={v2?.plan ?? null}
          initialCollapsed={jar.get(SIDEBAR_COOKIE)?.value === 'collapsed'}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {appEnv !== 'production' ? (
            <div
              className="bg-warning-bg px-4 py-1.5 text-center text-xs font-medium text-warning"
              role="status"
            >
              {appEnv === 'staging' ? 'Staging' : 'Development'} environment. Do not upload real
              customer documents.
            </div>
          ) : null}
          <Topbar
            ctx={ctx}
            supportEmail={supportEmail}
            nav={nav}
            cta={cta}
            staffLink={staffLink}
            v2={v2}
          />
          <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:py-8">
            {children}
          </main>
        </div>
      </div>
      <ActiveTime />
    </CreditsProvider>
  );
}
