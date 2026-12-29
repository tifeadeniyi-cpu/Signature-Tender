'use client';
import { useActionState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CreditCard } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { payForRequestAction } from '@/app/app/billing/actions';
import { sendWithCreditAction, sendWithDocumentCreditsAction } from '../actions';
import { RequestPaymentChoice } from '@/components/billing/request-payment-choice';
import type { OffersView } from '@/components/billing/money';

/** Shown while a real request waits for payment. Sending happens only after Stripe confirms. */
export function PaymentCard({
  documentId,
  requestId,
  status,
  price,
  available,
  canPay,
  paymentsOn,
  liveOn,
  cancelled,
  selfSign = false,
  docCredits = null,
  offers = null,
  signers = 1,
  purchased = 0,
  allowance = 0,
  subscribed = false,
}: {
  /** Pay with Document Credits instead (when no signing credit is left). */
  docCredits?: { credits: number; explanation: string; available: number } | null;
  /** Prices for the "Ready to Send Your Document?" choice; null hides it. */
  offers?: OffersView | null;
  signers?: number;
  purchased?: number;
  allowance?: number;
  subscribed?: boolean;
  /** "Sign it yourself": a flat price for this document; credits are not used. */
  selfSign?: boolean;
  documentId: string;
  requestId: string;
  status: 'awaiting_payment' | 'payment_processing';
  price: string;
  available: number;
  canPay: boolean;
  paymentsOn: boolean;
  liveOn: boolean;
  cancelled: boolean;
}) {
  const router = useRouter();
  const [creditState, sendCredit, sendingCredit] = useActionState(
    sendWithCreditAction.bind(null, documentId, requestId),
    null,
  );
  const [payState, pay, paying] = useActionState(payForRequestAction.bind(null, requestId), null);
  const [docState, sendDoc, sendingDoc] = useActionState(
    sendWithDocumentCreditsAction.bind(null, documentId, requestId),
    null,
  );
  useEffect(() => {
    if (docState?.ok) router.refresh();
  }, [docState, router]);

  // While Stripe confirms, check back every few seconds for up to two minutes.
  useEffect(() => {
    if (status !== 'payment_processing' || cancelled) return;
    let n = 0;
    const t = setInterval(() => {
      n += 1;
      router.refresh();
      if (n >= 40) clearInterval(t);
    }, 3000);
    return () => clearInterval(t);
  }, [status, router, cancelled]);

  useEffect(() => {
    if (creditState?.ok) router.refresh();
  }, [creditState, router]);

  // Pay-per-request with nothing to cover it: offer the request alone, or with credits.
  // After a cancelled checkout the request still shows as processing until Stripe expires that
  // session, so the choice is offered again (an unexpected second payment is kept as credits).
  const choose =
    (status === 'awaiting_payment' || cancelled) &&
    !selfSign &&
    available === 0 &&
    canPay &&
    paymentsOn &&
    offers;

  return (
    <Card className="mb-6 border-warning">
      <div className="flex items-start gap-3">
        <CreditCard className="mt-1 size-6 shrink-0 text-primary" aria-hidden />
        <div className="flex flex-1 flex-col gap-3">
          <div>
            <h2 className="font-display text-xl">
              {choose
                ? 'Ready to Send Your Document?'
                : status === 'payment_processing'
                  ? 'Confirming your payment'
                  : selfSign
                    ? 'Pay to sign this document'
                    : 'Payment needed to send'}
            </h2>
            <p className="mt-1 text-sm">
              {choose
                ? 'Pay for this request or save on future signing requests by adding credits. Nobody has been emailed yet.'
                : status === 'payment_processing'
                  ? selfSign
                    ? 'Stripe is confirming your payment. As soon as it does, you can sign. This page checks again automatically.'
                    : 'Stripe is confirming your payment. As soon as it does, we send the request and email your recipients. This page checks again automatically.'
                  : selfSign
                    ? `Signing your own document costs ${price}. No credit is used. You sign straight after paying.`
                    : `This request is ready but has not been sent. Nobody has been emailed yet. Sending costs 1 credit or ${price}.`}
            </p>
          </div>
          {cancelled ? (
            <Alert tone="info">Checkout was cancelled. You have not been charged.</Alert>
          ) : null}
          {!liveOn ? (
            <Alert tone="warning">
              Real sending is switched off right now, so this request cannot be sent yet. Any
              payment would be kept as a credit.
            </Alert>
          ) : null}
          {choose ? (
            <RequestPaymentChoice
              requestId={requestId}
              offers={offers}
              signers={signers}
              purchased={purchased}
              allowance={allowance}
              subscribed={subscribed}
              disabled={!liveOn}
            />
          ) : null}
          {docCredits && available === 0 && !selfSign ? (
            <form action={sendDoc}>
              <Button
                type="submit"
                variant="gold"
                loading={sendingDoc}
                disabled={!liveOn || docCredits.available < docCredits.credits}
              >
                Use {docCredits.credits} Document Credits and send
              </Button>
              <p className="mt-1 text-xs">
                {docCredits.explanation} · {docCredits.available} available
              </p>
            </form>
          ) : null}
          <div className={choose ? 'hidden' : 'flex flex-wrap gap-2'}>
            {available > 0 && !selfSign ? (
              <form action={sendCredit}>
                <Button type="submit" loading={sendingCredit} disabled={!liveOn}>
                  Use a credit and send ({available} available)
                </Button>
              </form>
            ) : null}
            {canPay && paymentsOn && (available === 0 || selfSign) ? (
              <form action={pay}>
                <Button type="submit" loading={paying} disabled={!liveOn}>
                  {status === 'payment_processing'
                    ? `Pay again (${price})`
                    : selfSign
                      ? `Pay ${price} and sign`
                      : `Pay ${price} and send`}
                </Button>
              </form>
            ) : null}
            {canPay && paymentsOn && !selfSign ? (
              <Link href="/app/billing?tab=credits" className={buttonClass('secondary')}>
                Buy credits instead
              </Link>
            ) : null}
          </div>
          {status === 'payment_processing' && !selfSign ? (
            <p className="text-xs">
              Closed the checkout page without paying? You can pay again. If both payments go
              through, the extra one stays in your workspace as a credit.
            </p>
          ) : null}
          {!canPay && (available === 0 || selfSign) ? (
            <p className="text-sm">
              Ask a workspace owner or admin to add credits or pay for this request.
            </p>
          ) : null}
          {canPay && !paymentsOn ? (
            <p className="text-sm">
              Online payments are not switched on yet. No charge can be made.
            </p>
          ) : null}
          {creditState && !creditState.ok ? (
            <Alert tone="error">{creditState.message}</Alert>
          ) : null}
          {creditState?.ok ? <Alert tone="success">{creditState.message}</Alert> : null}
          {payState && !payState.ok ? <Alert tone="error">{payState.message}</Alert> : null}
          {docState && !docState.ok ? <Alert tone="error">{docState.message}</Alert> : null}
          {docState?.ok ? <Alert tone="success">{docState.message}</Alert> : null}
        </div>
      </div>
    </Card>
  );
}
