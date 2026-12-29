import Link from 'next/link';
import { DOCUMENT_TYPES, getEffectiveSigningRewardPolicy } from '@st/core';
import { appV2Enabled } from '@/lib/app-v2';
import { db } from '@/lib/db';
import { Alert } from '@/components/ui/feedback';
import { ReplaceDocument } from '@/components/documents/replace-document';
import { signersEditorProps } from '../signers/editor-props';
import { StepOneRecipientsAndOptions } from './step-one';
import { loadPreparation } from '@/lib/documents';
import { PrepareHeader } from '@/components/documents/prepare-header';
import { Card, CardHeader } from '@/components/ui/card';
import { PdfPages } from '@/components/documents/pdf-pages';
import { saveDetailsAction } from '../../../actions';
import { DetailsForm } from './details-form';

export const metadata = { title: 'Document details' };

export default async function DocumentStep({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ contact?: string; email?: string; replaced?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const data = await loadPreparation(id);
  const { document: doc, file } = data;
  if (await appV2Enabled()) {
    const policy = await getEffectiveSigningRewardPolicy(db());
    const review = data.fields.filter((f) => f.reviewRequired).length;
    return (
      <div className="flex flex-col gap-6">
        <PrepareHeader
          documentId={id}
          title={doc.title}
          status={doc.status}
          step="document"
          canEdit={data.canEdit}
        />
        {review ? (
          <div data-testid="review-banner">
            <Alert tone="warning">
              {sp.replaced ? 'Document replaced. ' : ''}
              {review} field{review === 1 ? '' : 's'} need{review === 1 ? 's' : ''} their placement
              checked before you can send.{' '}
              <Link
                href={`/app/documents/${id}/prepare/fields`}
                className="font-semibold underline"
              >
                View impacted items
              </Link>
            </Alert>
          </div>
        ) : null}
        <div className="grid gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader title="Document details" />
              <DetailsForm
                action={saveDetailsAction.bind(null, id)}
                title={doc.title}
                documentType={doc.documentType ?? ''}
                types={DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
                disabled={!data.canEdit}
              />
              {file ? (
                <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4 text-xs">
                  <p className="truncate text-heading" title={file.originalFilename}>
                    {file.originalFilename} · {file.pageCount} page{file.pageCount === 1 ? '' : 's'}
                  </p>
                  <ReplaceDocument documentId={id} disabled={!data.canEdit} />
                </div>
              ) : null}
            </Card>
            <Card>
              <CardHeader title="Preview" />
              <div className="max-h-96 overflow-y-auto rounded-xl bg-primary-surface/50 p-2">
                <PdfPages src={`/api/documents/${id}/file`} />
              </div>
            </Card>
          </div>
          <StepOneRecipientsAndOptions
            documentId={id}
            disabled={!data.canEdit}
            editor={await signersEditorProps(id, data, sp)}
            policy={policy}
            senderEmail={data.user.email}
            initialSignIn={doc.settings.requireAccountSignIn}
            initialSubject={doc.settings.emailSubject ?? ''}
            initialMessage={doc.emailMessage ?? ''}
            defaultSubject={`Please sign: ${doc.title}`}
          />
        </div>
      </div>
    );
  }
  return (
    <>
      <PrepareHeader
        documentId={id}
        title={doc.title}
        status={doc.status}
        step="document"
        canEdit={data.canEdit}
        selfSign={data.selfSign}
      />
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <Card className="h-fit">
          <CardHeader title="Details" />
          <DetailsForm
            action={saveDetailsAction.bind(null, id)}
            title={doc.title}
            documentType={doc.documentType ?? ''}
            types={DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            disabled={!data.canEdit}
            nextHref={`/app/documents/${id}/prepare/${data.selfSign ? 'fields' : 'signers'}`}
            nextLabel={data.selfSign ? 'Next: Place your signature' : 'Next: Signers'}
          />
          {file ? (
            <dl className="mt-6 grid grid-cols-2 gap-2 border-t border-border pt-4 text-xs">
              <dt>File</dt>
              <dd className="truncate text-heading">{file.originalFilename}</dd>
              <dt>Pages</dt>
              <dd className="text-heading">{file.pageCount}</dd>
              <dt>Size</dt>
              <dd className="text-heading">{(file.sizeBytes / 1024 / 1024).toFixed(2)} MB</dd>
              <dt>SHA-256</dt>
              <dd className="truncate font-mono text-heading" title={file.sha256}>
                {file.sha256.slice(0, 16)}…
              </dd>
            </dl>
          ) : null}
        </Card>
        <div className="min-w-0 rounded-2xl bg-primary-surface/50 p-4 pb-8">
          <PdfPages src={`/api/documents/${id}/file`} />
        </div>
      </div>
    </>
  );
}
