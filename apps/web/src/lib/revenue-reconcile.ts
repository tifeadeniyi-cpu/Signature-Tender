import 'server-only';
import type Stripe from 'stripe';
import {
  knownStripeCharges,
  recordPayout,
  revenueMissingCharges,
  runLedgerChecks,
  runRevenueReconciliation,
  type ReconcileStripeSide,
} from '@st/core';
import { db } from '@/lib/db';
import { stripe, stripeConfigured } from '@/lib/stripe';
import { payoutFacts, syncCharge } from '@/lib/revenue-sync';

const id = (v: string | { id: string } | null | undefined) =>
  v == null ? null : typeof v === 'string' ? v : v.id;

/**
 * Reconciliation: first fills in charges our records lack (purchases made before charges were
 * stored), then compares the last three days of Stripe charges with our purchases, then runs the
 * database checks, which raise one alert per exception. Read-only towards Stripe.
 */
export async function reconcileRevenue(staffUserId: string | null) {
  let side: ReconcileStripeSide | null = null;
  if (stripeConfigured()) {
    side = { checked: 0, orphans: [] };
    try {
      const s = stripe();
      for (const pi of await revenueMissingCharges(db(), 50)) {
        const list = await s.charges.list({ payment_intent: pi, limit: 5 });
        for (const c of list.data) await syncCharge(c).catch((e) => console.error('Charge sync', e));
      }
      const since = Math.floor(Date.now() / 1000) - 3 * 86_400;
      const charges: Stripe.Charge[] = [];
      let after: string | undefined;
      for (let page = 0; page < 3; page++) {
        const r = await s.charges.list({ created: { gte: since }, limit: 100, ...(after ? { starting_after: after } : {}) });
        charges.push(...r.data);
        if (!r.has_more || !r.data.length) break;
        after = r.data[r.data.length - 1]!.id;
      }
      const paid = charges.filter((c) => c.status === 'succeeded');
      side.checked = paid.length;
      const asked = paid.map((c) => ({ id: c.id, paymentIntent: id(c.payment_intent) }));
      let known = await knownStripeCharges(db(), asked);
      const unknown = paid.filter((c) => !known.has(c.id));
      if (unknown.length) {
        // A subscription charge links through its invoice, which syncCharge resolves.
        for (const c of unknown) await syncCharge(c).catch((e) => console.error('Charge sync', e));
        known = await knownStripeCharges(db(), asked);
      }
      side.orphans = paid
        .filter((c) => !known.has(c.id))
        .map((c) => ({ id: c.id, amount: c.amount, currency: c.currency, created: new Date(c.created * 1000).toISOString().slice(0, 16) }));
    } catch (err) {
      console.error('Stripe reconciliation step failed', err);
      side.error = 'Stripe could not be reached; only our own records were checked.';
    }
  }
  const r = await runRevenueReconciliation(db(), staffUserId, side);
  // Sales & Usage Ledger: recent payouts (in case a payout event was missed), then the ledger's
  // own checks (duplicate grants, unsent charged requests, unmatched refunds, thresholds).
  if (stripeConfigured()) {
    try {
      const payouts = await stripe().payouts.list({ limit: 20 });
      for (const p of payouts.data) await recordPayout(db(), payoutFacts(p));
    } catch (err) {
      console.error('Stripe payout sync failed', err);
    }
  }
  const ledger = await runLedgerChecks(db(), staffUserId);
  return { ...r, exceptions: r.exceptions + ledger };
}
