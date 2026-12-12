import { and, eq, or, sql } from 'drizzle-orm';
import { schema, withBillingSystem, type Database } from '@st/db';

/**
 * Keeps the payment lifecycle records that Transactions & Revenue reports on: each Stripe charge
 * (with its processing fee), each refund, and each dispute through to its outcome. Called only by
 * the verified Stripe webhook and the reconciliation job, as the billing system. Every write is an
 * upsert keyed by Stripe's own id, so a retried or out-of-order event never double counts.
 *
 * These records sit beside payments and signature_purchases; they never change what a customer
 * paid or was granted, except where a dispute is won (see recordDispute).
 */

type Tx = Parameters<Parameters<typeof withBillingSystem>[1]>[0];

interface Link {
  paymentId: string | null;
  studioPurchaseId: string | null;
  workspaceId: string | null;
  ownerUserId: string | null;
}

/** Finds the purchase a Stripe payment intent (or invoice) paid for. */
async function linkFor(tx: Tx, pi: string | null, invoiceId: string | null): Promise<Link> {
  if (pi || invoiceId) {
    const conds = [
      pi ? eq(schema.payments.stripePaymentIntentId, pi) : undefined,
      invoiceId ? eq(schema.payments.stripeInvoiceId, invoiceId) : undefined,
    ].filter(Boolean);
    const [p] = await tx
      .select({ id: schema.payments.id, ws: schema.payments.workspaceId, by: schema.payments.createdBy })
      .from(schema.payments)
      .where(conds.length === 1 ? conds[0] : or(...conds));
    if (p) return { paymentId: p.id, studioPurchaseId: null, workspaceId: p.ws, ownerUserId: p.by };
  }
  if (pi) {
    const [s] = await tx
      .select({ id: schema.signaturePurchases.id, owner: schema.signaturePurchases.ownerUserId })
      .from(schema.signaturePurchases)
      .where(eq(schema.signaturePurchases.stripePaymentIntentId, pi));
    if (s) return { paymentId: null, studioPurchaseId: s.id, workspaceId: null, ownerUserId: s.owner };
  }
  return { paymentId: null, studioPurchaseId: null, workspaceId: null, ownerUserId: null };
}

export interface ChargeFacts {
  chargeId: string;
  paymentIntentId: string | null;
  invoiceId: string | null;
  status: string;
  amount: number;
  amountRefunded: number;
  currency: string;
  paymentMethodType: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  failureCode: string | null;
  receiptUrl: string | null;
  balanceTransactionId: string | null;
  fee: number | null;
  net: number | null;
  settlementCurrency: string | null;
  /** Stripe's balance transaction amount and exchange rate (settlement currency), when known. */
  settlementAmount?: number | null;
  exchangeRate?: number | null;
  availableOn: Date | null;
  livemode: boolean;
  created: Date;
}

export async function recordCharge(db: Database, f: ChargeFacts) {
  return withBillingSystem(db, async (tx) => {
    const link = await linkFor(tx, f.paymentIntentId, f.invoiceId);
    const row = {
      id: f.chargeId,
      stripePaymentIntentId: f.paymentIntentId,
      stripeInvoiceId: f.invoiceId,
      ...link,
      status: f.status,
      amountCents: f.amount,
      amountRefundedCents: f.amountRefunded,
      currency: f.currency.toUpperCase(),
      paymentMethodType: f.paymentMethodType,
      cardBrand: f.cardBrand,
      cardLast4: f.cardLast4 && /^\d{4}$/.test(f.cardLast4) ? f.cardLast4 : null,
      failureCode: f.failureCode,
      receiptUrl: f.receiptUrl && /^https:\/\/[a-z0-9.-]*stripe\.com\//.test(f.receiptUrl) ? f.receiptUrl : null,
      balanceTransactionId: f.balanceTransactionId,
      feeCents: f.fee,
      netCents: f.net,
      settlementCurrency: f.settlementCurrency?.toUpperCase() ?? null,
      settlementAmountCents: f.settlementAmount ?? null,
      exchangeRate: f.exchangeRate == null ? null : String(f.exchangeRate),
      availableOn: f.availableOn,
      livemode: f.livemode,
      chargedAt: f.created,
    };
    const { id: _id, ...update } = row;
    await tx
      .insert(schema.paymentCharges)
      .values(row)
      .onConflictDoUpdate({
        target: schema.paymentCharges.id,
        set: {
          ...update,
          // A later event without the fee must not erase a fee already recorded.
          feeCents: sql`coalesce(excluded.fee_cents, ${schema.paymentCharges.feeCents})`,
          netCents: sql`coalesce(excluded.net_cents, ${schema.paymentCharges.netCents})`,
          settlementAmountCents: sql`coalesce(excluded.settlement_amount_cents, ${schema.paymentCharges.settlementAmountCents})`,
          exchangeRate: sql`coalesce(excluded.exchange_rate, ${schema.paymentCharges.exchangeRate})`,
          balanceTransactionId: sql`coalesce(excluded.balance_transaction_id, ${schema.paymentCharges.balanceTransactionId})`,
          paymentId: sql`coalesce(excluded.payment_id, ${schema.paymentCharges.paymentId})`,
          studioPurchaseId: sql`coalesce(excluded.studio_purchase_id, ${schema.paymentCharges.studioPurchaseId})`,
          updatedAt: new Date(),
        },
      });
    return link;
  });
}

