import { notFound } from 'next/navigation';
import {
  AppError,
  findTool,
  getToolSession,
  hasPermission,
  listDocuments,
  toolAvailable,
} from '@st/core';
import { PermissionDenied } from '@/components/ui/feedback';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { sessionView, toolFlags, toolUploadLimits } from '@/lib/document-tools';
import { ToolWorkspace } from '../_components/tool-workspace';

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
  if (!def || !def.workspace || !toolAvailable(def, flags)) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="Document Tools" />;
  const actor = { userId: user.id };
  const sp = await searchParams;

  let initial = null;
  if (sp.session) {
    try {
      const s = await getToolSession(db(), actor, sp.session);
      if (s.tool === def.workspace && s.workspaceId === membership.workspace.id)
        initial = sessionView(s);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  }
  const [limits, docs] = await Promise.all([
    toolUploadLimits(),
    listDocuments(db(), actor, membership.workspace.id).catch(() => []),
  ]);
  return (
    <ToolWorkspace
      key={initial?.id ?? 'new'}
      tool={def.workspace}
      mode={def.mode}
      slug={def.slug}
      name={def.name}
      initial={initial}
      maxMb={limits.maxMb}
      documents={docs.slice(0, 50).map((d) => ({ id: d.id, title: d.title }))}
      startDocumentId={sp.document ?? null}
    />
  );
}
