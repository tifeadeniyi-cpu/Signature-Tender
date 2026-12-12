import {
  DOCUMENT_TYPES,
  getConfigValue,
  hasPermission,
  listTemplates,
  listDocuments,
} from '@st/core';
import { appV2Enabled } from '@/lib/app-v2';
import { OtherStarts } from './other-starts';
import { db } from '@/lib/db';
import { requireWorkspace } from '@/lib/session';
import { PageHeader } from '@/components/ui/page-header';
import { PermissionDenied } from '@/components/ui/feedback';
import { NewTemplateForm } from './new-template-form';

export const metadata = { title: 'New template' };

export default async function NewTemplatePage() {
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'templates.manage'))
    return <PermissionDenied what="create templates" />;
  const maxMb = await getConfigValue(db(), 'limits.max_upload_mb', 25);
  const { categories, rows } = await listTemplates(
    db(),
    { userId: user.id },
    membership.workspace.id,
  );
  const v2 = await appV2Enabled();
  const docs = v2
    ? (await listDocuments(db(), { userId: user.id }, membership.workspace.id).catch(() => []))
        .slice(0, 100)
        .map((d: { id: string; title: string }) => ({ id: d.id, title: d.title }))
    : [];
  const existing = rows
    .filter((r) => r.status !== 'archived')
    .map((r) => ({ id: r.id, title: r.title }));
  return (
    <div className={v2 ? 'mx-auto max-w-5xl' : 'mx-auto max-w-3xl'}>
      <PageHeader
        title="Create template"
        description="Upload the PDF. Next you'll name the roles (like Artist or Venue) and place their fields."
      />
      <NewTemplateForm
        maxMb={maxMb}
        types={DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
        categories={categories}
      />
      {v2 ? (
        <div className="mt-8">
          <h2 className="mb-3 font-display text-xl text-heading">Other ways to start</h2>
          <OtherStarts
            documents={docs}
            templates={existing}
            categories={categories}
            types={DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
          />
        </div>
      ) : null}
    </div>
  );
}
