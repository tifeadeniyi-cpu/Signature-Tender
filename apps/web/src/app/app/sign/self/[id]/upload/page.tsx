import Link from 'next/link';
import { FileText } from 'lucide-react';
import { flagSelfSignReplacement, selfSignPriceLabelSafe } from './helpers';
import { buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { ReplaceDocument } from '@/components/documents/replace-document';
import { SignHeader } from '../../_components/header';
import { SelfSignGuide } from '../../_components/guide';
import { FirstPagePreview } from '../../_components/first-page';
import { loadWizard } from '../../_components/load';

export const metadata = { title: 'Upload Document' };

const size = (b: number) =>
  b > 1024 * 1024
    ? `${(b / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(b / 1024))} KB`;

export default async function UploadStepPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let { w, states } = await loadWizard(id, 0);
  // After a replacement, keep every placement but flag it for a check (once).
  if (
    w.session.status === 'draft' &&
    w.file &&
    w.session.sourceSha256 &&
    w.session.sourceSha256 !== w.file.sha256 &&
    w.session.fields.some((f) => !f.needsReview)
  ) {
    await flagSelfSignReplacement(id);
    ({ w, states } = await loadWizard(id, 0));
  }
  const locked = w.session.status !== 'draft';
  return (
    <div className="mx-auto max-w-7xl">
      <SignHeader documentId={id} states={states} />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section
          aria-labelledby="doc-title"
          className="rounded-2xl border border-border bg-white p-6 shadow-card"
        >
          <h2 id="doc-title" className="font-display text-2xl text-heading">
            Your document
          </h2>
          {w.file ? (
            <div className="mt-4 flex flex-col gap-6 sm:flex-row">
              <FirstPagePreview src={`/api/documents/${id}/file`} title={w.document.title} />
              <div className="flex flex-1 flex-col gap-3">
                <div className="flex items-center gap-2">
                  <FileText className="size-5 text-primary" aria-hidden />
                  <p className="font-semibold text-heading">{w.file.filename}</p>
                </div>
                <dl className="grid grid-cols-2 gap-y-1 text-sm">
                  <dt className="text-slate-text">File type</dt>
                  <dd>PDF</dd>
                  <dt className="text-slate-text">Pages</dt>
                  <dd>{w.file.pageCount}</dd>
                  <dt className="text-slate-text">File size</dt>
                  <dd>{size(w.file.sizeBytes)}</dd>
                  <dt className="text-slate-text">Version</dt>
                  <dd>{w.file.version}</dd>
                </dl>
                {w.session.fields.length && !locked ? (
                  <Alert tone="info">
                    Replacing the file keeps your {w.session.fields.length} placed field
                    {w.session.fields.length === 1 ? '' : 's'} and your signature; you will be asked
                    to check the placements on the new file.
                  </Alert>
                ) : null}
                {w.session.reviewRequired ? (
                  <Alert tone="warning">
                    The file was replaced. Check your fields in Add Signature.
                  </Alert>
                ) : null}
                <div className="mt-auto flex flex-wrap gap-2">
                  {!locked ? (
                    <ReplaceDocument documentId={id} afterHref={`/app/sign/self/${id}/upload`} />
                  ) : null}
                  <Link
                    href={`/app/sign/self/${id}/${locked ? 'complete' : 'signature'}`}
                    className={buttonClass('gold')}
                  >
                    {locked ? 'View signed document' : 'Continue to Add Signature'}
                  </Link>
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm">This draft has no file yet.</p>
          )}
        </section>
        <SelfSignGuide priceNote={await selfSignPriceLabelSafe()} />
      </div>
    </div>
  );
}
