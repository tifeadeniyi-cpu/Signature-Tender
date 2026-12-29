import { loadTemplatePage } from '@/lib/templates';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/feedback';
import { PdfPages } from '@/components/documents/pdf-pages';
import { ReplaceDocument } from '@/components/documents/replace-document';

export const metadata = { title: 'Template document' };

export default async function TemplateDocument({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadTemplatePage(id);
  const v = data.working;
  const review = v.fields.filter((f) => (f as { reviewRequired?: boolean }).reviewRequired).length;
  const editable = data.canEdit && data.template.status !== 'archived';
  return (
    <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="h-fit">
        <CardHeader title="Source document" description="The PDF this template is built on." />
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-text">File</dt>
          <dd className="truncate text-heading">{v.originalFilename}</dd>
          <dt className="text-slate-text">Pages</dt>
          <dd className="text-heading">{v.pageCount}</dd>
          <dt className="text-slate-text">Version</dt>
          <dd className="text-heading">
            {v.version}
            {v.publishedAt ? ' (published)' : ' (draft)'}
          </dd>
        </dl>
        {review ? (
          <Alert tone="warning" className="mt-3">
            {review} field{review === 1 ? '' : 's'} need{review === 1 ? 's' : ''} checking after the
            document was replaced. Open Field Placement and Fill-in Details to confirm them.
          </Alert>
        ) : null}
        {editable ? (
          <div className="mt-4">
            <ReplaceDocument
              documentId={id}
              endpoint={`/api/templates/${id}/replace`}
              afterHref={`/app/templates/${id}/document`}
            />
            <p className="mt-2 text-xs text-slate-text">
              Replacing changes only the unpublished draft. Published versions, and documents
              already created from them, stay exactly as they are.
            </p>
          </div>
        ) : null}
      </Card>
      <div className="rounded-2xl bg-cream/60 p-3">
        <PdfPages src={`/api/templates/${id}/file`} maxWidth={760} />
      </div>
    </div>
  );
}
