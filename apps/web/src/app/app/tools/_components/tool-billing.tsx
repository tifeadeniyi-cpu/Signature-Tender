'use client';
import { useActionState, useEffect, useState } from 'react';
import { Coins, CreditCard, Info, ShieldAlert } from 'lucide-react';
import { buyDocumentCreditsAction, payOnceToolAction } from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';

/** What the server says a run costs (see quoteToolRun). */
export interface ToolQuote {
  tool: string;
  credits: number;
  charged: boolean;
  oneTimeCents: number | null;
  paidOnce: boolean;
  balance: number | null;
  canSpend: boolean;
  provider: 'built_in' | 'adobe' | 'openai' | 'mixed';
  providerMode: 'live' | 'mock' | 'unavailable' | null;
  sendsToThirdParty: boolean;
}
export type Payment = 'credits' | 'pay_once';

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

/** Quote for a session; refreshes when the session, its files or the settings change. */
export function useToolQuote(sessionId: string | null, key: string, params?: unknown) {
  const [quote, setQuote] = useState<ToolQuote | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void fetch(`/api/tools/sessions/${sessionId}/quote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ params: params ?? {} }),
      })
        .then((r) => (r.ok ? (r.json() as Promise<ToolQuote>) : null))
        .then((q) => {
          if (!cancelled && q) setQuote(q);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, key, tick]);
  return { quote, refresh: () => setTick((n) => n + 1) };
}

/** A fresh id per click: a network retry reuses it, so a run is never processed or charged twice. */
export function newRunId() {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export class NeedCreditsError extends Error {}

/** Posts a run. Throws NeedCreditsError on 402 so the caller can offer a purchase. */
export async function postRun<T>(
  sessionId: string,
  params: unknown,
  payment: Payment,
  runId: string,
): Promise<T> {
  const res = await fetch(`/api/tools/sessions/${sessionId}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ params, payment, runId }),
  });
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    needCredits?: boolean;
  };
  if (res.status === 402 || body.needCredits)
    throw new NeedCreditsError(body.error ?? 'Not enough Document Credits.');
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong. Please try again.');
  return body;
}

/**
 * Cost before processing: credits with the balance after, Pay Once when offered, or a free sample
 * when a development mock provider answers. Says when a third party processes the file.
 */
export function ToolCost({
  quote,
  payment,
  onPayment,
}: {
  quote: ToolQuote | null;
  payment: Payment;
  onPayment: (p: Payment) => void;
}) {
  if (!quote) return <p className="text-xs text-slate-500">Checking the cost…</p>;
  const mock = quote.providerMode === 'mock';
  const unavailable = quote.providerMode === 'unavailable';
  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-border bg-ivory/60 p-3 text-sm"
      data-testid="tool-cost"
    >
      {unavailable ? (
        <p className="flex items-start gap-2 text-error">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> This tool is not available
          yet.
        </p>
      ) : mock ? (
        <p className="flex items-start gap-2">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>
            <span className="font-semibold text-heading">Free sample.</span> The processing service
            is not connected in this environment, so a development stand-in produces a labelled
            sample. Nothing is charged.
          </span>
        </p>
      ) : !quote.charged && !quote.oneTimeCents ? (
        <p className="flex items-start gap-2">
          <Coins className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden />
          <span>
            <span className="font-semibold text-heading">Free in this preview.</span>{' '}
            {quote.credits ? `Planned cost: ${quote.credits} Document Credits.` : null}
          </span>
        </p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-semibold text-heading">How to pay</legend>
          {quote.charged ? (
            <label
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-lg border bg-white p-2',
                payment === 'credits' ? 'border-gold' : 'border-border',
              )}
            >
              <input
                type="radio"
                name="payment"
                className="mt-1"
                checked={payment === 'credits'}
                onChange={() => onPayment('credits')}
              />
              <span>
                <span className="block font-medium text-heading">
                  Use {quote.credits} Document Credit{quote.credits === 1 ? '' : 's'}
                </span>
                <span className="text-xs text-slate-500">
                  {quote.balance !== null
                    ? `Balance ${quote.balance.toLocaleString('en-US')} · after this run ${Math.max(0, quote.balance - quote.credits).toLocaleString('en-US')}`
                    : 'Charged only if processing succeeds.'}
                </span>
              </span>
            </label>
          ) : null}
          {quote.oneTimeCents ? (
            <label
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-lg border bg-white p-2',
                payment === 'pay_once' ? 'border-gold' : 'border-border',
              )}
            >
              <input
                type="radio"
                name="payment"
                className="mt-1"
                checked={payment === 'pay_once'}
                onChange={() => onPayment('pay_once')}
              />
              <span>
                <span className="block font-medium text-heading">
                  Pay once: {money(quote.oneTimeCents)}
                </span>
                <span className="text-xs text-slate-500">
                  {quote.paidOnce ? 'Paid. Ready to run.' : 'One use of this tool, paid by card.'}
                </span>
              </span>
            </label>
          ) : null}
          <p className="text-xs text-slate-500">
            Credits are set aside when processing starts and charged only when it succeeds.
          </p>
        </fieldset>
      )}
      {quote.sendsToThirdParty ? (
        <p className="text-xs text-slate-600">
          This file is processed by {quote.provider === 'openai' ? 'OpenAI' : 'Adobe PDF Services'}{' '}
          on our behalf. Your original stays unchanged.
        </p>
      ) : null}
    </div>
  );
}

