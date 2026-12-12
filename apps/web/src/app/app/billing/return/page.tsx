import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CircleCheck, Clock, CircleAlert } from 'lucide-react';
import { formatMoney, getCheckoutStatus } from '@st/core';
import { db } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { Card } from '@/components/ui/card';
import { buttonClass } from '@/components/ui/button';
import { AutoRefresh } from './auto-refresh';

export const metadata = { title: 'Payment' };

/**
 * Where Stripe sends the customer back. Arriving here proves nothing: this page only reports what
 * our webhook has recorded, and checks again until Stripe's confirmation arrives.
 */
export default async function CheckoutReturn({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string; back?: string }>;
}) {
  const { session_id, back } = await searchParams;
  const user = await requireUser();
  const status = session_id ? await getCheckoutStatus(db(), { userId: user.id }, session_id) : null;
  const ownReturn =
    status?.returnPath &&
    status.returnPath.startsWith('/app/') &&
    !status.returnPath.startsWith('//')
      ? status.returnPath
      : null;
  const wizardBack =
    back && back.startsWith('/app/sign/self/') && !back.startsWith('//') ? back : null;
  const backHref = wizardBack
    ? wizardBack
    : status?.documentId
      ? `/app/documents/${status.documentId}`
      : ownReturn
        ? ownReturn
        : back && back.startsWith('/app/') && !back.startsWith('//')
          ? back
          : '/app/billing';
  const paid =
    status && ['paid', 'partially_refunded', 'refunded', 'disputed'].includes(status.status);
  const failed = status && ['failed', 'expired'].includes(status.status);
  // Sign it yourself: once paid and ready, go straight to signing.
  const selfReady =
    paid &&
    status.selfSign &&
    status.documentId &&
    (status.requestStatus === 'sent' || status.requestStatus === 'in_progress');
  if (selfReady) redirect(wizardBack ?? `/app/documents/${status.documentId}/sign-now`);
  // Pay Once for a document tool: back to the same tool session, ready to run.
  if (paid && status.kind === 'tool_operation' && ownReturn)
    redirect(`${ownReturn}${ownReturn.includes('?') ? '&' : '?'}paid=1`);

  return (
    <div className="mx-auto max-w-xl py-8">
      <Card className="text-center">
        {!status ? (
          <>
            <CircleAlert className="mx-auto size-10 text-error" aria-hidden />
            <h1 className="mt-3 font-display text-2xl">We could not find this payment</h1>
            <p className="mt-2 text-sm">
              If you were charged, it will appear in your payment history shortly.
            </p>
          </>
        ) : paid ? (
          <>
            <CircleCheck className="mx-auto size-10 text-success" aria-hidden />
            <h1 className="mt-3 font-display text-2xl">Payment confirmed</h1>
            <p className="mt-2 text-sm">
              {status.kind === 'subscription'
                ? 'Your plan is active. Your monthly requests appear as soon as Stripe sends the first invoice.'
                : status.kind === 'request' && status.selfSign
                  ? 'Getting your document ready to sign…'
                  : status.kind === 'request'
                    ? status.requestStatus === 'sent' || status.requestStatus === 'in_progress'
                      ? 'Your request has been sent and recipients have been emailed.'
                      : 'Your credit is ready. Open the document to send it.'
                    : status.kind === 'tool_operation'
                      ? 'Your one-time payment is confirmed. Go back to the tool to run it.'
                      : status.kind === 'document_credits'
                        ? `${status.purchasedCredits.toLocaleString('en-US')} Document Credits ${status.documentCredits ? 'have been added to your account. A receipt is in Billing & Credits.' : 'are being added.'}`
                        : `${status.credits} ${status.credits === 1 ? 'credit has' : 'credits have'} been added to your workspace.`}
            </p>
            {status.kind === 'document_credits' ? (
              status.documentCredits ? (
                <dl className="mx-auto mt-4 grid max-w-xs grid-cols-2 gap-y-1 text-left text-sm">
                  <dt>Credits purchased</dt>
                  <dd className="text-right font-semibold">
                    {status.documentCredits.purchased.toLocaleString('en-US')}
                  </dd>
                  <dt>Previous balance</dt>
                  <dd className="text-right">
                    {status.documentCredits.before.toLocaleString('en-US')}
                  </dd>
                  <dt>New balance</dt>
                  <dd className="text-right font-semibold">
                    {status.documentCredits.after.toLocaleString('en-US')}
                  </dd>
                  <dt>Payment</dt>
                  <dd className="text-right">{formatMoney(status.amountCents, status.currency)}</dd>
                </dl>
              ) : (
                <AutoRefresh />
              )
            ) : null}
            {status.kind === 'request' && status.selfSign ? <AutoRefresh /> : null}
          </>
        ) : failed ? (
          <>
            <CircleAlert className="mx-auto size-10 text-error" aria-hidden />
            <h1 className="mt-3 font-display text-2xl">Payment not completed</h1>
            <p className="mt-2 text-sm">
              Nothing was added and you were not charged for this checkout.
            </p>
          </>
        ) : (
          <>
            <Clock className="mx-auto size-10 text-primary" aria-hidden />
            <h1 className="mt-3 font-display text-2xl">Confirming your payment</h1>
            <p className="mt-2 text-sm" role="status">
              We are waiting for Stripe to confirm{' '}
              {formatMoney(status.amountCents, status.currency)} for {status.description}. This
              usually takes a few seconds and this page checks again on its own.
            </p>
            <AutoRefresh />
          </>
        )}
        <Link href={backHref} className={buttonClass('primary', 'md', 'mt-6')}>
          {status?.documentId
            ? 'Back to the document'
            : ownReturn
              ? 'Continue where you left off'
              : 'Back to billing'}
        </Link>
      </Card>
    </div>
  );
}
