'use client';
import { useEffect } from 'react';

declare global {
  interface Window { gtag?: (...args: unknown[]) => void }
}

/**
 * Reports one verified purchase to Google Ads. Rendered only after our Stripe webhook has
 * confirmed the payment. The transaction id is the Checkout Session id, so Google drops
 * duplicates if the page is reloaded; sessionStorage stops repeats in the same tab.
 * Sends only the amount, currency and an opaque id: no names, emails or document details.
 */
export function PurchaseConversion({ tagId, label, transactionId, value, currency }: {
  tagId: string; label: string; transactionId: string; value: number; currency: string;
}) {
  useEffect(() => {
    const key = `st-conv:${transactionId}`;
    try { if (sessionStorage.getItem(key)) return; } catch { /* storage blocked */ }
    let tries = 0;
    const send = () => {
      if (!window.gtag) { if (tries++ < 20) setTimeout(send, 500); return; }
      window.gtag('event', 'conversion', { send_to: `${tagId}/${label}`, value, currency, transaction_id: transactionId });
      try { sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
    };
    send();
  }, [tagId, label, transactionId, value, currency]);
  return null;
}
