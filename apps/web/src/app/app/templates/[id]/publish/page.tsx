import Link from 'next/link';
import { checkTemplate } from '@st/core';
import { loadTemplatePage } from '@/lib/templates';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/feedback';
import { PdfPages } from '@/components/documents/pdf-pages';
import { PublishPanel } from '../overview-client';

export const metadata = { title: 'Preview and publish' };

export default async function TemplatePublish({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadTemplatePage(id);
  const v = data.working;
  const issues = data.draft ? checkTemplate(data.draft) : [];
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="rounded-2xl bg-cream/60 p-3" data-testid="template-preview-pages">
        <PdfPages src={`/api/templates/${id}/file`} maxWidth={760} />
      </div>
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader title="Summary" />
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-slate-text">Pages</dt>
            <dd className="text-heading">{v.pageCount}</dd>
            <dt className="text-slate-text">Roles</dt>
            <dd className="text-heading">
              {v.recipients.map((r) => r.label).join(', ') || 'None yet'}
            </dd>
            <dt className="text-slate-text">Signing</dt>
            <dd className="text-heading">{v.signingOrderEnabled ? 'In order' : 'Any order'}</dd>
            <dt className="text-slate-text">Fields</dt>
            <dd className="text-heading">{v.fields.length}</dd>
            <dt className="text-slate-text">Fill-in details</dt>
            <dd className="text-heading">{v.variables.length}</dd>
          </dl>
        </Card>
        {data.draft && data.canEdit ? (
          <Card>
            <CardHeader
              title="Publish"
              description="Publishing freezes this version. Later edits start a new draft; documents keep the version they came from."
            />
            <PublishPanel
              templateId={id}
              issues={issues}
              canDiscard={Boolean(data.template.publishedVersion)}
            />
          </Card>
        ) : (
          <Alert tone="info">
            {data.draft
              ? 'You can view this template but not publish it.'
              : `Version ${data.template.publishedVersion} is published and has no unpublished changes.`}{' '}
            <Link href={`/app/templates/${id}`} className="font-semibold underline">
              Back to details
            </Link>
          </Alert>
        )}
      </div>
    </div>
  );
}
