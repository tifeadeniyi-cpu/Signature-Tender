'use client';
import { useId, useState, useTransition } from 'react';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/feedback';
import { payForRequestWithAction } from '@/app/app/billing/actions';
import { cn } from '@/lib/cn';
import { money, type OffersView } from './money';

type Choice = 'single' | 'pack';

/**
 * "Ready to Send Your Document?": the payment step of a pay-per-request send. Three outcomes, one
 * checkout: pay for this request only (the default), buy a pack and use one credit now, or pay for
 * this request and add a pack for later. Nothing is pre-selected beyond the plain request, there is
 * no timer, and every amount comes from the server's price list.
 */
export function RequestPaymentChoice({
  requestId,
  offers,
  signers,
  purchased,
  allowance,
  subscribed,
  disabled,
}: {
  requestId: string;
  offers: OffersView;
  signers: number;
  purchased: number;
  allowance: number;
  subscribed: boolean;
  /** Real sending switched off: the choice is shown but checkout cannot start. */
  disabled: boolean;
}) {
  const uid = useId();
  const smallest = offers.packs[0]?.code ?? null;
  const [choice, setChoice] = useState<Choice>('single');
  const [packCode, setPackCode] = useState<string | null>(smallest);
  const [addOn, setAddOn] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pending, start] = useTransition();

  const req = offers.request;
  const cur = offers.currency;
  const pack = offers.packs.find((p) => p.code === packCode) ?? null;
  const extra = offers.packs.find((p) => p.code === addOn) ?? null;
  const requestLabel = req.source === 'overage' ? 'Additional signing request' : 'Signing request';

  const lines =
    choice === 'pack' && pack
      ? [{ label: `${pack.credits} signing credits`, cents: pack.amountCents }]
      : [
          { label: `Current ${requestLabel.toLowerCase()}`, cents: req.amountCents },
          ...(extra
            ? [{ label: `Additional ${extra.credits} credits`, cents: extra.amountCents }]
            : []),
        ];
  const subtotal = lines.reduce((s, l) => s + l.cents, 0);
  const remaining =
    choice === 'pack' && pack ? purchased + pack.credits - 1 : purchased + (extra?.credits ?? 0);

  function submit() {
    setError('');
    const option = choice === 'pack' ? 'pack' : extra ? 'single_plus_pack' : 'single';
    const code = choice === 'pack' ? packCode : (extra?.code ?? null);
    start(async () => {
      const r = await payForRequestWithAction(requestId, option, code);
      if (r && !r.ok) setError(r.message ?? 'Checkout could not start. No charge was made.');
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <dl
        className="grid grid-cols-2 gap-3 rounded-xl bg-ivory p-4 text-sm sm:grid-cols-4"
        aria-label="Signing request summary"
      >
        <Summary label="Documents" value="1" />
        <Summary label="Signers" value={String(signers)} />
        <Summary label="Request charge" value={money(req.amountCents, cur)} />
        <Summary label="Credit balance" value={String(purchased)} />
        {subscribed ? <Summary label="Plan requests left" value={String(allowance)} wide /> : null}
      </dl>

      <fieldset>
        <legend className="mb-2 font-semibold text-heading">How would you like to pay?</legend>
        <div className="grid gap-3 md:grid-cols-2">
          <Option
            name={`${uid}-choice`}
            checked={choice === 'single'}
            onSelect={() => setChoice('single')}
            title="Pay for this request"
            price={money(req.amountCents, cur)}
            detail="Pay for this signing request only."
          />
          {offers.packs.length > 0 ? (
            <Option
              name={`${uid}-choice`}
              checked={choice === 'pack'}
              onSelect={() => {
                setChoice('pack');
                if (!packCode) setPackCode(smallest);
              }}
              title="Buy credits & use one now"
              price={`from ${money(Math.min(...offers.packs.map((p) => p.amountCents)), cur)}`}
              detail="A credit pack pays for this request. The rest stay in your account."
            />
          ) : null}
        </div>
      </fieldset>

      {choice === 'pack' && offers.packs.length > 0 ? (
        <fieldset>
          <legend className="mb-2 font-semibold text-heading">Choose a credit pack</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {offers.packs.map((p) => (
              <PackRadio
                key={p.code}
                name={`${uid}-pack`}
                pack={p}
                currency={cur}
                checked={packCode === p.code}
                onSelect={() => setPackCode(p.code)}
              />
            ))}
          </div>
          {pack ? (
            <p
              className="mt-3 rounded-lg border border-gold/60 bg-ivory p-3 text-sm text-heading"
              role="status"
            >
              Your current request will use 1 of your {pack.credits} purchased credits. You&rsquo;ll
              have {remaining} remaining.
            </p>
          ) : null}
          <p className="mt-2 text-xs">
            Prefer to keep the whole pack for later? Choose &ldquo;Pay for this request&rdquo; and
            add credits below: you pay {money(req.amountCents, cur)} more and keep every pack
            credit.
          </p>
        </fieldset>
      ) : null}

      {choice === 'single' && offers.packs.length > 0 ? (
        <fieldset className="rounded-xl border border-border p-4">
          <legend className="px-1 font-semibold text-heading">
            Add Credits for Future Documents
          </legend>
          <p className="mb-3 text-sm">
            Save on your next signing requests by adding prepaid credits today. Optional.
          </p>
          <div className="flex flex-col gap-2">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-surface">
              <input
                type="radio"
                name={`${uid}-addon`}
                className="size-4 accent-[#0d1b33]"
                checked={addOn === null}
                onChange={() => setAddOn(null)}
              />
              <span className="font-medium text-heading">No additional credits</span>
            </label>
            {offers.packs.map((p) => (
              <label
                key={p.code}
                className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-surface"
              >
                <input
                  type="radio"
                  name={`${uid}-addon`}
                  className="size-4 accent-[#0d1b33]"
                  checked={addOn === p.code}
                  onChange={() => setAddOn(p.code)}
                />
                <span className="font-medium text-heading">Add {p.credits} credits</span>
                <span className="text-heading">{money(p.amountCents, cur)}</span>
                <span className="text-xs">
                  {money(p.perRequestCents, cur)} per request
                  {p.savingsPercent > 0 ? `, save ${p.savingsPercent}%` : ''}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="rounded-xl border border-border bg-white p-4" aria-live="polite">
        <h3 className="font-semibold text-heading">Order summary</h3>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {lines.map((l) => (
            <li key={l.label} className="flex justify-between gap-4">
              <span>{l.label}</span>
              <span className="text-heading">{money(l.cents, cur)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 flex justify-between border-t border-border pt-2 font-semibold text-heading">
          <span>Subtotal</span>
          <span>{money(subtotal, cur)}</span>
        </p>
        <p className="mt-1 text-xs">
          Any applicable tax is calculated and shown separately on Stripe&rsquo;s secure checkout
          before you pay.
        </p>
        <p className="mt-3 text-sm">
          After payment: this document is sent to your signers
          {remaining > 0
            ? `, and you'll have ${remaining} purchased ${remaining === 1 ? 'credit' : 'credits'} for future documents.`
            : '.'}
        </p>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button
        type="button"
        size="lg"
        className="w-full sm:w-auto"
        loading={pending}
        disabled={disabled || pending || (choice === 'pack' && !pack)}
        onClick={submit}
      >
        <Lock className="size-4" aria-hidden /> Continue to secure checkout · {money(subtotal, cur)}
      </Button>
      <p className="text-xs">
        Your document, signers, fields and settings are saved. If you leave checkout, nothing is
        charged and you can come back to this page.
      </p>
    </div>
  );
}

function Summary({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn(wide && 'col-span-2 sm:col-span-4')}>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-text">{label}</dt>
      <dd className="mt-0.5 text-base font-semibold text-heading">{value}</dd>
    </div>
  );
}

function Option({
  name,
  checked,
  onSelect,
  title,
  price,
  detail,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  price: string;
  detail: string;
}) {
  return (
    <label
      className={cn(
        'flex min-h-20 cursor-pointer items-start gap-3 rounded-xl border-2 bg-white p-4 transition-colors',
        checked ? 'border-primary bg-primary-surface' : 'border-border hover:border-gold',
      )}
    >
      <input
        type="radio"
        name={name}
        className="mt-1 size-5 accent-[#0d1b33]"
        checked={checked}
        onChange={onSelect}
      />
      <span className="flex flex-col">
        <span className="font-semibold text-heading">{title}</span>
        <span className="font-display text-2xl text-heading">{price}</span>
        <span className="text-sm">{detail}</span>
      </span>
    </label>
  );
}

function PackRadio({
  name,
  pack,
  currency,
  checked,
  onSelect,
}: {
  name: string;
  pack: OffersView['packs'][number];
  currency: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <label
      className={cn(
        'flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border-2 bg-white px-3 py-2',
        checked ? 'border-primary bg-primary-surface' : 'border-border hover:border-gold',
      )}
    >
      <input
        type="radio"
        name={name}
        className="size-4 accent-[#0d1b33]"
        checked={checked}
        onChange={onSelect}
      />
      <span className="flex flex-1 flex-col">
        <span className="font-semibold text-heading">
          {pack.credits} credits · {money(pack.amountCents, currency)}
        </span>
        <span className="text-xs">
          {money(pack.perRequestCents, currency)} per request
          {pack.savingsPercent > 0 ? `, save ${pack.savingsPercent}%` : ''}
        </span>
      </span>
      {pack.bestValue ? <Badge tone="success">Best value</Badge> : null}
    </label>
  );
}
