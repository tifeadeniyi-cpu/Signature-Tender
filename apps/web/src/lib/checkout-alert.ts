import 'server-only';
import type Stripe from 'stripe';
import { sendEmail } from './email';
import { env } from './env';
import { stripe } from './stripe';
import { alertRecipients, isCompletedCheckout, renderCheckoutAlert } from './checkout-alert-render';

/**
 * Emails the owner (CHECKOUT_ALERT_EMAILS) once per completed Stripe checkout. Never throws: a
 * failed alert must not make Stripe retry the payment. The idempotency key stops a duplicate if
 * the same session's event is delivered again.
 */
export async function sendCheckoutAlert(s: Stripe.Checkout.Session): Promise<void> {
  try {
    if (!isCompletedCheckout(s)) return;
    const { CHECKOUT_ALERT_EMAILS, EMAIL_TIMEZONE } = env();
    const to = alertRecipients(CHECKOUT_ALERT_EMAILS);
    if (!to.length) return;
    let products: string[] = [];
    try {
      const items = await stripe().checkout.sessions.listLineItems(s.id, { limit: 10 });
      products = items.data
        .map((li) => `${li.description ?? ''}${(li.quantity ?? 1) > 1 ? ` × ${li.quantity}` : ''}`)
        .filter((p) => p.trim());
    } catch {
      // A restricted key may not read line items; the alert falls back to our own metadata.
    }
    const mail = renderCheckoutAlert(s, { products, timeZone: EMAIL_TIMEZONE });
    for (const address of to) {
      await sendEmail(
        { ...mail, to: address, tags: [{ name: 'template', value: 'checkout_alert' }] },
        { idempotencyKey: `checkout-alert:${s.id}:${address}` },
      );
    }
  } catch (err) {
    console.error(`Checkout alert for ${s.id} was not sent`, err);
  }
}
