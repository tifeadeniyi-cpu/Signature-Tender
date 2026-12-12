import { notFound } from 'next/navigation';
import {
  AppError,
  findTool,
  getToolSession,
  getToolsAdmin,
  hasPermission,
  listDocuments,
  toolAvailable,
} from '@st/core';
import { PermissionDenied } from '@/components/ui/feedback';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { sessionView, toolFlags, toolUploadLimits } from '@/lib/document-tools';
import { ToolWorkspace, type Tool } from '../_components/tool-workspace';
import { ToolRunner, type RunnerTool } from '../_components/tool-runner';

const LEGACY = ['merge', 'split', 'organize', 'compress'];

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ tool: string }> }) {
  const t = findTool((await params).tool);
  return { title: t ? `${t.name} · Document Tools` : 'Document Tools' };
}

export default async function ToolPage({
  params,
  searchParams,
}: {
  params: Promise<{ tool: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const flags = await toolFlags();
  const def = findTool((await params).tool);
  const admin = await getToolsAdmin(db());
  if (!def || !def.workspace || !toolAvailable(def, flags, admin.disabled)) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="Document Tools" />;
  const actor = { userId: user.id };
  const sp = await searchParams;

  let initial = null;
  if (sp.session) {
    try {
      const s = await getToolSession(db(), actor, sp.session);
      if (
        s.tool === def.workspace &&
        s.workspaceId === membership.workspace.id &&
        ((s.draft as { slug?: string }).slug ?? def.slug) === def.slug
      )
        initial = sessionView(s);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  }
  const [limits, docs] = await Promise.all([
    toolUploadLimits(),
    listDocuments(db(), actor, membership.workspace.id).catch(() => []),
  ]);
  const docOptions = docs.slice(0, 50).map((d) => ({ id: d.id, title: d.title }));
  if (!LEGACY.includes(def.workspace))
    return (
      <ToolRunner
        key={initial?.id ?? 'new'}
        def={{
          tool: def.workspace as RunnerTool,
          slug: def.slug,
          name: def.name,
          description: def.description,
          mode: def.mode,
          aiAction: def.aiAction,
          accepts: def.accepts,
          multiple: Boolean(def.multiple),
          beta: Boolean(def.beta),
        }}
        initial={initial}
        maxMb={limits.maxMb}
        documents={docOptions}
        startDocumentId={sp.document ?? null}
        paidReturn={sp.paid === '1'}
      />
    );
  return (
    <ToolWorkspace
      key={initial?.id ?? 'new'}
      tool={def.workspace as Tool}
      mode={def.mode}
      slug={def.slug}
      name={def.name}
      initial={initial}
      maxMb={limits.maxMb}
      documents={docOptions}
      startDocumentId={sp.document ?? null}
    />
  );
}
