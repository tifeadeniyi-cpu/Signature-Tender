import type Stripe from 'stripe';
import { formatMinor } from '@st/core';
import { esc, oneLine } from './email/escape';

/**
 * The owner's "checkout completed" alert: a plain internal email built from the verified Stripe
 * Checkout Session. Pure, so it can be tested without Stripe or Resend.
 */

const id = (v: string | { id: string } | null | undefined) =>
  v == null ? null : typeof v === 'string' ? v : v.id;

/** Only real purchases: paid now, or nothing to pay (100% discount). Not saved-card setups. */
export function isCompletedCheckout(s: Stripe.Checkout.Session): boolean {
  return (
    s.mode !== 'setup' &&
    s.status === 'complete' &&
    (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')
  );
}

/** What was bought, from our own checkout metadata when Stripe's line items are not available. */
export function fallbackProduct(s: Stripe.Checkout.Session): string {
  if (s.metadata?.st_kind === 'signature_studio') return 'Signature Studio design';
  if (s.mode === 'subscription') return 'Plan subscription';
  if (s.metadata?.st_payment_id) return 'Signing credits / pay-per-request';
  return 'Checkout';
}

function dashboardUrl(s: Stripe.Checkout.Session): string | null {
  const base = `https://dashboard.stripe.com${s.livemode ? '' : '/test'}`;
  const sub = id(s.subscription);
  const pi = id(s.payment_intent);
  if (pi) return `${base}/payments/${pi}`;
  if (sub) return `${base}/subscriptions/${sub}`;
  return null;
}

export interface CheckoutAlert {
  subject: string;
  text: string;
  html: string;
}

export function renderCheckoutAlert(
  s: Stripe.Checkout.Session,
  opts: { products: string[]; timeZone: string; now?: Date },
): CheckoutAlert {
  const currency = (s.currency ?? 'usd').toUpperCase();
  const amount = formatMinor(s.amount_total ?? 0, currency);
  const product = opts.products.length
    ? opts.products.map((p) => oneLine(p, 120)).join(', ')
    : fallbackProduct(s);
  const when = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: opts.timeZone,
    timeZoneName: 'short',
  }).format(s.created ? new Date(s.created * 1000) : (opts.now ?? new Date()));
  const who = s.customer_details;
  const test = s.livemode ? '' : '[TEST] ';

  const rows: [string, string][] = [
    ['Product', product],
    ['Amount', `${amount} ${currency}`],
    ...(s.amount_subtotal != null && s.amount_subtotal !== s.amount_total
      ? ([['Before discounts/tax', formatMinor(s.amount_subtotal, currency)]] as [string, string][])
      : []),
    ['Customer', oneLine([who?.name, who?.email].filter(Boolean).join(' · ') || 'Not given', 160)],
    ...(who?.address?.country ? ([['Country', who.address.country]] as [string, string][]) : []),
    ['Type', s.mode === 'subscription' ? 'Subscription (first payment)' : 'One-time payment'],
    ['Completed', when],
    ['Mode', s.livemode ? 'Live' : 'Test'],
    ['Checkout session', s.id],
  ];
  const link = dashboardUrl(s);

  const subject = `${test}New checkout: ${amount} ${currency} · ${oneLine(product, 80)}`;
  const text = [
    `${test}A checkout was completed on Signature Tender.`,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(link ? ['', `View in Stripe: ${link}`] : []),
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#13233f;font-size:15px;line-height:1.5">
<p style="font-size:17px;margin:0 0 12px"><strong>${esc(test)}A checkout was completed on Signature Tender.</strong></p>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="color:#5b6577;padding-right:16px">${esc(k)}</td><td><strong>${esc(v)}</strong></td></tr>`).join('\n')}
</table>
${link ? `<p style="margin-top:16px"><a href="${esc(link)}" style="color:#13233f">View in Stripe</a></p>` : ''}
</body></html>`;
  return { subject, text, html };
}

/** Addresses from CHECKOUT_ALERT_EMAILS: comma or semicolon separated, deduplicated. */
export function alertRecipients(raw: string | undefined): string[] {
  const out = (raw ?? '')
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a));
  return [...new Set(out.map((a) => a.toLowerCase()))];
}
