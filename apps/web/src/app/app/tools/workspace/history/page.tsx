import Link from 'next/link';
import { notFound } from 'next/navigation';
import { History, Plus } from 'lucide-react';
import { TOOLS, hasPermission, listWorkflows, purgeExpiredWorkflows } from '@st/core';
import { PageHeader } from '@/components/ui/page-header';
import { Card } from '@/components/ui/card';
import { Badge, EmptyState, PermissionDenied } from '@/components/ui/feedback';
import { buttonClass } from '@/components/ui/button';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { toolFlags } from '@/lib/document-tools';
import { DeleteWorkflowButton } from './delete-button';

export const metadata = { title: 'Workflow History · Document Workspace' };
export const dynamic = 'force-dynamic';

const STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'warning' | 'error' }> =
  {
    draft: { label: 'Draft', tone: 'neutral' },
    running: { label: 'Running', tone: 'warning' },
    partial: { label: 'Partly done', tone: 'warning' },
    completed: { label: 'Completed', tone: 'success' },
    failed: { label: 'Failed', tone: 'error' },
  };

export default async function WorkflowHistoryPage() {
  const flags = await toolFlags();
  if (!flags.document_tools_enabled || !flags.document_workspace_enabled) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="the Document Workspace" />;
  const actor = { userId: user.id };
  await purgeExpiredWorkflows(db(), storage(), actor, membership.workspace.id).catch(() => 0);
  const rows = await listWorkflows(db(), actor, membership.workspace.id, 100);
  const name = (slug: string) => TOOLS.find((t) => t.slug === slug)?.name ?? slug;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workflow History"
        description="Your Document Workspace workflows. Only you can see them. Working files are kept for a limited time; save results to Documents to keep them."
        actions={
          <Link href="/app/tools/workspace" className={buttonClass('primary')}>
            <Plus className="size-4" aria-hidden /> New workflow
          </Link>
        }
      />
      {rows.length === 0 ? (
        <EmptyState icon={<History className="size-6" />} title="No workflows yet">
          Workflows you start in the Document Workspace appear here.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-border bg-ivory text-xs tracking-wide text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3 font-semibold">Workflow</th>
                <th className="px-4 py-3 font-semibold">Tools</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Credits charged</th>
                <th className="px-4 py-3 font-semibold">Last change</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => {
                const st = STATUS[w.status] ?? STATUS.draft!;
                return (
                  <tr key={w.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3">
                      <Link
                        href={`/app/tools/workspace?w=${w.id}`}
                        className="font-semibold text-heading hover:underline"
                      >
                        {w.title || 'Untitled workflow'}
                      </Link>
                      {w.outputFiles ? (
                        <span className="block text-xs text-slate-500">
                          {w.outputFiles} result file{w.outputFiles === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {w.tools.length ? w.tools.map(name).join(' → ') : '–'}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-heading">
                      {w.creditsCharged.toLocaleString('en-US')}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {new Date(w.updatedAt).toLocaleString('en-US', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <DeleteWorkflowButton id={w.id} title={w.title || 'Untitled workflow'} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