export interface RefundFacts {
  refundId: string;
  chargeId: string | null;
  paymentIntentId: string | null;
  invoiceId?: string | null;
  amount: number;
  currency: string;
  status: string;
  reason: string | null;
  failureReason: string | null;
  created: Date;
  /** The staff refund this confirms, from the refund's metadata. */
  adminRefundKey?: string | null;
  /** Set when Signature Tender itself refunded a duplicate Studio payment. */
  automatic?: boolean;
}

/**
 * Records a refund from Stripe. A refund staff started (matched by its idempotency key in the
 * metadata) is updated in place, so it moves from requested to succeeded only on Stripe's word.
 */
export async function recordRefund(db: Database, f: RefundFacts) {
  return withBillingSystem(db, async (tx) => {
    const link = await linkFor(tx, f.paymentIntentId, f.invoiceId ?? null);
    const done = f.status === 'succeeded' ? f.created : null;
    if (f.adminRefundKey) {
      const [own] = await tx
        .select({ id: schema.paymentRefunds.id })
        .from(schema.paymentRefunds)
        .where(eq(schema.paymentRefunds.idempotencyKey, f.adminRefundKey));
      if (own) {
        await tx
          .update(schema.paymentRefunds)
          .set({
            stripeRefundId: f.refundId,
            chargeId: f.chargeId,
            status: f.status,
            failureReason: f.failureReason,
            processedAt: done,
            updatedAt: new Date(),
          })
          .where(eq(schema.paymentRefunds.id, own.id));
        return { id: own.id, ...link };
      }
    }
    const [r] = await tx
      .insert(schema.paymentRefunds)
      .values({
        stripeRefundId: f.refundId,
        chargeId: f.chargeId,
        stripePaymentIntentId: f.paymentIntentId,
        paymentId: link.paymentId,
        studioPurchaseId: link.studioPurchaseId,
        amountCents: f.amount,
        currency: f.currency.toUpperCase(),
        status: f.status,
        reasonCode: f.reason,
        origin: f.automatic ? 'automatic' : 'stripe',
        failureReason: f.failureReason,
        requestedAt: f.created,
        processedAt: done,
      })
      .onConflictDoUpdate({
        target: schema.paymentRefunds.stripeRefundId,
        set: {
          status: f.status,
          failureReason: f.failureReason,
          processedAt: sql`coalesce(${schema.paymentRefunds.processedAt}, ${done?.toISOString() ?? null}::timestamptz)`,
          paymentId: sql`coalesce(${schema.paymentRefunds.paymentId}, excluded.payment_id)`,
          studioPurchaseId: sql`coalesce(${schema.paymentRefunds.studioPurchaseId}, excluded.studio_purchase_id)`,
          updatedAt: new Date(),
        },
      })
      .returning({ id: schema.paymentRefunds.id });
    return { id: r!.id, ...link };
  });
}

export interface DisputeFacts {
  disputeId: string;
  chargeId: string | null;
  paymentIntentId: string | null;
  amount: number;
  currency: string;
  reason: string | null;
  status: string;
  evidenceDueBy: Date | null;
  evidenceSubmitted: boolean;
  isChargeRefundable: boolean | null;
  livemode: boolean;
  created: Date;
}

const CLOSED = ['won', 'lost', 'warning_closed', 'prevented'];
const WON = ['won', 'warning_closed', 'prevented'];

/**
 * Records a dispute and its outcome. When a dispute closes in our favour, the purchase goes back
 * to paid: credits taken back when it opened are returned (only those, once), and a Studio
 * design's access is restored. A lost dispute changes nothing further: the purchase stays
 * disputed and its credits stay reversed, as when it opened.
 */
