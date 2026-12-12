import { notFound } from 'next/navigation';
import {
  buyRateFor,
  hasPermission,
  isFeatureEnabled,
  toolAvailable,
  TOOLS,
  getToolsAdmin,
} from '@st/core';
import { PermissionDenied } from '@/components/ui/feedback';
import { requireWorkspace } from '@/lib/session';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { toolFlags } from '@/lib/document-tools';
import { WorkflowBuilder } from './workflow-builder';

export const metadata = { title: 'Multi-tool workflow' };
export const dynamic = 'force-dynamic';

export default async function WorkflowPage() {
  const flags = await toolFlags();
  if (!flags.document_tools_enabled) notFound();
  const { membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="Document Tools" />;
  const admin = await getToolsAdmin(db());
  const available = [
    'edit',
    'watermark',
    'page-numbers',
    'rotate',
    'compress',
    'ocr',
    'protect',
  ].filter((slug) => {
    const t = TOOLS.find((x) => x.slug === slug);
    return t && toolAvailable(t, flags, admin.disabled);
  });
  const creditsOn = await isFeatureEnabled(
    db(),
    'universal_document_credits_enabled',
    env().APP_ENV,
  );
  const buyRate = creditsOn
    ? await buyRateFor(db(), membership.workspace.id).catch(() => null)
    : null;
  return <WorkflowBuilder available={available} buyRate={buyRate} />;
}
