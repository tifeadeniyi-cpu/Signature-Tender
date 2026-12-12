'use client';
import { useActionState, useId, useState } from 'react';
import { Lock } from 'lucide-react';
import { formatCreditMoney as formatMoney, priceForCredits } from '@st/core/credits/rates';
import { buyDocumentCreditsAction } from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';

export interface BuyRate {
  currency: string;
  per100Minor: number;
  minCredits: number;
  maxCredits: number;
  allowCustom: boolean;
  headline: string;
  options: { credits: number; amountMinor: number }[];
}

const fmt = (n: number) => n.toLocaleString('en-US');

/** Radio list of packages (and a custom quantity for organizations), with a server action CTA. */
function PurchaseForm({
  rate,
  custom,
  defaultCredits,
  returnPath,
  disabled,
  disabledReason,
  compact,
  accountName,
  available,
  onChosen,
}: {
  rate: BuyRate;
  custom: boolean;
  defaultCredits: number;
  returnPath?: string;
  disabled?: boolean;
  disabledReason?: string;
  compact?: boolean;
  accountName?: string;
  available?: number;
  onChosen?: (n: number) => void;
}) {
  const [credits, setCredits] = useState(defaultCredits);
  const [customText, setCustomText] = useState('');
  const [useCustom, setUseCustom] = useState(false);
  const [state, act, pending] = useActionState(buyDocumentCreditsAction, null);
  const id = useId();
  const qty = useCustom ? Number(customText.replace(/,/g, '')) : credits;
  const valid =
    Number.isInteger(qty) && qty >= rate.minCredits && qty <= rate.maxCredits && qty > 0;
  const amount = valid ? priceForCredits(rate, qty) : 0;
  const shown = compact ? rate.options.slice(0, 6) : rate.options;
  return (
    <form action={act} className="flex flex-col gap-3">
      <input type="hidden" name="credits" value={valid ? qty : ''} />
      {returnPath ? <input type="hidden" name="returnPath" value={returnPath} /> : null}
      <fieldset>
        <legend className="sr-only">Credit package</legend>
        <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'sm:grid-cols-2')}>
          {shown.map((o) => {
            const on = !useCustom && credits === o.credits;
            return (
              <label
                key={o.credits}
                className={cn(
                  'flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-sm',
                  on
                    ? 'border-blue-700 bg-blue-50 ring-1 ring-blue-700'
                    : 'border-border bg-white hover:bg-slate-50',
                )}
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`${id}-pkg`}
                    checked={on}
                    onChange={() => {
                      setUseCustom(false);
                      setCredits(o.credits);
                      onChosen?.(o.credits);
                    }}
                    className="accent-blue-700"
                  />
                  <span className="font-semibold text-heading">{fmt(o.credits)} Credits</span>
                </span>
                <span className="tabular-nums">{formatMoney(o.amountMinor, rate.currency)}</span>
              </label>
            );
          })}
          {custom && rate.allowCustom ? (
            <label
              className={cn(
                'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-sm',
                useCustom
                  ? 'border-blue-700 bg-blue-50 ring-1 ring-blue-700'
                  : 'border-border bg-white',
              )}
            >
              <input
                type="radio"
                name={`${id}-pkg`}
                checked={useCustom}
                onChange={() => setUseCustom(true)}
                className="accent-blue-700"
              />
              <span className="font-semibold text-heading">Custom</span>
              <input
                inputMode="numeric"
                aria-label="Custom number of credits"
                placeholder={`${fmt(rate.minCredits)}–${fmt(rate.maxCredits)}`}
                value={customText}
                onFocus={() => setUseCustom(true)}
                onChange={(e) => setCustomText(e.target.value)}
                className="w-full min-w-0 rounded-md border border-border px-2 py-1 text-sm"
              />
            </label>
          ) : null}
        </div>
      </fieldset>
      {useCustom && customText && !valid ? (
        <p className="text-sm text-error" role="alert">
          Enter a whole number from {fmt(rate.minCredits)} to {fmt(rate.maxCredits)}.
        </p>
      ) : null}
      {!compact ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm">
          {accountName ? (
            <>
              <dt className="text-slate-text">Receiving account</dt>
              <dd className="text-right font-semibold text-heading">{accountName}</dd>
            </>
          ) : null}
          <dt className="text-slate-text">Credits being purchased</dt>
          <dd className="text-right font-semibold text-heading">{valid ? fmt(qty) : '—'}</dd>
          <dt className="text-slate-text">Reference rate</dt>
          <dd className="text-right">{rate.headline}</dd>
          <dt className="text-slate-text">Subtotal</dt>
          <dd className="text-right tabular-nums">
            {valid ? formatMoney(amount, rate.currency) : '—'}
          </dd>
          <dt className="text-slate-text">Taxes</dt>
          <dd className="text-right">Calculated at checkout where applicable</dd>
          {available !== undefined && valid ? (
            <>
              <dt className="text-slate-text">Balance after purchase</dt>
              <dd className="text-right">{fmt(available + qty)} credits</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <Button type="submit" variant="primary" loading={pending} disabled={disabled || !valid}>
        <Lock className="size-4" aria-hidden />{' '}
        {compact ? `Purchase ${valid ? fmt(qty) : ''} Credits` : 'Continue to Secure Checkout'}
      </Button>
      {disabled && disabledReason ? (
        <p className="text-xs text-slate-text">{disabledReason}</p>
      ) : null}
      <p className="text-xs text-slate-text">
        Minimum purchase {fmt(rate.minCredits)} credits. Every package has the same rate. Credits
        are not cash and cannot be withdrawn.
      </p>
      {state && !state.ok ? <Alert tone="error">{state.message}</Alert> : null}
    </form>
  );
}

/** The right-hand Purchase Credits card (compact) with a link into the full modal. */
export function PurchasePanel({
  title,
  description,
  rate,
  custom,
  disabled,
  disabledReason,
  accountName,
  available,
}: {
  title: string;
  description: string;
  rate: BuyRate;
  custom: boolean;
  disabled?: boolean;
  disabledReason?: string;
  accountName: string;
  available: number;
}) {
  const [open, setOpen] = useState(false);
  const start =
    rate.options.find((o) => o.credits === 1000)?.credits ?? rate.options[0]?.credits ?? 100;
  return (
    <section
      aria-labelledby="buy-credits-title"
      className="rounded-2xl border border-border bg-white p-5 shadow-card"
    >
      <h2 id="buy-credits-title" className="font-display text-xl text-heading">
        {title}
      </h2>
      <p className="mt-1 text-sm">{description}</p>
      <p className="mt-2 text-sm font-semibold text-blue-800">{rate.headline}</p>
      <div className="mt-3">
        <PurchaseForm
          rate={rate}
          custom={false}
          defaultCredits={start}
          compact
          disabled={disabled}
          disabledReason={disabledReason}
        />
      </div>
      {!disabled ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 text-sm font-semibold text-primary underline"
        >
          {custom ? 'More packages or a custom amount' : 'See all packages'}
        </button>
      ) : null}
      <BuyCreditsModal
        open={open}
        onClose={() => setOpen(false)}
        rate={rate}
        custom={custom}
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
  custom,
  accountName,
  available,
  returnPath,
}: {
  open: boolean;
  onClose: () => void;
  rate: BuyRate;
  custom: boolean;
  accountName: string;
  available: number;
  returnPath?: string;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Buy Document Credits" titleId="buy-dc-title">
      <dl className="mb-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-slate-text">Billing account</dt>
          <dd className="font-semibold text-heading">{accountName}</dd>
        </div>
        <div>
          <dt className="text-slate-text">Available credits</dt>
          <dd className="font-semibold text-heading">{fmt(available)}</dd>
        </div>
        <div>
          <dt className="text-slate-text">Conversion rate</dt>
          <dd className="font-semibold text-heading">{rate.headline}</dd>
        </div>
        <div>
          <dt className="text-slate-text">Currency</dt>
          <dd className="font-semibold text-heading">{rate.currency}</dd>
        </div>
      </dl>
      <PurchaseForm
        rate={rate}
        custom={custom}
        defaultCredits={
          rate.options.find((o) => o.credits === 1000)?.credits ?? rate.options[0]?.credits ?? 100
        }
        accountName={accountName}
        available={available}
        returnPath={returnPath}
      />
    </Modal>
  );
}

/** A plain button that opens the purchase modal (used in headers and other tabs). */
export function BuyCreditsButton(
  props: Omit<Parameters<typeof BuyCreditsModal>[0], 'open' | 'onClose'> & {
    label?: string;
    variant?: 'primary' | 'secondary' | 'gold';
    disabled?: boolean;
  },
) {
  const [open, setOpen] = useState(false);
  const { label = 'Purchase Credits', variant = 'primary', disabled, ...rest } = props;
  return (
    <>
      <Button type="button" variant={variant} disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <BuyCreditsModal open={open} onClose={() => setOpen(false)} {...rest} />
    </>
  );
}
