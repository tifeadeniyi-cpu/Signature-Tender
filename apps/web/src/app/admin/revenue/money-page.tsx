import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, ShieldCheck, ShieldAlert } from 'lucide-react';
import { reauthForMoneyAction } from './actions';
import { freshSignInLeft } from './fresh';

/** Frame for the money-action pages: back link, title, and the fresh sign-in check. */
export async function MoneyPage({
  title,
  intro,
  back,
  next,
  needsFresh = true,
  live,
  children,
}: {
  title: string;
  intro: string;
  back: { href: string; label: string };
  /** This page's own path, to return to after signing in again. */
  next: string;
  needsFresh?: boolean;
  /** Whether Stripe is in live mode (real money). */
  live?: boolean;
  children: (fresh: boolean) => ReactNode;
}) {
  const left = needsFresh ? await freshSignInLeft() : 1;
  const fresh = left > 0;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <Link href={back.href} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> {back.label}
      </Link>
      <div>
        <h1 className="font-display text-3xl">{title}</h1>
        <p className="mt-1 text-sm">{intro}</p>
      </div>
      {live != null ? (
        <p className={`rounded-lg px-3 py-2 text-sm font-semibold ${live ? 'bg-[#F8E4E9] text-[#9D1737]' : 'bg-soft-gold text-heading'}`}>
          {live ? 'Live Stripe account: this moves real money.' : 'Stripe test mode: no real money moves.'}
        </p>
      ) : null}
      {needsFresh ? (
        fresh ? (
          <p className="flex items-center gap-2 rounded-lg bg-success-bg px-3 py-2 text-sm text-success">
            <ShieldCheck className="size-4" aria-hidden />
            Recent sign-in confirmed. Money actions are allowed for about {Math.max(1, Math.round(left / 60_000))} more minute
            {Math.round(left / 60_000) === 1 ? '' : 's'}.
          </p>
        ) : (
          <form action={reauthForMoneyAction} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-soft-gold bg-ivory px-4 py-3 text-sm">
            <input type="hidden" name="next" value={next} />
            <span className="flex items-center gap-2">
              <ShieldAlert className="size-4 text-[#9D1737]" aria-hidden />
              Money actions need a sign-in from the last 15 minutes. Sign in again to continue; you come back to this page.
            </span>
            <button type="submit" className="h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:opacity-90">
              Sign in again
            </button>
          </form>
        )
      ) : null}
      <section className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">{children(fresh)}</section>
    </div>
  );
}