/** "Need More Credits?": buy credits or pay once, then come back to the same session. */
export function NeedCredits({
  open,
  onClose,
  quote,
  sessionId,
  slug,
}: {
  open: boolean;
  onClose: () => void;
  quote: ToolQuote | null;
  sessionId: string;
  slug: string;
}) {
  const returnPath = `/app/tools/${slug}?session=${sessionId}`;
  const [buyState, buy, buying] = useActionState(buyDocumentCreditsAction, null);
  const [payState, pay, paying] = useActionState(payOnceToolAction, null);
  const need = quote ? Math.max(0, quote.credits - (quote.balance ?? 0)) : 0;
  const packs = [500, 1000, 2500, 5000].filter((p) => p >= need).slice(0, 3);
  const [credits, setCredits] = useState(packs[0] ?? 100);
  return (
    <Modal open={open} onClose={onClose} title="Need More Credits?" size="sm">
      <div className="flex flex-col gap-4 text-sm">
        <p>
          This run needs {quote?.credits ?? 0} Document Credits
          {quote?.balance !== null && quote?.balance !== undefined
            ? ` and you have ${quote.balance}`
            : ''}
          . Your files and settings are kept while you buy.
        </p>
        <form action={buy} className="flex flex-col gap-2">
          <input type="hidden" name="returnPath" value={returnPath} />
          <p className="font-semibold text-heading">Buy Document Credits</p>
          <div className="grid grid-cols-3 gap-2">
            {(packs.length ? packs : [need]).map((p) => (
              <label
                key={p}
                className={cn(
                  'cursor-pointer rounded-lg border p-2 text-center',
                  credits === p ? 'border-gold bg-ivory' : 'border-border',
                )}
              >
                <input
                  type="radio"
                  name="credits"
                  value={p}
                  className="sr-only"
                  checked={credits === p}
                  onChange={() => setCredits(p)}
                />
                <span className="block font-semibold text-heading">
                  {p.toLocaleString('en-US')}
                </span>
                <span className="text-xs">{money(p)}</span>
              </label>
            ))}
          </div>
          <Button type="submit" disabled={buying}>
            <Coins className="size-4" aria-hidden /> {buying ? 'Opening checkout…' : 'Buy credits'}
          </Button>
          {buyState && !buyState.ok ? (
            <p className="text-xs text-error">{buyState.message}</p>
          ) : null}
        </form>
        {quote?.oneTimeCents ? (
          <form action={pay} className="flex flex-col gap-2 border-t border-border pt-3">
            <input type="hidden" name="toolSessionId" value={sessionId} />
            <input type="hidden" name="returnPath" value={returnPath} />
            <Button type="submit" variant="secondary" disabled={paying}>
              <CreditCard className="size-4" aria-hidden /> Pay once: {money(quote.oneTimeCents)}
            </Button>
            {payState && !payState.ok ? (
              <p className="text-xs text-error">{payState.message}</p>
            ) : null}
          </form>
        ) : null}
        <p className="text-xs text-slate-500">Test mode on staging: no real card is charged.</p>
      </div>
    </Modal>
  );
}

/** Pay Once checkout for a session that has not paid yet. */
export function PayOnceButton({
  sessionId,
  slug,
  cents,
}: {
  sessionId: string;
  slug: string;
  cents: number;
}) {
  const [state, pay, paying] = useActionState(payOnceToolAction, null);
  return (
    <form action={pay} className="flex flex-col gap-1">
      <input type="hidden" name="toolSessionId" value={sessionId} />
      <input type="hidden" name="returnPath" value={`/app/tools/${slug}?session=${sessionId}`} />
      <Button type="submit" disabled={paying} className="w-full">
        <CreditCard className="size-4" aria-hidden />{' '}
        {paying ? 'Opening checkout…' : `Pay ${money(cents)} and continue`}
      </Button>
      {state && !state.ok ? <p className="text-xs text-error">{state.message}</p> : null}
    </form>
  );
}
