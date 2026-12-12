import { redirect } from 'next/navigation';
import {
  formatCreditMoney,
  getSpecializedNotice,
  isFeatureEnabled,
  selfSignDisclosure,
  selfSignQuote,
} from '@st/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { liveSendingEnabled } from '@/lib/billing';
import { Alert } from '@/components/ui/feedback';
import { SignHeader } from '../../_components/header';
import { loadWizard } from '../../_components/load';
import { ReviewDocument, ReviewPanel, type ReviewData } from '../../_components/review-panel';

export const metadata = { title: 'Review & Sign' };

const size = (b: number) =>
  b > 1024 * 1024
    ? `${(b / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(b / 1024))} KB`;
const dfmt = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});
const LABEL: Record<string, string> = {
  signature: 'Signature',
  initials: 'Initials',
  date_signed: 'Date',
  name: 'Name',
  text: 'Text',
  checkbox: 'Checkmark',
};

export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ paid?: string; checkout?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { w, states, user, membership } = await loadWizard(id, 2);
  if (w.session.status === 'completed') redirect(`/app/sign/self/${id}/complete`);
  if (!w.file) redirect(`/app/sign/self/${id}/upload`);
  // Placements changed since they were last confirmed: confirm them on Add Signature first.
  if (w.session.step === 'signature' || w.session.step === 'upload')
    redirect(`/app/sign/self/${id}/signature`);
  const [live, test, credits, disclosure, notice] = await Promise.all([
    liveSendingEnabled(),
    isFeatureEnabled(db(), 'test_signing', env().APP_ENV),
    isFeatureEnabled(db(), 'universal_document_credits_enabled', env().APP_ENV),
    selfSignDisclosure(db()),
    getSpecializedNotice(db()),
  ]);
  const quote = await selfSignQuote(db(), { userId: user.id }, w.document.workspaceId, {
    creditsEnabled: credits,
  });
  const paid = Boolean(w.request && ['sent', 'viewed', 'in_progress'].includes(w.request.status));
  const options: ReviewData['payment']['options'] = [];
  if (quote.complimentary && live)
    options.push({
      value: 'complimentary',
      label: 'Included',
      detail: 'Your workspace signs at no charge.',
    });
  else if (live) {
    if (paid)
      options.push({
        value: 'card',
        label: 'Paid',
        detail: 'Payment confirmed for this document.',
      });
    else {
      if (quote.credits)
        options.push({
          value: 'credits',
          label: `Use ${quote.credits.cost.toLocaleString('en-US')} Document Credits`,
          detail: `${quote.credits.available.toLocaleString('en-US')} available. Reference value ${formatCreditMoney(quote.credits.cost, 'USD')}.${quote.credits.status === 'proposed' ? ' Proposed cost (staging).' : ''}`,
          disabled: quote.credits.sufficient
            ? undefined
            : `Not enough credits (${quote.credits.available.toLocaleString('en-US')} available). Buy credits in Billing & Credits.`,
        });
      options.push({
        value: 'card',
        label: `Pay Per Use — ${quote.payPerUse.label}`,
        detail:
          'One-time card payment with Stripe. Applicable tax is shown at checkout. You come back here to sign.',
      });
    }
  } else if (test)
    options.push({
      value: 'test',
      label: 'Test signature (free)',
      detail:
        'Real signing is not switched on here, so this document is signed as a test and marked as one.',
    });
  else
    options.push({
      value: 'test',
      label: 'Signing unavailable',
      detail: '',
      disabled: 'Signing is not switched on here yet.',
    });

  const fields = w.session.fields;
  const completion = fields.map((f) => {
    const done =
      f.type === 'signature'
        ? Boolean(w.session.signature)
        : f.type === 'initials'
          ? Boolean(w.session.initials)
          : f.type === 'date_signed'
            ? true
            : f.type === 'checkbox'
              ? !f.required || f.value === 'true'
              : !f.required || Boolean((f.value ?? '').trim());
    return {
      label: `${LABEL[f.type]} (page ${f.page})${f.type === 'date_signed' ? ' — filled when you sign' : ''}`,
      done: done && !f.needsReview,
      href: `/app/sign/self/${id}/signature`,
    };
  });
  const data: ReviewData = {
    documentId: id,
    revision: w.session.revision,
    ready: w.readiness.length === 0 && options.some((o) => !o.disabled),
    issues: w.readiness.map((r) => ({
      key: r.key,
      message: r.message,
      href: `/app/sign/self/${id}/${r.step}`,
    })),
    summary: {
      name: w.document.title,
      type: 'PDF',
      size: size(w.file.sizeBytes),
      pages: w.file.pageCount,
      prepared: `${dfmt.format(w.session.updatedAt)} UTC`,
      version: w.file.version,
      workspace: membership.workspace.name,
    },
    signer: {
      name: w.me.name,
      email: w.me.email,
      verified: Boolean(w.me.verified),
      signature: w.session.signature
        ? `data:image/png;base64,${w.session.signature.pngBase64}`
        : null,
      initials: w.session.initials ? `data:image/png;base64,${w.session.initials.pngBase64}` : null,
      marks: fields.filter((f) => f.type === 'signature' || f.type === 'initials').length,
    },
    completion,
    disclosure,
    specialized:
      notice && (live || test)
        ? { intro: notice.intro, categories: notice.categories, confirm: notice.confirm }
        : null,
    payment: { options, paid },
  };
  return (
    <div className="mx-auto max-w-[1500px]">
      <SignHeader documentId={id} states={states} />
      {sp.checkout === 'cancelled' ? (
        <Alert tone="info" className="mb-4">
          Checkout was cancelled. Nothing was charged and your draft is unchanged.
        </Alert>
      ) : sp.paid ? (
        <Alert tone={paid ? 'success' : 'info'} className="mb-4">
          {paid
            ? 'Payment confirmed. Review the document and sign it.'
            : 'Waiting for Stripe to confirm your payment. Refresh in a moment.'}
        </Alert>
      ) : null}
      {w.session.status === 'failed' && w.session.error ? (
        <Alert tone="error" className="mb-4">
          The last attempt did not finish: {w.session.error} You can try again safely; you will not
          be charged twice.
        </Alert>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_400px]">
        <ReviewDocument
          documentId={id}
          fields={fields}
          signature={w.session.signature ?? null}
          initials={w.session.initials ?? null}
        />
        <ReviewPanel data={data} />
      </div>
    </div>
  );
}
