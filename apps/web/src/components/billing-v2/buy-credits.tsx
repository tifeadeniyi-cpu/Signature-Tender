'use client';
import Image from 'next/image';
import { useActionState, useEffect, useId, useState } from 'react';
import { Lock } from 'lucide-react';
import {
  amountProblem,
  creditsForAmount,
  formatCreditMoney as formatMoney,
  priceForCredits,
  type CreditRate,
} from '@st/core/credits/rates';
import { buyDocumentCreditsAction } from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Modal } from '@/components/ui/modal';
import { BRAND_ASSETS } from '@/lib/brand-assets';
import { cn } from '@/lib/cn';

export interface BuyRate {
  currency: string;
  per100Minor: number;
  minCredits: number;
  maxCredits: number;
  allowCustom: boolean;
  headline: string;
  reviewAboveCredits?: number | null;
  /** Preset amounts (Founder Admin), in display order. */
  options: { credits: number; amountMinor: number }[];
  packages?: number[];
  /** Stripe Tax is on: tax is worked out at checkout from the billing address. */
  taxAtCheckout?: boolean;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const CUSTOM_KEY = 'st.buyCredits.custom';

function asRate(rate: BuyRate): CreditRate {
  return {
    id: '',
    currency: rate.currency,
    per100Minor: rate.per100Minor,
    minCredits: rate.minCredits,
    maxCredits: rate.maxCredits,
    packages: rate.packages ?? rate.options.map((o) => o.credits),
    allowCustom: rate.allowCustom,
    reviewAboveCredits: rate.reviewAboveCredits ?? null,
  };
}

/** Whole-unit price labels ("$10") for presets; cents only when needed ("£7.50"). */
function presetLabel(minor: number, currency: string) {
  const s = formatMoney(minor, currency);
  return s.endsWith('.00') ? s.slice(0, -3) : s;
}

/**
 * Six cards: the preset amounts plus Custom Amount; the summary beside them. The browser shows the
 * arithmetic; the server recomputes credits and price from the published rate before checkout.
 */
function PurchaseForm({
  rate,
  returnPath,
  disabled,
  disabledReason,
  compact,
  accountName,
  available,
  onCancel,
}: {
  rate: BuyRate;
  returnPath?: string;
  disabled?: boolean;
  disabledReason?: string;
  compact?: boolean;
  accountName?: string;
  available?: number;
  onCancel?: () => void;
}) {
  const r = asRate(rate);
  const presets = rate.options;
  const [choice, setChoice] = useState<number | 'custom'>(presets[0]?.credits ?? 'custom');
  const [customText, setCustomText] = useState('');
  const [state, act, pending] = useActionState(buyDocumentCreditsAction, null);
  const id = useId();

  // Returning to an unfinished custom purchase reopens it; otherwise the first preset is selected.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(CUSTOM_KEY);
      if (saved) {
        // Read after mount (sessionStorage does not exist on the server).
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setCustomText(saved);
        setChoice('custom');
      }
    } catch {
      /* storage unavailable: start from the first preset */
    }
  }, []);
  useEffect(() => {
    try {
      if (choice === 'custom' && customText) sessionStorage.setItem(CUSTOM_KEY, customText);
    } catch {
      /* ignore */
    }
  }, [choice, customText]);

  const customMinor = Math.round(
    Number(
      customText
        .trim()
        .replace(/[,\s]/g, '')
        .replace(/^(?:[A-Z]{1,3})?[$£€]/, ''),
    ) * 100,
  );
  const problem = choice === 'custom' ? amountProblem(r, customText) : null;
  const credits =
    choice === 'custom' ? (problem ? 0 : creditsForAmount(r, customMinor)) : (choice as number);
  const subtotal = credits ? priceForCredits(r, credits) : 0;
  const rounded = choice === 'custom' && !problem && subtotal !== customMinor;
  const valid = credits > 0 && !problem;

  const symbol = formatMoney(0, rate.currency).replace(/[\d.,\s]/g, '');
  const summary: [string, string][] = [
    ...(accountName ? ([['Billing account', accountName]] as [string, string][]) : []),
    ['Selected amount', valid ? formatMoney(subtotal, rate.currency) : '—'],
    ['Credit conversion rate', rate.headline],
    ['Credits to receive', valid ? fmt(credits) : '—'],
    ...(available !== undefined
      ? ([
          ['Current credit balance', fmt(available)],
          ['New balance after purchase', valid ? fmt(available + credits) : '—'],
        ] as [string, string][])
      : []),
    ['Subtotal', valid ? formatMoney(subtotal, rate.currency) : '—'],
    ['Tax', rate.taxAtCheckout ? 'Calculated at checkout' : 'Not charged'],
    [
      'Total due',
      valid
        ? `${formatMoney(subtotal, rate.currency)} ${rate.currency}${rate.taxAtCheckout ? ' + tax' : ''}`
        : '—',
    ],
  ];

  return (
    <form
      action={act}
      onSubmit={() => {
        try {
          sessionStorage.removeItem(CUSTOM_KEY);
        } catch {
          /* ignore */
        }
      }}
      className={cn('grid gap-5', !compact && 'md:grid-cols-[minmax(0,1fr)_280px]')}
    >
      {choice === 'custom' ? (
        <input type="hidden" name="amountMinor" value={valid ? subtotal : ''} />
      ) : (
        <input type="hidden" name="credits" value={valid ? credits : ''} />
      )}
      {returnPath ? <input type="hidden" name="returnPath" value={returnPath} /> : null}
      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">Purchase amount</legend>
        <div className={cn('grid gap-3', compact ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-3')}>
          {presets.map((o) => {
            const on = choice === o.credits;
            return (
              <label
                key={o.credits}
                data-testid={`preset-${o.credits}`}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 bg-white px-3 text-center transition-colors',
                  compact ? 'py-2' : 'py-4',
                  on ? 'border-gold bg-ivory shadow-card' : 'border-border hover:border-soft-gold',
                )}
              >
                <input
                  type="radio"
                  name={`${id}-amount`}
                  className="sr-only"
                  checked={on}
                  onChange={() => setChoice(o.credits)}
                />
                <span className={cn('font-display text-heading', compact ? 'text-lg' : 'text-2xl')}>
                  {presetLabel(o.amountMinor, rate.currency)}
                </span>
                <span className="text-xs text-slate-text">{fmt(o.credits)} credits</span>
              </label>
            );
          })}
          {rate.allowCustom ? (
            <label
              data-testid="preset-custom"
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 bg-white px-3 text-center transition-colors',
                compact ? 'py-2' : 'py-4',
                choice === 'custom'
                  ? 'border-gold bg-ivory shadow-card'
                  : 'border-border hover:border-soft-gold',
              )}
            >
              <input
                type="radio"
                name={`${id}-amount`}
                className="sr-only"
                checked={choice === 'custom'}
                onChange={() => setChoice('custom')}
              />
              <span className={cn('font-display text-heading', compact ? 'text-lg' : 'text-2xl')}>
                Custom
              </span>
              <span className="text-xs text-slate-text">Your amount</span>
            </label>
          ) : null}
        </div>
        {choice === 'custom' ? (
          <div className="flex flex-col gap-1">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold text-heading">
                Custom purchase amount ({rate.currency})
              </span>
              <span className="flex items-center rounded-lg border border-border bg-white focus-within:border-primary">
                <span className="pl-3 text-slate-text">{symbol}</span>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label="Custom purchase amount"
                  aria-invalid={Boolean(customText && problem)}
                  placeholder={formatMoney(
                    priceForCredits(r, rate.minCredits),
                    rate.currency,
                  ).replace(symbol, '')}
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  className="h-11 w-full min-w-0 rounded-lg bg-transparent px-2 text-base outline-none"
                />
              </span>
            </label>
            <p className="text-xs text-slate-text">
              Minimum {formatMoney(priceForCredits(r, rate.minCredits), rate.currency)}
              {' · '}maximum {formatMoney(priceForCredits(r, rate.maxCredits), rate.currency)}.
              Whole credits only.
            </p>
            {customText && problem ? (
              <p className="text-sm text-error" role="alert">
                {problem}
              </p>
            ) : null}
            {rounded ? (
              <p className="text-xs text-slate-text">
                {formatMoney(customMinor, rate.currency)} buys {fmt(credits)} whole credits, so you
                pay {formatMoney(subtotal, rate.currency)}.
              </p>
            ) : null}
          </div>
        ) : null}
      </fieldset>

      <aside
        aria-label="Purchase summary"
        className={cn(
          'flex flex-col gap-3 rounded-2xl border border-border bg-ivory p-4',
          compact && 'bg-white',
        )}
      >
        {!compact ? <h3 className="font-semibold text-heading">Purchase summary</h3> : null}
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-sm">
          {(compact
            ? summary.filter(([k]) => ['Credits to receive', 'Total due'].includes(k))
            : summary
          ).map(([k, v]) => (
            <div key={k} className="contents">
              <dt
                className={cn('text-slate-text', k === 'Total due' && 'font-semibold text-heading')}
              >
                {k}
              </dt>
              <dd
                className={cn(
                  'text-right tabular-nums text-heading',
                  k === 'Total due' && 'font-semibold',
                )}
                data-testid={
                  k === 'Total due'
                    ? 'total-due'
                    : k === 'Credits to receive'
                      ? 'credits-to-receive'
                      : undefined
                }
              >
                {v}
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-2">
          <Button type="submit" variant="gold" loading={pending} disabled={disabled || !valid}>
            <Lock className="size-4" aria-hidden /> Continue to Secure Checkout
          </Button>
          {onCancel ? (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>
        {disabled && disabledReason ? (
          <p className="text-xs text-slate-text">{disabledReason}</p>
        ) : null}
        <p className="text-xs text-slate-text">
          Secure payment by Stripe. Credits are added when the payment is confirmed. They are not
          cash and cannot be withdrawn or transferred.
        </p>
        {state && !state.ok ? <Alert tone="error">{state.message}</Alert> : null}
      </aside>
    </form>
  );
}

/** The right-hand Purchase Credits card on the billing page. */
export function PurchasePanel({
  title,
  description,
  rate,
  disabled,
  disabledReason,
  accountName,
  available,
}: {
  title: string;
  description: string;
  rate: BuyRate;
  custom?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  accountName: string;
  available: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-labelledby="buy-credits-title"
      className="rounded-2xl border border-border bg-white p-5 shadow-card"
    >
      <h2 id="buy-credits-title" className="font-display text-xl text-heading">
        {title}
      </h2>
      <p className="mt-1 text-sm">{description}</p>
      <p className="mt-2 text-sm font-semibold text-heading">{rate.headline}</p>
      <div className="mt-3">
        <PurchaseForm rate={rate} compact disabled={disabled} disabledReason={disabledReason} />
      </div>
      {!disabled ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 text-sm font-semibold text-primary underline"
        >
          Open the full purchase summary
        </button>
      ) : null}
      <BuyCreditsModal
        open={open}
        onClose={() => setOpen(false)}
        rate={rate}
        accountName={accountName}
        available={available}
      />
    </section>
  );
}

export function BuyCreditsModal({
  open,
  onClose,
  rate,
  accountName,
  available,
  returnPath,
}: {
  open: boolean;
  onClose: () => void;
  rate: BuyRate;
  custom?: boolean;
  accountName: string;
  available: number;
  returnPath?: string;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Buy Document Credits"
      titleId="buy-dc-title"
      size="lg"
    >
      <div className="mb-4 flex flex-col gap-2">
        <Image
          src={BRAND_ASSETS.primary.src}
          width={BRAND_ASSETS.primary.width}
          height={BRAND_ASSETS.primary.height}
          alt={BRAND_ASSETS.primary.alt}
          className="h-8 w-auto self-start"
        />
        <p className="text-sm">
          Choose a package or enter a custom amount to power your document tools.
        </p>
      </div>
      <PurchaseForm
        rate={rate}
        accountName={accountName}
        available={available}
        returnPath={returnPath}
        onCancel={onClose}
      />
    </Modal>
  );
}

/** A plain button that opens the purchase pop-up (used in headers and other tabs). */
export function BuyCreditsButton(
  props: Omit<Parameters<typeof BuyCreditsModal>[0], 'open' | 'onClose'> & {
    label?: string;
    variant?: 'primary' | 'secondary' | 'gold';
    disabled?: boolean;
  },
) {
  const [open, setOpen] = useState(false);
  const { label = 'Buy Credits', variant = 'gold', disabled, ...rest } = props;
  return (
    <>
      <Button type="button" variant={variant} disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <BuyCreditsModal open={open} onClose={() => setOpen(false)} {...rest} />
    </>
  );
}
