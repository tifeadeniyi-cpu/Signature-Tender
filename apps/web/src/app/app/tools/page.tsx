import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, Coins, Layers, Sparkles } from 'lucide-react';
import {
  getCreditSettings,
  getToolsAdmin,
  getToolsCreditCard,
  hasPermission,
  isFeatureEnabled,
  listActiveToolSessions,
  listToolActivity,
  listToolFavorites,
  purgeExpiredToolSessions,
  activeServicePricing,
  toolBaseCredits,
  TOOLS,
  toolAvailable,
} from '@st/core';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader } from '@/components/ui/card';
import { PermissionDenied } from '@/components/ui/feedback';
import { buttonClass } from '@/components/ui/button';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { storage } from '@/lib/storage';
import { toolFlags } from '@/lib/document-tools';
import { ToolsGrid, type ToolCard } from './_components/tools-grid';
import { TABS } from './_components/tabs';
import { activityLabel, toolHref, TOOL_NAMES } from './_components/labels';

export const metadata = { title: 'Document Tools' };
const currentTime = () => Date.now();
export const dynamic = 'force-dynamic';

export default async function DocumentToolsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const flags = await toolFlags();
  if (!flags.document_tools_enabled) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="Document Tools" />;
  const actor = { userId: user.id };
  const ws = membership.workspace.id;
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab! : 'all';

  await purgeExpiredToolSessions(db(), storage(), actor, ws).catch(() => 0);
  const [active, activity, favorites, admin, costs, creditsOn, card] = await Promise.all([
    listActiveToolSessions(db(), actor, ws, 4).catch(() => []),
    listToolActivity(db(), actor, ws, 100).catch(() => []),
    listToolFavorites(db(), actor).catch(() => []),
    getToolsAdmin(db()),
    getCreditSettings(db()),
    isFeatureEnabled(db(), 'universal_document_credits_enabled', env().APP_ENV),
    getToolsCreditCard(db(), actor, ws),
  ]);
  const pricing = await activeServicePricing(db());

  const cards: ToolCard[] = TOOLS.map((t) => ({
    slug: t.slug,
    name: t.name,
    description: t.description,
    category: t.category,
    keywords: t.keywords,
    featured: Boolean(t.featured),
    available: toolAvailable(t, flags, admin.disabled),
    href: t.href ?? (t.workspace ? toolHref(t.slug) : null),
    icon: t.icon,
    iconColor: t.iconColor,
    beta: Boolean(t.beta),
    credits: t.workspace ? toolBaseCredits(pricing, t, costs) || null : null,
    charged: creditsOn,
    oneTimeCents: admin.oneTimeCents[t.slug] ?? null,
  }));

  const since = currentTime() - 30 * 86400_000;
  const recent = activity.filter((a) => a.createdAt.getTime() >= since);
  const runs = recent.filter((a) => a.status === 'succeeded');
  const creditsUsed = runs.reduce((n, a) => n + a.creditsCharged, 0);
  const byTool = new Map<string, number>();
  for (const a of runs) byTool.set(a.slug, (byTool.get(a.slug) ?? 0) + 1);
  const top = [...byTool.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const latest = activity.find((a) => a.status === 'succeeded' && a.available && a.isLatest);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Document Tools"
        description="Create, convert, edit, organize and secure your documents."
      />

      {flags.document_workspace_enabled ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-gold/60 bg-soft-gold/20">
          <div className="flex items-start gap-3">
            <Layers className="mt-0.5 size-5 text-gold" aria-hidden />
            <div>
              <p className="font-semibold text-heading">Document Workspace</p>
              <p className="text-sm">
                Upload once, then chain tools like Edit, Merge, Protect and Send for Signature
                without re-uploading.
              </p>
            </div>
          </div>
          <Link href="/app/tools/workspace" className={buttonClass('primary')}>
            Open Document Workspace <ArrowRight className="size-4" aria-hidden />
          </Link>
        </Card>
      ) : null}

      {latest ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-gold/60 bg-ivory">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 size-5 text-gold" aria-hidden />
            <div>
              <p className="font-semibold text-heading">Your latest result is ready</p>
              <p className="text-sm">
                {latest.title}: {activityLabel(latest.operation)}.
              </p>
            </div>
          </div>
          <Link
            href={`${toolHref(latest.slug)}?session=${latest.sessionId}`}
            className={buttonClass('primary')}
          >
            Open result <ArrowRight className="size-4" aria-hidden />
          </Link>
        </Card>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <ToolsGrid tools={cards} initialTab={tab} initialFavorites={favorites} />

        <div className="flex flex-col gap-6">
          <Card className="bg-primary text-white">
            <div className="flex items-start gap-3">
              <Coins className="mt-0.5 size-5 text-gold" aria-hidden />
              <div className="flex-1">
                <p className="font-semibold">Document Credits</p>
                {card.balance !== null ? (
                  <p className="mt-1 font-display text-3xl">
                    {card.balance.toLocaleString('en-US')}
                  </p>
                ) : null}
                {card.headline ? (
                  <p className="mt-1 text-sm text-white/80">{card.headline}</p>
                ) : null}
                {!creditsOn ? (
                  <p className="mt-2 text-xs text-white/70">
                    Tools are free in this preview. Credits are not charged yet.
                  </p>
                ) : null}
              </div>
            </div>
            {card.canBuy ? (
              <Link
                href="/app/billing#buy-credits-title"
                className="mt-4 inline-flex h-10 w-full items-center justify-center rounded-lg bg-gold text-sm font-semibold text-primary hover:opacity-90"
              >
                Buy Credits
              </Link>
            ) : null}
            <p className="mt-3 text-xs text-white/70">
              Signing credits are separate and are never used here.
            </p>
          </Card>

          <Card>
            <CardHeader title="How it works" />
            <ol className="flex flex-col gap-2 text-sm">
              {[
                'Choose a tool',
                'Upload a file or pick one of your documents',
                'Choose your settings and see the cost',
                'Process, then download, save to Documents or continue with another tool',
              ].map((s, i) => (
                <li key={s} className="flex gap-2">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-cream text-xs font-semibold text-heading">
                    {i + 1}
                  </span>
                  {s}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-slate-500">
              Originals are never changed. Signed documents stay intact.
            </p>
          </Card>

          <Card>
            <CardHeader
              title="Your usage"
              action={
                <Link href="/app/tools/activity" className="text-sm font-semibold text-primary">
                  View all
                </Link>
              }
            />
            <dl className="grid grid-cols-2 gap-y-1 text-sm">
              <dt>Runs (30 days)</dt>
              <dd className="text-right font-semibold text-heading">{runs.length}</dd>
              <dt>Credits used</dt>
              <dd className="text-right font-semibold text-heading">
                {creditsUsed.toLocaleString('en-US')}
              </dd>
            </dl>
            {top.length ? (
              <ul className="mt-3 flex flex-col gap-1 text-xs text-slate-600">
                {top.map(([tool, n]) => (
                  <li key={tool} className="flex justify-between">
                    <span>
                      {TOOLS.find((t) => t.slug === tool)?.name ?? TOOL_NAMES[tool] ?? tool}
                    </span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>

          {active.length ? (
            <Card>
              <CardHeader title="Continue working" />
              <ul className="flex flex-col divide-y divide-border">
                {active.map((s) => {
                  const slug = (s.draft as { slug?: string }).slug ?? s.tool;
                  return (
                    <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-heading">{s.title}</p>
                        <p className="text-xs text-slate-500">
                          {TOOLS.find((t) => t.slug === slug)?.name ?? s.tool}
                        </p>
                      </div>
                      <Link
                        href={`${toolHref(slug)}?session=${s.id}`}
                        className={buttonClass('secondary', 'sm')}
                      >
                        Continue
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
