import { notFound } from 'next/navigation';
import { AppError, WORKFLOW_TOOLS, getWorkflowView, hasPermission, listDocuments } from '@st/core';
import { PermissionDenied } from '@/components/ui/feedback';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { toolFlags, toolRunOptions, toolUploadLimits } from '@/lib/document-tools';
import { DocumentWorkspace } from './_components/workspace';
import type { WorkflowView } from './_components/api';

export const metadata = { title: 'Document Workspace' };
export const dynamic = 'force-dynamic';

/**
 * Document Workspace: upload once, chain tools, run one step or the whole workflow. `?w=` opens a
 * saved workflow (it autosaves), `?tool=` preselects a tool for a new one.
 */
export default async function DocumentWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const flags = await toolFlags();
  if (!flags.document_tools_enabled || !flags.document_workspace_enabled) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="the Document Workspace" />;
  const actor = { userId: user.id };
  const sp = await searchParams;

  let initial: WorkflowView | null = null;
  if (sp.w) {
    try {
      const v = await getWorkflowView(db(), actor, sp.w, toolRunOptions());
      // Same JSON shape the browser gets from the API (dates as strings).
      if (v.workspaceId === membership.workspace.id) initial = JSON.parse(JSON.stringify(v));
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  }
  const [limits, docs] = await Promise.all([
    toolUploadLimits(),
    listDocuments(db(), actor, membership.workspace.id).catch(() => []),
  ]);
  const tool = WORKFLOW_TOOLS.find((t) => t.slug === sp.tool)?.slug ?? null;
  return (
    <DocumentWorkspace
      key={initial?.id ?? 'new'}
      initial={initial}
      initialTool={tool}
      startDocumentId={
        !initial && sp.document && /^[0-9a-f-]{36}$/i.test(sp.document) ? sp.document : null
      }
      documents={docs.slice(0, 200).map((d) => ({ id: d.id, title: d.title }))}
      maxMb={limits.maxMb}
    />
  );
}
