'use client';
import { useState } from 'react';
import { cn } from '@/lib/cn';

export interface PackageView {
  credits: number;
  price: string;
  unit: string;
  use: string;
}

/**
 * Credit package picker. Purchasing is off until Document Credits are approved, so the button
 * says so instead of pretending to check out.
 */
export function CreditPackages({
  packages,
  purchasable,
}: {
  packages: PackageView[];
  purchasable: boolean;
}) {
  const [sel, setSel] = useState(1);
  const chosen = packages[sel];
  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Credit packages"
        className="grid grid-cols-2 gap-3 sm:grid-cols-4"
      >
        {packages.map((p, i) => (
          <button
            key={p.credits}
            type="button"
            role="radio"
            aria-checked={sel === i}
            onClick={() => setSel(i)}
            className={cn(
              'flex flex-col items-center rounded-xl border-2 bg-white px-2 py-4 text-center transition focus-visible:outline-2 focus-visible:outline-primary',
              sel === i ? 'border-gold bg-ivory shadow-card' : 'border-border hover:border-gold/60',
            )}
          >
            <span className="font-display text-2xl text-heading">
              {p.credits.toLocaleString('en-US')}
            </span>
            <span className="text-xs font-semibold text-heading">Credits</span>
            <span className="mt-2 text-xl font-semibold text-heading">{p.price}</span>
            <span className="text-xs text-slate-600">({p.unit} per credit)</span>
            <span className="mt-2 text-[11px] text-slate-500">{p.use}</span>
          </button>
        ))}
      </div>
      {chosen ? (
        <p className="mt-4 text-center text-sm" aria-live="polite">
          Selected: <strong>{chosen.credits.toLocaleString('en-US')} credits</strong> for{' '}
          <strong>{chosen.price}</strong>. Taxes, if any, are shown at checkout.
        </p>
      ) : null}
      <div className="mt-4 flex flex-col items-center gap-2">
        <button
          type="button"
          disabled={!purchasable}
          className="inline-flex h-12 w-full max-w-sm items-center justify-center rounded-lg bg-gold font-semibold text-primary hover:bg-soft-gold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {chosen ? `Buy ${chosen.credits.toLocaleString('en-US')}` : 'Buy Document Credits'}
        </button>
        {!purchasable ? (
          <p className="text-xs text-slate-600">
            Staging preview: Document Credits can&apos;t be bought yet. Checkout opens once the
            credit system is approved.
          </p>
        ) : null}
      </div>
    </div>
  );
}
