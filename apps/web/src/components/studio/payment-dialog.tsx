'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { loadStripe, type StripeEmbeddedCheckout } from '@stripe/stripe-js';
import { CheckCircle2, FileSignature, Library, Lock, X } from 'lucide-react';
import { ButtonLink } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import {
  startStudioPaymentAction,
  studioPaymentStatusAction,
  type StudioPayment,
} from '@/app/(marketing)/signature-studio/actions';
import { DownloadButtons } from '@/app/(marketing)/signature-studio/downloads';

type PopupPayment = Extract<StudioPayment, { mode: 'popup' }>;
export type StudioFormat = 'png' | 'svg' | 'pdf' | 'jpeg';
export interface PaidDesign {
  designId: string;
  formats: StudioFormat[];
}

/**
 * Starts a Signature Studio payment. With the pop-up available it returns the payment for
 * StudioPaymentDialog; otherwise it sends the browser to Stripe's hosted page (the old flow).
 */
export function useStudioPayment(onFree?: (paid: PaidDesign) => void) {
  const [payment, setPayment] = useState<PopupPayment | null>(null);
  const router = useRouter();
  const onFreeRef = useRef(onFree);
  useEffect(() => {
    onFreeRef.current = onFree;
  }, [onFree]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = useCallback(async (designId: string) => {
    setBusy(true);
    setError('');
    const r = await startStudioPaymentAction(designId);
    if (!r.ok) {
      setBusy(false);
      setError(r.message);
      return;
    }
    if (r.payment.mode === 'redirect') {
      window.location.assign(r.payment.url);
      return;
    }
    if (r.payment.mode === 'free') {
      // Complimentary account: already unlocked, nothing to pay.
      const paid = { designId: r.payment.designId, formats: r.payment.formats };
      setBusy(false);
      if (onFreeRef.current) onFreeRef.current(paid);
      else router.push(`/signature-studio/design/${paid.designId}?new=1`);
      return;
    }
    setBusy(false);
    setPayment(r.payment);
  }, [router]);
  return { start, busy, error, payment, close: useCallback(() => setPayment(null), []) };
}

// Stripe.js is loaded once per publishable key, the first time a pop-up opens.
const loaders = new Map<string, ReturnType<typeof loadStripe>>();
function stripeFor(key: string) {
  if (!loaders.has(key)) loaders.set(key, loadStripe(key));
  return loaders.get(key)!;
}

const POLL_MS = 1500;
const POLL_TRIES = 80; // about two minutes

/**
 * Stripe's payment form in a pop-up over the Studio. Nothing unlocks when Stripe says the form is
 * done: the pop-up then waits for our own records, which only the signed webhook marks paid.
 */
export function StudioPaymentDialog({
  payment,
  price,
  preview,
  onPaid,
  onClose,
}: {
  payment: PopupPayment;
  price: string;
  preview?: ReactNode;
  onPaid: (paid: PaidDesign) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<'loading' | 'form' | 'confirming' | 'slow' | 'failed'>(
    'loading',
  );
  const [message, setMessage] = useState('');
  const confirming = phase === 'confirming' || phase === 'slow';

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const confirm = useCallback(async () => {
    setPhase('confirming');
    for (let i = 0; i < POLL_TRIES; i++) {
      const r = await studioPaymentStatusAction(payment.purchaseId);
      if (!r.ok) {
        setMessage(r.message);
        return setPhase('failed');
      }
      if (r.status.state === 'paid')
        return onPaid({ designId: r.status.designId, formats: r.status.formats });
      if (r.status.state === 'failed') {
        setMessage(r.status.message);
        return setPhase('failed');
      }
      await new Promise((ok) => setTimeout(ok, POLL_MS));
    }
    setPhase('slow');
  }, [payment.purchaseId, onPaid]);

  useEffect(() => {
    let checkout: StripeEmbeddedCheckout | null = null;
    let cancelled = false;
    (async () => {
      try {
        const stripe = await stripeFor(payment.publishableKey);
        if (!stripe) throw new Error('Stripe.js did not load');
        const c = await stripe.createEmbeddedCheckoutPage({
          clientSecret: payment.clientSecret,
          onComplete: () => void confirm(),
        });
        if (cancelled) return c.destroy();
        checkout = c;
        c.mount(mountRef.current!);
        setPhase((p) => (p === 'loading' ? 'form' : p));
      } catch (err) {
        console.error('Payment form failed to load', err);
        if (cancelled) return;
        setMessage(
          'The payment form did not load. Check your connection and try again. You have not been charged.',
        );
        setPhase('failed');
      }
    })();
    return () => {
      cancelled = true;
      checkout?.destroy();
    };
  }, [payment.clientSecret, payment.publishableKey, confirm]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // While the payment is being confirmed, Escape must not hide the result.
      onCancel={(e) => {
        if (confirming) e.preventDefault();
      }}
      aria-labelledby="studio-pay-title"
      className="m-auto max-h-[calc(100dvh-1rem)] w-[min(36rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl border border-border p-0 shadow-2xl backdrop:bg-primary/50"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-border bg-white px-5 py-3">
        <h2
          id="studio-pay-title"
          className="inline-flex items-center gap-2 font-display text-xl text-heading"
        >
          <Lock className="size-4 text-gold" aria-hidden /> Pay {price} &amp; Unlock
        </h2>
        {confirming ? null : (
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="rounded p-1 hover:bg-cream"
            aria-label="Close payment"
          >
            <X className="size-5" aria-hidden />
          </button>
        )}
      </div>
      {preview && phase !== 'failed' ? (
        <div className="border-b border-border bg-cream/50 px-5 py-3">{preview}</div>
      ) : null}
      <div className="p-3 sm:p-4">
        {phase === 'loading' ? (
          <p role="status" className="flex items-center justify-center gap-3 py-16 text-slate-text">
            <span
              className="size-6 animate-spin rounded-full border-4 border-primary border-t-transparent"
              aria-hidden
            />
            Loading secure payment form…
          </p>
        ) : null}
        {confirming ? (
          <div className="py-14 text-center">
            <span
              className="mx-auto block size-10 animate-spin rounded-full border-4 border-primary border-t-transparent"
              aria-hidden
            />
            <p role="status" className="mt-5 font-display text-2xl text-heading">
              Confirming your payment…
            </p>
            <p className="mt-2 text-sm text-slate-text">
              {phase === 'slow'
                ? 'This is taking longer than usual. Your payment is safe; your signature will appear in your library in a few minutes.'
                : 'This usually takes a few seconds. Please keep this window open.'}
            </p>
            {phase === 'slow' ? (
              <div className="mt-4 flex justify-center gap-3">
                <button
                  type="button"
                  className="text-sm font-semibold text-primary hover:underline"
                  onClick={() => void confirm()}
                >
                  Check again
                </button>
                <button
                  type="button"
                  className="text-sm font-semibold text-primary hover:underline"
                  onClick={() => ref.current?.close()}
                >
                  Close
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        {phase === 'failed' ? (
          <div className="flex flex-col gap-3 p-2">
            <Alert tone="error">{message}</Alert>
            <button
              type="button"
              className="self-start text-sm font-semibold text-primary hover:underline"
              onClick={() => ref.current?.close()}
            >
              Back to your design
            </button>
          </div>
        ) : null}
        {/* Stripe's form lives here. It stays mounted (hidden) while we confirm. */}
        <div ref={mountRef} className={phase === 'form' ? undefined : 'hidden'} />
      </div>
      {phase === 'form' ? (
        <p className="px-5 pb-4 text-xs text-slate-text">
          Payments are processed securely by Stripe. We never see or store your card details.
          One-time payment, no subscription.
        </p>
      ) : null}
    </dialog>
  );
}

/** The next step after paying, still on the same page: download the files. */
export function StudioReadyDialog({
  paid,
  preview,
  libraryHref,
  onClose,
}: {
  paid: PaidDesign;
  preview?: ReactNode;
  libraryHref: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="studio-ready-title"
      className="m-auto max-h-[calc(100dvh-1rem)] w-[min(30rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl border border-border p-0 shadow-2xl backdrop:bg-primary/50"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-success-bg px-3 py-1 text-sm font-semibold text-success">
              <CheckCircle2 className="size-4" aria-hidden /> Payment confirmed
            </p>
            <h2 id="studio-ready-title" className="font-display text-2xl text-heading">
              Your Custom Signature Is Ready
            </h2>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="rounded p-1 hover:bg-cream"
            aria-label="Close"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        {preview ? (
          <div
            className="mt-4 rounded-xl border border-border p-3"
            style={{
              background:
                'repeating-conic-gradient(#eef0f3 0% 25%, #ffffff 0% 50%) 50% / 16px 16px',
            }}
          >
            {preview}
          </div>
        ) : null}
        <p className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-success">
          <Library className="size-4" aria-hidden /> Saved to Your Signature Library
        </p>
        <div className="mt-4">
          <DownloadButtons designId={paid.designId} formats={paid.formats} />
        </div>
        <div className="mt-5 flex flex-col gap-2 border-t border-border pt-4">
          <ButtonLink href="/app/documents/new" variant="secondary">
            <FileSignature className="size-4" aria-hidden /> Use This Signature to Sign a Document
          </ButtonLink>
          <Link
            href={libraryHref}
            className="text-center text-sm font-semibold text-primary hover:underline"
          >
            Open My Signatures
          </Link>
        </div>
      </div>
    </dialog>
  );
}
