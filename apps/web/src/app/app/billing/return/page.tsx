import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CircleCheck, Clock, CircleAlert } from 'lucide-react';
import { formatMoney, getCheckoutStatus } from '@st/core';
import { db } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { Card } from '@/components/ui/card';
import { buttonClass } from '@/components/ui/button';
import { AutoRefresh } from './auto-refresh';
import { GoogleTag } from '@/components/analytics/google-tag';
import { PurchaseConversion } from '@/components/analytics/purchase-conversion';
import { GOOGLE_ADS_PURCHASE_LABEL, GOOGLE_TAG_ID } from '@/lib/google-tag';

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
        ) : paid && status.kind !== 'subscription' && !status.selfSign && status.credits > 1 ? (
          <PurchaseSuccessful status={status} />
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
            {status.status === 'paid' && session_id && GOOGLE_TAG_ID && GOOGLE_ADS_PURCHASE_LABEL ? (
              <>
                <GoogleTag />
                <PurchaseConversion tagId={GOOGLE_TAG_ID} label={GOOGLE_ADS_PURCHASE_LABEL} transactionId={session_id}
                  value={status.amountCents / 100} currency={status.currency.toUpperCase()} />
              </>
            ) : null}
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
        {paid && status.kind !== 'subscription' && !status.selfSign && status.credits > 1 ? (
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {status.documentId ? (
              <>
                <Link href={backHref} className={buttonClass('primary')}>
                  {status.requestStatus === 'sent' || status.requestStatus === 'in_progress'
                    ? 'View sent document'
                    : 'Continue sending document'}
                </Link>
                <Link href="/app/billing?tab=credits" className={buttonClass('secondary')}>
                  View credits
                </Link>
                <Link href="/app/documents" className={buttonClass('secondary')}>
                  Return to documents
                </Link>
              </>
            ) : (
              <>
                <Link href="/app/documents/new" className={buttonClass('primary')}>
                  Create document
                </Link>
                <Link href="/app/billing?tab=credits" className={buttonClass('secondary')}>
                  View credits
                </Link>
              </>
            )}
          </div>
        ) : (
          <Link href={backHref} className={buttonClass('primary', 'md', 'mt-6')}>
            {status?.documentId
              ? 'Back to the document'
              : ownReturn
                ? 'Continue where you left off'
                : 'Back to billing'}
          </Link>
        )}
      </Card>
    </div>
  );
}

type Status = NonNullable<Awaited<ReturnType<typeof getCheckoutStatus>>>;

/** "Purchase successful": what was bought, what this request used, and what is left. */
function PurchaseSuccessful({ status }: { status: Status }) {
  const packCredits = status.option === 'single_plus_pack' ? status.credits - 1 : status.credits;
  const sent = status.requestStatus === 'sent' || status.requestStatus === 'in_progress';
  const rows: [string, string][] = [
    [
      'Purchased',
      status.option === 'single_plus_pack'
        ? `1 signing request + ${packCredits} credits`
        : `${packCredits} credits`,
    ],
    ['Credits added', String(status.credits)],
    ...(status.documentId
      ? ([['Used now', status.usedNow || sent ? '1 credit' : 'Not yet']] as [string, string][])
      : []),
    ...(status.purchasedBalance != null
      ? ([['Remaining', `${status.purchasedBalance} credits`]] as [string, string][])
      : []),
    ['Total paid', formatMoney(status.amountCents, status.currency)],
    ['Currency', status.currency.toUpperCase()],
  ];
  return (
    <>
      <CircleCheck className="mx-auto size-10 text-success" aria-hidden />
      <h1 className="mt-3 font-display text-2xl">Purchase Successful</h1>
      {status.documentId ? (
        <p className="mt-2 text-sm">
          {sent
            ? 'Your document has been sent and your signers have been emailed.'
            : 'Your payment is confirmed. We are sending your document now.'}
        </p>
      ) : null}
      <dl className="mx-auto mt-4 grid max-w-sm grid-cols-2 gap-x-6 gap-y-2 text-left text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt>{k}</dt>
            <dd className="text-right font-semibold text-heading">{v}</dd>
          </div>
        ))}
      </dl>
      {status.documentId && !sent ? <AutoRefresh /> : null}
      {status.receiptUrl ? (
        <p className="mt-3 text-sm">
          <a
            href={status.receiptUrl}
            className="font-semibold text-primary underline"
            rel="noopener noreferrer"
            target="_blank"
          >
            View receipt
          </a>
        </p>
      ) : (
        <p className="mt-3 text-xs">Stripe emails your receipt. It also appears in Billing.</p>
      )}
    </>
  );
}