export async function recordDispute(db: Database, f: DisputeFacts) {
  return withBillingSystem(db, async (tx) => {
    const link = await linkFor(tx, f.paymentIntentId, null);
    const closedAt = CLOSED.includes(f.status) ? new Date() : null;
    const [before] = await tx
      .select({ status: schema.paymentDisputes.status })
      .from(schema.paymentDisputes)
      .where(eq(schema.paymentDisputes.id, f.disputeId));
    await tx
      .insert(schema.paymentDisputes)
      .values({
        id: f.disputeId,
        chargeId: f.chargeId,
        stripePaymentIntentId: f.paymentIntentId,
        paymentId: link.paymentId,
        studioPurchaseId: link.studioPurchaseId,
        amountCents: f.amount,
        currency: f.currency.toUpperCase(),
        reason: f.reason,
        status: f.status,
        evidenceDueBy: f.evidenceDueBy,
        evidenceSubmitted: f.evidenceSubmitted,
        isChargeRefundable: f.isChargeRefundable,
        livemode: f.livemode,
        openedAt: f.created,
        closedAt,
      })
      .onConflictDoUpdate({
        target: schema.paymentDisputes.id,
        set: {
          amountCents: f.amount,
          reason: f.reason,
          status: f.status,
          evidenceDueBy: f.evidenceDueBy,
          evidenceSubmitted: f.evidenceSubmitted,
          isChargeRefundable: f.isChargeRefundable,
          closedAt: sql`coalesce(${schema.paymentDisputes.closedAt}, ${closedAt?.toISOString() ?? null}::timestamptz)`,
          updatedAt: new Date(),
        },
      });
    const nowWon = WON.includes(f.status) && !WON.includes(before?.status ?? '');
    if (!nowWon) return { ...link, restored: 0 };
    let restored = 0;
    if (link.paymentId) {
      const [p] = await tx
        .select()
        .from(schema.payments)
        .where(eq(schema.payments.id, link.paymentId))
        .for('update');
      if (p && p.status === 'disputed') {
        await tx
          .update(schema.payments)
          .set({
            status: p.amountRefundedCents > 0 ? 'partially_refunded' : 'paid',
            updatedAt: new Date(),
          })
          .where(eq(schema.payments.id, p.id));
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'credits:' + p.workspaceId}, 0))`,
        );
        const [{ taken } = { taken: 0 }] = await tx
          .select({ taken: sql<number>`coalesce(-sum(${schema.creditLedger.delta}), 0)::int` })
          .from(schema.creditLedger)
          .where(
            and(
              eq(schema.creditLedger.paymentId, p.id),
              eq(schema.creditLedger.entryType, 'reversal'),
              sql`${schema.creditLedger.idempotencyKey} like ${`reversal:${p.id}:dispute:%`}`,
            ),
          );
        if (taken > 0) {
          const ins = await tx
            .insert(schema.creditLedger)
            .values({
              workspaceId: p.workspaceId,
              entryType: 'reversal',
              bucket: 'purchased',
              delta: taken,
              paymentId: p.id,
              idempotencyKey: `dispute_won:${f.disputeId}`,
              note: 'Dispute won: credits returned',
            })
            .onConflictDoNothing({ target: schema.creditLedger.idempotencyKey })
            .returning({ id: schema.creditLedger.id });
          if (ins.length) restored = taken;
        }
      }
    } else if (link.studioPurchaseId) {
      const [s] = await tx
        .select()
        .from(schema.signaturePurchases)
        .where(eq(schema.signaturePurchases.id, link.studioPurchaseId))
        .for('update');
      if (s && s.paymentStatus === 'disputed') {
        await tx
          .update(schema.signaturePurchases)
          .set({ paymentStatus: 'paid', updatedAt: new Date() })
          .where(eq(schema.signaturePurchases.id, s.id));
        const [active] = await tx
          .select({ id: schema.signatureEntitlements.id })
          .from(schema.signatureEntitlements)
          .where(
            and(
              eq(schema.signatureEntitlements.signatureDesignId, s.signatureDesignId),
              eq(schema.signatureEntitlements.accessStatus, 'active'),
            ),
          );
        if (!active)
          await tx
            .update(schema.signatureEntitlements)
            .set({ accessStatus: 'active', revokedAt: null, revokeReason: null })
            .where(
              and(
                eq(schema.signatureEntitlements.purchaseId, s.id),
                eq(schema.signatureEntitlements.revokeReason, 'dispute'),
              ),
            );
      }
    }
    await tx.insert(schema.auditEvents).values({
      workspaceId: null,
      actorUserId: null,
      actorType: 'system',
      action: 'billing.dispute_won',
      targetType: link.paymentId ? 'payment' : 'signature_purchase',
      targetId: link.paymentId ?? link.studioPurchaseId ?? f.disputeId,
      metadata: { dispute: f.disputeId, creditsReturned: restored },
    });
    return { ...link, restored };
  });
}
