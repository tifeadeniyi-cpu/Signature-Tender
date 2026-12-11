'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Globe } from 'lucide-react';
import { setCountryAction } from '@/lib/market-actions';

export interface SelectableMarket {
  countryCode: string;
  name: string;
  currency: string;
}

/**
 * Lets a visitor pick the country prices are shown for, or go back to automatic detection.
 * A native select keeps it keyboard and screen-reader friendly without a dialog.
 */
export function CountrySelector({
  markets,
  country,
  explicit,
}: {
  markets: SelectableMarket[];
  country: string;
  explicit: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [value, setValue] = useState(explicit ? country : 'auto');
  const current = markets.find((m) => m.countryCode === country);
  const change = (next: string) => {
    setValue(next);
    start(async () => {
      await setCountryAction(next);
      router.refresh();
    });
  };
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
      <Globe className="size-4 text-primary" aria-hidden />
      <label htmlFor="price-country">Prices for</label>
      <select
        id="price-country"
        value={value}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
        className="rounded-lg border border-border bg-white px-2 py-1 text-heading disabled:opacity-60"
      >
        <option value="auto">
          {current ? `${current.name} (detected automatically)` : 'Detect automatically'}
        </option>
        {markets.map((m) => (
          <option key={m.countryCode} value={m.countryCode}>
            {m.name} ({m.currency})
          </option>
        ))}
      </select>
      <span aria-live="polite" className="sr-only">
        {pending ? 'Updating prices' : ''}
      </span>
    </div>
  );
}
