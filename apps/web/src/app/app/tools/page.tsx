import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Clock, FileText, Wallet, ArrowRight, Sparkles } from 'lucide-react';
import {
  getBillingOverview,
  hasPermission,
  listActiveToolSessions,
  listDocuments,
  listToolActivity,
  purgeExpiredToolSessions,
  TOOLS,
  TOOL_CATEGORIES,
  toolAvailable,
} from '@st/core';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert, PermissionDenied } from '@/components/ui/feedback';
import { buttonClass } from '@/components/ui/button';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { toolFlags } from '@/lib/document-tools';
import { ToolsGrid, type ToolCard } from './_components/tools-grid';
import { ToolTabs } from './_components/tool-tabs';
import { activityLabel, toolHref, TOOL_NAMES } from './_components/labels';

export const metadata = { title: 'Document Tools' };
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
  const tab = TOOL_CATEGORIES.some((c) => c.key === sp.tab) ? sp.tab! : 'all';

  await purgeExpiredToolSessions(db(), storage(), actor, ws).catch(() => 0);
  const [active, activity, docs, billing] = await Promise.all([
    listActiveToolSessions(db(), actor, ws, 4).catch(() => []),
    listToolActivity(db(), actor, ws, 5).catch(() => []),
    listDocuments(db(), actor, ws).catch(() => []),
    getBillingOverview(db(), actor, ws).catch(() => null),
  ]);

  const cards: ToolCard[] = TOOLS.map((t) => ({
    slug: t.slug,
    name: t.name,
    description: t.description,
    category: t.category,
    keywords: t.keywords,
    featured: Boolean(t.featured),
    available: toolAvailable(t, flags),
    href: t.href ?? (t.workspace ? toolHref(t.slug) : null),
    plannedCredits: t.plannedCredits,
  }));
  const latest = activity.find((a) => a.status === 'succeeded' && a.available && a.isLatest);
  const recentDocs = docs.slice(0, 5);
  const signingCredits = billing ? billing.balances : null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Document Tools"
        description="Everything you need to prepare, edit, organize, and share your documents."
      />
      <ToolTabs active={tab} />
      <Alert tone="info">
        Staging preview. Tools marked Free cost nothing while Document Credits are being built. Your
        signing credits are separate and are never used here.
      </Alert>

      {latest ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-gold/60 bg-ivory">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 size-5 text-gold" aria-hidden />
            <div>
              <p className="font-semibold text-heading">Your PDF is ready</p>
              <p className="text-sm">
                {latest.title}: {activityLabel(latest.operation)}. Would you like to send it for
                signature?
              </p>
            </div>
          </div>
          <Link
            href={`${toolHref(latest.tool)}?session=${latest.sessionId}`}
            className={buttonClass('primary')}
          >
            Open result <ArrowRight className="size-4" aria-hidden />
          </Link>
        </Card>
      ) : null}

      <ToolsGrid tools={cards} category={tab} />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title="Continue working" />
          {active.length === 0 ? (
            <p className="text-sm">Nothing in progress. Open a tool to start.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {active.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-heading">{s.title}</p>
                    <p className="text-xs text-slate-500">
                      {TOOL_NAMES[s.tool] ?? s.tool} · {s.inputs.length} file
                      {s.inputs.length === 1 ? '' : 's'}
                    </p>
                  </div>
                  <Link
                    href={`${toolHref(s.tool)}?session=${s.id}`}
                    className={buttonClass('secondary', 'sm')}
                  >
                    Continue
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Recent tool activity"
            action={
              <Link href="/app/tools/activity" className="text-sm font-semibold text-primary">
                View all
              </Link>
            }
          />
          {activity.length === 0 ? (
            <p className="text-sm">No processing yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {activity.map((a) => (
                <li key={a.operationId} className="flex items-start gap-3 py-2">
                  <Clock className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-heading">{a.title}</p>
                    <p className="text-xs text-slate-500">
                      {activityLabel(a.operation)} · {a.status === 'failed' ? 'Failed' : 'Done'} ·{' '}
                      {a.createdAt.toLocaleString('en-US', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title="Available credits" />
            <div className="flex items-start gap-3">
              <Wallet className="mt-0.5 size-5 text-primary" aria-hidden />
              <div className="text-sm">
                <p>
                  <span className="font-semibold text-heading">Document Credits:</span> not active
                  yet. Organize and compress tools are free in this preview.
                </p>
                <p className="mt-2">
                  <span className="font-semibold text-heading">Signing credits:</span>{' '}
                  {signingCredits
                    ? signingCredits.unlimited
                      ? 'unlimited (complimentary workspace)'
                      : `${signingCredits.available} available`
                    : 'see Billing & Credits'}{' '}
                  · used only for signing requests.
                </p>
              </div>
            </div>
          </Card>
          <Card>
            <CardHeader title="Recent documents" />
            {recentDocs.length === 0 ? (
              <p className="text-sm">No documents yet.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {recentDocs.map((d) => (
                  <li key={d.id} className="flex items-center gap-2 text-sm">
                    <FileText className="size-4 shrink-0 text-slate-400" aria-hidden />
                    <Link href={`/app/documents/${d.id}`} className="truncate hover:underline">
                      {d.title}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
