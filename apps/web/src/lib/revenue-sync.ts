import 'server-only';
import type Stripe from 'stripe';
import { recordCharge, recordDispute, recordRefund, type PayoutFacts } from '@st/core';
import { db } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { chargeFacts, disputeFacts, refundFacts } from '@/lib/stripe-events';

/**
 * Transactions & Revenue: records each charge (with Stripe's processing fee), refund and
 * dispute from verified webhook events. Everything is keyed by Stripe's ids, so retries are safe.
 */

const id = (v: string | { id: string } | null | undefined) =>
  v == null ? null : typeof v === 'string' ? v : v.id;

/** The subscription invoice a payment intent paid, for charges that no purchase row names. */
async function invoiceForIntent(pi: string | null): Promise<string | null> {
  if (!pi) return null;
  try {
    const list = await stripe().invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: pi },
      limit: 1,
    });
    return id(list.data[0]?.invoice) ?? null;
  } catch {
    return null;
  }
}

const unlinked = (l: { paymentId: string | null; studioPurchaseId: string | null }) =>
  !l.paymentId && !l.studioPurchaseId;

export async function syncCharge(charge: Stripe.Charge) {
  let bt: Stripe.BalanceTransaction | null = null;
  const btId = id(charge.balance_transaction);
  if (btId && charge.status === 'succeeded') {
    bt =
      typeof charge.balance_transaction === 'object' && charge.balance_transaction
        ? charge.balance_transaction
        : await stripe().balanceTransactions.retrieve(btId);
  }
  const link = await recordCharge(db(), chargeFacts(charge, bt));
  if (unlinked(link)) {
    const inv = await invoiceForIntent(id(charge.payment_intent));
    if (inv) await recordCharge(db(), chargeFacts(charge, bt, inv));
  }
}

export async function syncRefund(refund: Stripe.Refund) {
  const link = await recordRefund(db(), refundFacts(refund));
  if (unlinked(link)) {
    const inv = await invoiceForIntent(id(refund.payment_intent));
    if (inv) await recordRefund(db(), refundFacts(refund, inv));
  }
}

/** All refunds on a charge (charge.refunded carries only the running total). */
export async function syncChargeRefunds(charge: Stripe.Charge) {
  const refunds = await stripe().refunds.list({ charge: charge.id, limit: 100 });
  for (const r of refunds.data) await syncRefund(r);
}

export async function syncDispute(dispute: Stripe.Dispute) {
  return recordDispute(db(), disputeFacts(dispute));
}

/**
 * For events the existing billing flow already handles (refund and dispute totals, credit
 * reversal): the extra records are best effort, so a failure here never makes Stripe resend an
 * event that was otherwise processed. The daily reconciliation fills any gap.
 */
export async function bestEffort(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    console.error(`Revenue record (${label}) failed; reconciliation will retry`, err);
  }
}

/** A Stripe payout as the ledger stores it (no bank details: method and arrival only). */
export function payoutFacts(p: Stripe.Payout): PayoutFacts {
  return {
    id: p.id,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    method: p.method ?? null,
    automatic: p.automatic,
    arrivalDate: p.arrival_date ? new Date(p.arrival_date * 1000) : null,
    failureCode: p.failure_code ?? null,
    balanceTransaction: id(p.balance_transaction),
    livemode: p.livemode,
    created: new Date(p.created * 1000),
  };
}
