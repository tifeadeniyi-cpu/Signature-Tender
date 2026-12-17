import type Stripe from 'stripe';
import type {
  ChargeFacts,
  CheckoutFacts,
  DisputeFacts,
  InvoiceFacts,
  RefundFacts,
  SubscriptionFacts,
} from '@st/core';

/** Pure mappings from verified Stripe objects to the plain facts the billing service accepts. */

const id = (v: string | { id: string } | null | undefined) =>
  v == null ? null : typeof v === 'string' ? v : v.id;
const date = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);

export function checkoutFacts(s: Stripe.Checkout.Session): CheckoutFacts {
  return {
    sessionId: s.id,
    mode: s.mode,
    paymentStatus: s.payment_status,
    amountSubtotal: s.amount_subtotal,
    currency: s.currency,
    paymentIntentId: id(s.payment_intent),
    invoiceId: id(s.invoice),
    customerId: id(s.customer),
    subscriptionId: id(s.subscription),
  };
}

export function subscriptionFacts(sub: Stripe.Subscription, deleted: boolean): SubscriptionFacts {
  const items = sub.items?.data ?? [];
  const starts = items.map((i) => i.current_period_start).filter(Boolean);
  const ends = items.map((i) => i.current_period_end).filter(Boolean);
  return {
    subscriptionId: sub.id,
    customerId: id(sub.customer)!,
    status: sub.status,
    planCode: sub.metadata?.st_plan_code ?? null,
    workspaceId: sub.metadata?.st_workspace_id ?? null,
    currentPeriodStart: starts.length ? date(Math.min(...starts)) : null,
    currentPeriodEnd: ends.length ? date(Math.max(...ends)) : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end || sub.cancel_at),
    deleted,
    currency: sub.currency ? sub.currency.toUpperCase() : null,
    unitAmount: items[0]?.price?.unit_amount ?? null,
  };
}

export function invoiceFacts(inv: Stripe.Invoice): InvoiceFacts {
  const details = inv.parent?.subscription_details ?? null;
  const lines = inv.lines?.data ?? [];
  const regular = lines.filter((l) => !l.parent?.subscription_item_details?.proration);
  const startFrom = regular.length ? regular : lines;
  return {
    invoiceId: inv.id!,
    customerId: id(inv.customer)!,
    number: inv.number ?? null,
    status: inv.status ?? 'draft',
    description: inv.description ?? lines[0]?.description ?? null,
    amountDue: inv.amount_due,
    amountPaid: inv.amount_paid,
    currency: inv.currency,
    hostedUrl: inv.hosted_invoice_url ?? null,
    pdfUrl: inv.invoice_pdf ?? null,
    billingReason: inv.billing_reason ?? null,
    createdAt: date(inv.created) ?? new Date(),
    subscriptionId: id(details?.subscription),
    planCode: details?.metadata?.st_plan_code ?? null,
    periodStart: startFrom.length ? date(Math.min(...startFrom.map((l) => l.period.start))) : null,
    periodEnd: lines.length ? date(Math.max(...lines.map((l) => l.period.end))) : null,
    attempted: Boolean(inv.attempted),
  };
}

export function chargeFacts(
  c: Stripe.Charge,
  bt: Stripe.BalanceTransaction | null,
  invoiceId: string | null = null,
): ChargeFacts {
  const card = c.payment_method_details?.card;
  return {
    chargeId: c.id,
    paymentIntentId: id(c.payment_intent),
    invoiceId,
    status: c.status,
    amount: c.amount,
    amountRefunded: c.amount_refunded,
    currency: c.currency,
    paymentMethodType: c.payment_method_details?.type ?? null,
    cardBrand: card?.brand ?? null,
    cardLast4: card?.last4 ?? null,
    failureCode: c.failure_code ?? null,
    receiptUrl: c.receipt_url ?? null,
    balanceTransactionId: id(c.balance_transaction),
    fee: bt ? bt.fee : null,
    net: bt ? bt.net : null,
    settlementCurrency: bt?.currency ?? null,
    settlementAmount: bt ? bt.amount : null,
    exchangeRate: bt?.exchange_rate ?? null,
    availableOn: bt ? date(bt.available_on) : null,
    livemode: c.livemode,
    created: date(c.created) ?? new Date(),
  };
}

export function refundFacts(r: Stripe.Refund, invoiceId: string | null = null): RefundFacts {
  return {
    refundId: r.id,
    chargeId: id(r.charge),
    paymentIntentId: id(r.payment_intent),
    invoiceId,
    amount: r.amount,
    currency: r.currency,
    status: r.status ?? 'pending',
    reason: r.reason ?? null,
    failureReason: r.failure_reason ?? null,
    created: date(r.created) ?? new Date(),
    adminRefundKey: r.metadata?.st_refund_key ?? null,
    automatic: Boolean(r.metadata?.st_purchase_id && r.reason === 'duplicate'),
  };
}

export function disputeFacts(d: Stripe.Dispute): DisputeFacts {
  return {
    disputeId: d.id,
    chargeId: id(d.charge),
    paymentIntentId: id(d.payment_intent),
    amount: d.amount,
    currency: d.currency,
    reason: d.reason ?? null,
    status: d.status,
    evidenceDueBy: date(d.evidence_details?.due_by),
    evidenceSubmitted: (d.evidence_details?.submission_count ?? 0) > 0,
    isChargeRefundable: d.is_charge_refundable ?? null,
    livemode: d.livemode,
    created: date(d.created) ?? new Date(),
  };
}
