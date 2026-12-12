import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  CircleCheck,
  Clock,
  Download,
  FileCheck2,
  FolderOpen,
  PenLine,
  ScrollText,
} from 'lucide-react';
import { buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { AutoRefresh } from '@/app/app/billing/return/auto-refresh';
import { SignHeader } from '../../_components/header';
import { loadWizard } from '../../_components/load';
import { FirstPagePreview } from '../../_components/first-page';
import { RetryFinalize, ShareCopy } from '../../_components/complete-actions';

export const metadata = { title: 'Complete' };

const dfmt = (d: Date, tz: string | null) =>
  new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz ?? 'UTC',
    timeZoneName: 'short',
  }).format(d);

export default async function CompletePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { w, states } = await loadWizard(id, 3);
  const r = w.request;
  if (!r || (w.session.status !== 'completed' && r.recipientStatus !== 'signed'))
    redirect(`/app/sign/self/${id}/review`);
  const finished = r.status === 'completed' && Boolean(r.signedFileId);
  const failed = r.status === 'finalization_failed';
  return (
    <div className="mx-auto max-w-7xl">
      <SignHeader
        documentId={id}
        states={finished ? states : [states[0], states[1], 'completed', 'current']}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="rounded-2xl border border-border bg-white p-6 shadow-card">
          {finished ? (
            <div className="flex items-start gap-3">
              <CircleCheck className="size-10 shrink-0 text-success" aria-hidden />
              <div>
                <h2 className="font-display text-3xl text-heading">Document Signed Successfully</h2>
                <p className="mt-1 text-sm">Your document has been signed and completed.</p>
                {r.isTest ? (
                  <p className="mt-1 text-xs font-semibold text-amber-700">
                    Test signature: this copy is marked as a test.
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3">
              <Clock className="size-10 shrink-0 text-primary" aria-hidden />
              <div>
                <h2 className="font-display text-2xl text-heading">
                  Signed — finishing your document
                </h2>
                <p className="mt-1 text-sm" role="status">
                  Your signature is recorded. The signed PDF and certificate are still being
                  prepared; nothing will be signed or charged again.
                </p>
                {failed ? (
                  <div className="mt-3">
                    <Alert tone="warning" className="mb-2">
                      Finishing the document did not complete. You can try again safely.
                    </Alert>
                    <RetryFinalize documentId={id} requestId={r.id} />
                  </div>
                ) : (
                  <AutoRefresh />
                )}
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-col gap-6 sm:flex-row">
            {finished ? (
              <FirstPagePreview
                src={`/api/requests/${r.id}/file?kind=signed&view=1`}
                title={`${w.document.title} (signed)`}
                width={240}
              />
            ) : null}
            <dl className="grid flex-1 grid-cols-2 content-start gap-y-2 text-sm">
              <dt className="text-slate-text">Document</dt>
              <dd className="font-semibold text-heading">{w.document.title}</dd>
              <dt className="text-slate-text">Signed</dt>
              <dd>{r.signedAt ? dfmt(r.signedAt, r.signerTimeZone) : '—'}</dd>
              <dt className="text-slate-text">Status</dt>
              <dd>
                {finished
                  ? 'Completed'
                  : failed
                    ? 'Finishing failed — retry available'
                    : 'Signed, finishing'}
              </dd>
              <dt className="text-slate-text">Document ID</dt>
              <dd className="break-all font-mono text-xs">{w.document.id}</dd>
              <dt className="text-slate-text">Pages</dt>
              <dd>{w.file?.pageCount ?? '—'}</dd>
              <dt className="text-slate-text">Certificate</dt>
              <dd>
                {r.certificateFileId
                  ? `Available${r.certificateNumber ? ` (${r.certificateNumber})` : ''}`
                  : 'Pending'}
              </dd>
            </dl>
          </div>

          {finished ? (
            <>
              <div className="mt-6 flex flex-wrap gap-2">
                <a href={`/api/requests/${r.id}/file?kind=signed`} className={buttonClass('gold')}>
                  <Download className="size-4" aria-hidden /> Download Signed Document
                </a>
                <Link href={`/app/documents/${id}`} className={buttonClass('secondary')}>
                  <FolderOpen className="size-4" aria-hidden /> Save to My Documents
                </Link>
                <Link href="/app/sign/self" className={buttonClass('secondary')}>
                  <PenLine className="size-4" aria-hidden /> Sign Another Document
                </Link>
              </div>
              <p className="mt-2 text-xs text-slate-text">
                Your signed document is already saved in Documents; Save to My Documents opens it
                there.
              </p>
              <h3 className="mt-6 text-sm font-semibold uppercase tracking-wide text-slate-text">
                More actions
              </h3>
              <div className="mt-2 flex flex-wrap gap-2">
                <Link href={`/app/documents/${id}`} className={buttonClass('ghost')}>
                  Open in Documents
                </Link>
                <Link href={`/app/documents/${id}?tab=activity`} className={buttonClass('ghost')}>
                  <ScrollText className="size-4" aria-hidden /> View Audit Details
                </Link>
                {r.certificateFileId ? (
                  <a
                    href={`/api/requests/${r.id}/file?kind=certificate&view=1`}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonClass('ghost')}
                  >
                    <FileCheck2 className="size-4" aria-hidden /> View Certificate
                  </a>
                ) : null}
                <ShareCopy documentId={id} />
              </div>
            </>
          ) : null}
        </section>
        <aside className="flex flex-col gap-4">
          <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
            <h2 className="font-display text-xl text-heading">What&apos;s Next?</h2>
            <ul className="mt-3 flex flex-col gap-3 text-sm">
              <li>
                <p className="font-semibold text-heading">Download or Save a Copy</p>
                <p>Keep a signed version for your records.</p>
              </li>
              <li>
                <Link href="/app/documents" className="font-semibold text-primary underline">
                  Manage in Documents
                </Link>
                <p>Find and organize your completed documents.</p>
              </li>
              <li>
                <Link href="/app/sign/self" className="font-semibold text-primary underline">
                  Sign Another Document
                </Link>
                <p>Start a new workflow.</p>
              </li>
            </ul>
          </section>
          <section className="rounded-2xl border border-border bg-white p-5 text-sm shadow-card">
            <h2 className="font-display text-lg text-heading">Your signed record</h2>
            <ul className="mt-2 list-disc pl-4">
              <li>The signed PDF cannot be edited. To change it, sign a new copy.</li>
              <li>
                The Certificate of Completion lists the signing events and the document’s
                fingerprint (SHA-256).
              </li>
              <li>The audit trail is tamper-evident.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
