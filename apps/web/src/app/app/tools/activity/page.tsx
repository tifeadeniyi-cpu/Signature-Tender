import Link from 'next/link';
import { notFound } from 'next/navigation';
import { hasPermission, listToolActivity, TOOLS } from '@st/core';
import { PageHeader } from '@/components/ui/page-header';
import { Card } from '@/components/ui/card';
import { Badge, EmptyState, PermissionDenied } from '@/components/ui/feedback';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { toolFlags } from '@/lib/document-tools';
import { ToolTabs } from '../_components/tool-tabs';
import { activityLabel, toolHref, TOOL_NAMES } from '../_components/labels';
import { History } from 'lucide-react';

export const metadata = { title: 'Recent Activity · Document Tools' };
export const dynamic = 'force-dynamic';

export default async function ToolActivityPage() {
  const flags = await toolFlags();
  if (!flags.document_tools_enabled) notFound();
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="Document Tools" />;
  const rows = await listToolActivity(db(), { userId: user.id }, membership.workspace.id, 100);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Recent Activity"
        description="Your Document Tools processing history. Only you can see it."
      />
      <ToolTabs active="activity" />
      {rows.length === 0 ? (
        <EmptyState icon={<History className="size-6" />} title="No activity yet">
          Results you create with Document Tools appear here.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-border bg-ivory text-xs tracking-wide text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3 font-semibold">Document</th>
                <th className="px-4 py-3 font-semibold">Tool</th>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Credits</th>
                <th className="px-4 py-3 font-semibold">Output</th>
                <th className="px-4 py-3 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.operationId}>
                  <td className="max-w-[220px] truncate px-4 py-3 font-medium text-heading">
                    {r.title}
                  </td>
                  <td className="px-4 py-3">
                    {TOOLS.find((t) => t.slug === r.slug)?.name ?? TOOL_NAMES[r.tool] ?? r.tool}
                    <span className="block text-xs text-slate-500">
                      {activityLabel(r.operation)}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {r.createdAt.toLocaleString('en-US', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </td>
                  <td className="px-4 py-3">
                    {r.status === 'succeeded' ? (
                      <Badge tone="success">Done</Badge>
                    ) : (
                      <Badge tone="error">Failed</Badge>
                    )}
                    {r.errorRef ? (
                      <span className="block text-xs text-slate-500">Ref {r.errorRef}</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">{r.creditsCharged}</td>
                  <td className="px-4 py-3">
                    {r.status === 'succeeded'
                      ? `${r.outputFiles && r.outputFiles > 1 ? `${r.outputFiles} files, ` : ''}${r.outputPages ?? 0} pages`
                      : '—'}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-3 text-sm font-semibold text-primary">
                      {r.available && r.isLatest && r.status === 'succeeded' ? (
                        <>
                          <Link href={`${toolHref(r.slug)}?session=${r.sessionId}`}>
                            View result
                          </Link>
                          <a
                            href={`/api/tools/sessions/${r.sessionId}/output?${r.outputFiles && r.outputFiles > 1 ? 'zip=1' : 'download=1'}`}
                          >
                            Download
                          </a>
                        </>
                      ) : r.available ? (
                        <Link href={`${toolHref(r.slug)}?session=${r.sessionId}`}>
                          Continue editing
                        </Link>
                      ) : (
                        <span className="font-normal text-slate-500">
                          Files removed after 24 hours
                        </span>
                      )}
                      {r.savedDocumentId && r.isLatest ? (
                        <Link href={`/app/documents/${r.savedDocumentId}`}>Saved document</Link>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
