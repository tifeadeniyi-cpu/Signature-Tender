import { describe, it, expect } from 'vitest';
import type Stripe from 'stripe';
import {
  alertRecipients,
  fallbackProduct,
  isCompletedCheckout,
  renderCheckoutAlert,
} from './checkout-alert-render';

const session = (over: Partial<Stripe.Checkout.Session> = {}) =>
  ({
    id: 'cs_live_1',
    object: 'checkout.session',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 231000,
    amount_subtotal: 231000,
    currency: 'ngn',
    livemode: true,
    created: 1797000000,
    payment_intent: 'pi_1',
    subscription: null,
    metadata: { st_payment_id: 'p1', st_workspace_id: 'w1' },
    customer_details: { name: 'Ada <b>', email: 'ada@example.com', address: { country: 'NG' } },
    ...over,
  }) as unknown as Stripe.Checkout.Session;

describe('checkout alert', () => {
  it('only fires for real purchases', () => {
    expect(isCompletedCheckout(session())).toBe(true);
    expect(isCompletedCheckout(session({ payment_status: 'no_payment_required' }))).toBe(true);
    expect(isCompletedCheckout(session({ payment_status: 'unpaid' }))).toBe(false);
    expect(
      isCompletedCheckout(session({ mode: 'setup', payment_status: 'no_payment_required' })),
    ).toBe(false);
  });

  it('shows product, charged currency, customer and a Stripe link', () => {
    const m = renderCheckoutAlert(session(), {
      products: ['5 signing credits'],
      timeZone: 'America/Chicago',
    });
    expect(m.subject).toContain('NGN');
    expect(m.subject).toContain('5 signing credits');
    expect(m.subject.startsWith('[TEST]')).toBe(false);
    expect(m.text).toContain('Customer: Ada <b> · ada@example.com');
    expect(m.text).toContain('Country: NG');
    expect(m.text).toContain('https://dashboard.stripe.com/payments/pi_1');
    expect(m.html).not.toContain('<b>');
  });

  it('marks test mode and falls back to our metadata for the product', () => {
    const s = session({ livemode: false, metadata: { st_kind: 'signature_studio' } });
    const m = renderCheckoutAlert(s, { products: [], timeZone: 'UTC' });
    expect(m.subject.startsWith('[TEST] ')).toBe(true);
    expect(m.text).toContain('Signature Studio design');
    expect(m.text).toContain('dashboard.stripe.com/test/payments/pi_1');
    expect(fallbackProduct(session({ mode: 'subscription', metadata: {} }))).toBe(
      'Plan subscription',
    );
  });

  it('parses the recipient list', () => {
    expect(alertRecipients('a@x.com, B@x.com;a@x.com  bad')).toEqual(['a@x.com', 'b@x.com']);
    expect(alertRecipients('')).toEqual([]);
  });
});
