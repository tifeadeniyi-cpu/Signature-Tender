'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Coins, Lock, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/feedback';
import { buyCreditsFromAction } from '@/app/app/billing/actions';
import { cn } from '@/lib/cn';
import { money, type CreditSummaryView, type OffersView } from './money';

/**
 * One credit balance and one Buy Signing Credits modal for the whole app. The layout loads the
 * balance and prices once per page from the server (getCreditSummary, getCreditOffers), so the
 * header, Documents, Create Document, Billing and the dashboard always show the same numbers.
 */
interface CreditsCtx {
  summary: CreditSummaryView | null;
  offers: OffersView | null;
  paymentsOn: boolean;
  open: () => void;
}
const Ctx = createContext<CreditsCtx>({
  summary: null,
  offers: null,
  paymentsOn: false,
  open: () => undefined,
});

export function useCredits() {
  return useContext(Ctx);
}

export function CreditsProvider({
  summary,
  offers,
  paymentsOn,
  children,
}: {
  summary: CreditSummaryView | null;
  offers: OffersView | null;
  paymentsOn: boolean;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const open = useCallback(() => setOpen(true), []);
  const canBuy = Boolean(summary?.canBuy && !summary.unlimited && paymentsOn && offers);
  return (
    <Ctx.Provider value={{ summary, offers, paymentsOn: canBuy, open }}>
      {children}
      {canBuy && isOpen && offers ? (
        <BuyCreditsModal offers={offers} onClose={() => setOpen(false)} />
      ) : null}
    </Ctx.Provider>
  );
}

/** A "Buy Credits" button for any page; hidden for people who cannot buy. */
export function BuyCreditsButton({
  label = 'Buy Credits',
  variant = 'primary',
  size = 'md',
  className,
}: {
  label?: string;
  variant?: 'primary' | 'secondary' | 'gold' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const { paymentsOn, open } = useCredits();
  if (!paymentsOn) return null;
  return (
    <Button type="button" variant={variant} size={size} className={className} onClick={open}>
      <Coins className="size-4" aria-hidden /> {label}
    </Button>
  );
}

/**
 * Buy Signing Credits. Opens over the current page and returns there after checkout, so nothing on
 * the page is lost. Only a pack code is sent to the server, which prices it.
 */
export function BuyCreditsModal({ offers, onClose }: { offers: OffersView; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pathname = usePathname();
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  const cur = offers.currency;
  const chosen = offers.packs.find((p) => p.code === code) ?? null;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  function checkout() {
    if (!chosen) return;
    setError('');
    const back = `${pathname}${typeof window !== 'undefined' ? window.location.search : ''}`;
    start(async () => {
      const r = await buyCreditsFromAction(chosen.code, back);
      if (r && !r.ok) setError(r.message ?? 'Checkout could not start. No charge was made.');
    });
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
      className="m-auto w-[min(56rem,calc(100vw-1.5rem))] max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-2xl border border-border bg-ivory p-0 text-dark-text shadow-card backdrop:bg-primary/60"
    >
      <div className="flex items-start justify-between gap-4 border-b border-border bg-white px-5 py-4">
        <div>
          <h2 id={titleId} className="font-display text-2xl text-heading">
            Buy Signing Credits
          </h2>
          <p className="mt-1 text-sm">
            Choose the number of signing requests you&rsquo;d like to add to your account.
          </p>
        </div>
        <button
          type="button"
          onClick={() => ref.current?.close()}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg text-primary hover:bg-primary-surface"
          aria-label="Close"
        >
          <X className="size-5" aria-hidden />
        </button>
      </div>
      <fieldset className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">Credit packs</legend>
        {offers.packs.map((p) => (
          <label
            key={p.code}
            className={cn(
              'relative flex min-h-44 cursor-pointer flex-col rounded-xl border-2 bg-white p-4',
              code === p.code
                ? 'border-primary bg-primary-surface'
                : 'border-border hover:border-gold',
            )}
          >
            <input
              type="radio"
              name="pack"
              className="sr-only"
              checked={code === p.code}
              onChange={() => setCode(p.code)}
            />
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-xl text-heading">{p.credits} credits</span>
              {p.bestValue ? <Badge tone="success">Best value</Badge> : null}
            </span>
            <span className="mt-1 font-display text-3xl text-heading">
              {money(p.amountCents, cur)}
            </span>
            <span className="mt-1 text-sm">
              {money(p.perRequestCents, cur)} per signing request
            </span>
            {p.savingsPercent > 0 ? (
              <span className="text-sm font-semibold text-success">
                Save {p.savingsPercent}% vs {money(offers.request.amountCents, cur)} each
              </span>
            ) : null}
            <span className="mt-auto pt-2 text-xs">Purchased credits do not expire.</span>
            <span
              className={cn(
                'mt-3 inline-flex h-10 items-center justify-center rounded-lg text-sm font-semibold',
                code === p.code ? 'bg-primary text-white' : 'border border-border text-heading',
              )}
              aria-hidden
            >
              {code === p.code ? 'Selected' : 'Select'}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="sticky bottom-0 border-t border-border bg-white px-5 py-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4" aria-live="polite">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-text">Selected package</dt>
            <dd className="font-semibold text-heading">
              {chosen ? `${chosen.credits} credits` : 'None yet'}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-text">Subtotal</dt>
            <dd className="font-semibold text-heading">
              {chosen ? money(chosen.amountCents, cur) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-text">Tax</dt>
            <dd className="text-heading">Shown at checkout, if any</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-text">Total</dt>
            <dd className="font-semibold text-heading">
              {chosen ? `${money(chosen.amountCents, cur)} + any tax` : '—'}
            </dd>
          </div>
        </dl>
        {error ? (
          <Alert tone="error" className="mt-3">
            {error}
          </Alert>
        ) : null}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => ref.current?.close()}>
            Not now
          </Button>
          <Button type="button" loading={pending} disabled={!chosen || pending} onClick={checkout}>
            <Lock className="size-4" aria-hidden /> Continue to Secure Checkout
          </Button>
        </div>
      </div>
    </dialog>
  );
}

const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

/** Header indicator: "Signing Credits: 8", with a breakdown and Buy More Credits. */
export function CreditIndicator() {
  const { summary, paymentsOn, open } = useCredits();
  const ref = useRef<HTMLDetailsElement>(null);
  if (!summary) return null;
  const value = summary.unlimited ? 'Unlimited' : String(summary.available);
  return (
    <details ref={ref} className="relative shrink-0">
      <summary
        className="flex h-10 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border bg-white px-2 text-sm sm:gap-2 sm:px-3 hover:bg-primary-surface [&::-webkit-details-marker]:hidden"
        aria-label={`Signing credits: ${value}. Show details`}
      >
        <Coins className="size-4 text-gold" aria-hidden />
        <span className="hidden whitespace-nowrap md:inline">Signing Credits:</span>
        <span className="font-semibold text-heading">{value}</span>
      </summary>
      <div className="absolute right-0 z-40 mt-2 w-72 rounded-xl border border-border bg-white p-4 shadow-card">
        <p className="font-semibold text-heading">Signing credits</p>
        {summary.unlimited ? (
          <p className="mt-2 text-sm">This workspace signs for free, with no limit.</p>
        ) : (
          <dl className="mt-2 flex flex-col gap-1.5 text-sm">
            <Row label="Purchased credits" value={summary.purchased} />
            <Row
              label="Subscription requests"
              value={summary.subscribed ? summary.allowance : 'No plan'}
            />
            <Row label="Promotional credits" value={summary.promotional} />
            {summary.subscribed && summary.allowanceResetsAt ? (
              <Row label="Plan resets" value={dayFmt.format(new Date(summary.allowanceResetsAt))} />
            ) : null}
          </dl>
        )}
        <p className="mt-2 text-xs">
          Purchased credits never expire. Subscription requests last one billing period.
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {paymentsOn ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                ref.current?.removeAttribute('open');
                open();
              }}
            >
              Buy More Credits
            </Button>
          ) : null}
          <Link
            href="/app/billing?tab=credits"
            className="text-center text-sm font-semibold text-primary hover:underline"
            onClick={() => ref.current?.removeAttribute('open')}
          >
            View credit history
          </Link>
        </div>
      </div>
    </details>
  );
}

function Row({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex justify-between gap-3">
      <dt>{label}</dt>
      <dd className="font-semibold text-heading">{value}</dd>
    </div>
  );
}

/** Small balance card for Documents, the dashboard and the review step. */
export function CreditBalanceWidget({ className }: { className?: string }) {
  const { summary } = useCredits();
  if (!summary || summary.unlimited) return null;
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-3 rounded-xl border border-border bg-white px-4 py-3',
        className,
      )}
    >
      <Coins className="size-5 text-gold" aria-hidden />
      <p className="text-sm">
        <span className="font-semibold text-heading">{summary.available}</span> signing{' '}
        {summary.available === 1 ? 'credit' : 'credits'} available
        {summary.subscribed ? ` (${summary.allowance} from your plan)` : ''}
      </p>
      <BuyCreditsButton size="sm" variant="secondary" className="ml-auto" />
    </div>
  );
}

const noopSubscribe = () => () => undefined;
function isSnoozed() {
  const at = Number(window.localStorage.getItem('st:low-credit-dismissed') ?? 0);
  return Date.now() - at < 7 * 86_400_000;
}
const DISMISS_KEY = 'st:low-credit-dismissed';

/**
 * "Running low on signing credits?" Only for people who can buy, only at 0 or 1 credits left (or
 * plan requests nearly used up with nothing else), and quiet for a week after "Not now". It never
 * blocks the page and makes no time-limited claims.
 */
export function LowCreditReminder({ className }: { className?: string }) {
  const { summary, paymentsOn, open } = useCredits();
  const [dismissedNow, setDismissedNow] = useState(false);
  // Server render: hidden. In the browser: hidden while a "Not now" is under a week old.
  const snoozed = useSyncExternalStore(noopSubscribe, isSnoozed, () => true);
  const hidden = dismissedNow || snoozed;
  if (!summary || !paymentsOn || summary.unlimited || hidden) return null;
  const low = summary.available <= 1;
  if (!low) return null;
  return (
    <div
      role="region"
      aria-label="Low credit reminder"
      className={cn(
        'flex flex-wrap items-center gap-3 rounded-xl border border-gold/70 bg-ivory px-4 py-3',
        className,
      )}
    >
      <div className="flex-1">
        <p className="font-semibold text-heading">
          {summary.available === 0 ? 'Out of signing credits?' : 'Running low on signing credits?'}
        </p>
        <p className="text-sm">
          {summary.available === 0
            ? 'You can still pay per request when you send. Add credits now to save on future documents.'
            : 'Add more now so your next document is ready to send.'}
        </p>
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={open}>
          Buy Credits
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
            setDismissedNow(true);
          }}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
