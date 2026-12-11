'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  adjustRevenueCredits,
  failRefundRequest,
  flagTransaction,
  planSubscriptionAction,
  recordSubscriptionAction,
  requestRefund,
  updateDispute,
  updateRevenueAlert,
} from '@st/core';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { safeNextPath } from '@/lib/next-path';
import { updateSubscriptionPlan } from '@/lib/plan-change';
import { WORKSPACE_COOKIE, requireAdmin } from '@/lib/session';
import { stripe, stripeConfigured } from '@/lib/stripe';
import { syncRefund } from '@/lib/revenue-sync';
import { reconcileRevenue } from '@/lib/revenue-reconcile';
import { isFreshSignIn } from './fresh';

export type ActionResult = { ok: boolean; message: string } | null;

const NOT_FRESH: ActionResult = {
  ok: false,
  message: 'For money actions you must have signed in within the last 15 minutes. Use "Sign in again" above, then repeat this.',
};

function friendly(err: unknown, fallback: string): ActionResult {
  if (err instanceof AppError) return { ok: false, message: err.message };
  console.error(fallback, err);
  return { ok: false, message: fallback };
}

/** Stripe's own message for a refused request (card declined, already refunded…), never secrets. */
function stripeMessage(err: unknown): string {
  const e = err as { type?: string; message?: string; code?: string };
  if (e?.type?.startsWith('Stripe') && e.message) return e.message.slice(0, 300);
  return 'Stripe could not be reached.';
}

/** Signs out and returns to the same money-action form after signing in again. */
export async function reauthForMoneyAction(form: FormData) {
  await requireAdmin('revenue.manage', 'revenue_reauth');
  const next = safeNextPath(String(form.get('next') ?? '')) ?? '/admin';
  await auth().api.signOut({ headers: await headers() });
  (await cookies()).delete(WORKSPACE_COOKIE);
  redirect(`/sign-in?next=${encodeURIComponent(next)}`);
}

export async function refundAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'revenue_refund');
  if (!(await isFreshSignIn())) return NOT_FRESH;
  if (!stripeConfigured()) return { ok: false, message: 'Stripe is not configured here.' };
  const amount = Math.round(Number(String(form.get('amount') ?? '').replace(/[^0-9.]/g, '')) * 100);
  let req: Awaited<ReturnType<typeof requestRefund>>;
  try {
    req = await requestRefund(db(), user.id, {
      saleId: String(form.get('saleId') ?? ''),
      amountCents: amount,
      reasonCode: String(form.get('reasonCode') ?? ''),
      note: String(form.get('note') ?? ''),
      key: String(form.get('key') ?? ''),
    });
  } catch (err) {
    return friendly(err, 'The refund could not be recorded. Nothing was refunded.');
  }
  if (req.repeat && req.status !== 'requested') {
    return { ok: true, message: `This refund was already submitted (status: ${req.status}).` };
  }
  try {
    const refund = await stripe().refunds.create(
      {
        payment_intent: req.paymentIntentId,
        amount: req.amountCents,
        reason: req.stripeReason,
        metadata: { st_refund_key: req.key, st_kind: 'admin_refund', st_ref: req.ref },
      },
      { idempotencyKey: `admin_refund:${req.key}` },
    );
    // Stripe's answer is the provider confirmation: succeeded, pending or failed as Stripe says.
    await syncRefund(refund);
    revalidatePath('/admin/revenue');
    if (refund.status === 'succeeded')
      return { ok: true, message: `Stripe confirmed the refund of ${(req.amountCents / 100).toFixed(2)} ${req.currency} for ${req.ref}. Credits and access are updated when Stripe's notification arrives, usually within a minute.` };
    if (refund.status === 'failed' || refund.status === 'canceled')
      return { ok: false, message: `Stripe did not complete the refund (${refund.failure_reason ?? refund.status}). Nothing was refunded.` };
    return { ok: true, message: `Refund submitted. Stripe reports it as ${refund.status?.replace(/_/g, ' ')}; it will show as completed only when Stripe confirms it.` };
  } catch (err) {
    const message = stripeMessage(err);
    await failRefundRequest(db(), user.id, req.key, message).catch((e) => console.error('Recording failed refund', e));
    revalidatePath('/admin/revenue');
    return { ok: false, message: `Stripe refused the refund: ${message} Nothing was refunded.` };
  }
}

export async function creditAdjustmentAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'revenue_credit_adjustment');
  if (!(await isFreshSignIn())) return NOT_FRESH;
  try {
    const r = await adjustRevenueCredits(db(), user.id, {
      orgRef: String(form.get('org') ?? ''),
      kind: String(form.get('kind') ?? ''),
      quantity: Number(form.get('quantity')),
      reason: String(form.get('reason') ?? ''),
      key: String(form.get('key') ?? ''),
    });
    revalidatePath('/admin/revenue');
    if (r.repeat) return { ok: true, message: 'This adjustment was already recorded.' };
    return {
      ok: true,
      message: `${r.delta > 0 ? 'Added' : 'Removed'} ${Math.abs(r.delta)} credit${Math.abs(r.delta) === 1 ? '' : 's'} for ${r.ref}. New adjustable balance: ${r.balanceAfter}.`,
    };
  } catch (err) {
    return friendly(err, 'The adjustment could not be recorded. No credits changed.');
  }
}

export async function subscriptionAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'revenue_subscription_manage');
  if (!(await isFreshSignIn())) return NOT_FRESH;
  if (!stripeConfigured()) return { ok: false, message: 'Stripe is not configured here.' };
  let plan: Awaited<ReturnType<typeof planSubscriptionAction>>;
  try {
    plan = await planSubscriptionAction(db(), user.id, {
      sid: String(form.get('sid') ?? ''),
      action: String(form.get('action') ?? ''),
      planCode: String(form.get('planCode') ?? ''),
      reason: String(form.get('reason') ?? ''),
    });
  } catch (err) {
    return friendly(err, 'Nothing was changed.');
  }
  const key = String(form.get('key') ?? '');
  const idem = /^[0-9a-f-]{36}$/i.test(key) ? { idempotencyKey: `admin_sub:${plan.action}:${key}` } : undefined;
  const s = stripe();
  let message: string;
  try {
    switch (plan.action) {
      case 'change_plan':
        await updateSubscriptionPlan(
          { subscriptionId: plan.subscriptionId, upgrade: plan.plan!.upgrade, plan: plan.plan! },
          plan.workspaceId,
        );
        message = plan.plan!.upgrade
          ? `Moved to ${plan.plan!.name}. The prorated difference was invoiced and charged now.`
          : `Moves to ${plan.plan!.name} from the next billing date.`;
        break;
      case 'cancel_at_period_end':
        await s.subscriptions.update(plan.subscriptionId, { cancel_at_period_end: true }, idem);
        message = 'The subscription will end at the close of the current billing period. No refund is issued.';
        break;
      case 'restore':
        await s.subscriptions.update(plan.subscriptionId, { cancel_at_period_end: false }, idem);
        message = 'The scheduled cancellation was withdrawn; the subscription renews as normal.';
        break;
      case 'cancel_now':
        await s.subscriptions.cancel(plan.subscriptionId, {}, idem);
        message = 'The subscription was cancelled now. No refund is issued automatically; refund the last payment separately if needed.';
        break;
      case 'retry_payment': {
        const sub = await s.subscriptions.retrieve(plan.subscriptionId);
        const inv = typeof sub.latest_invoice === 'string' ? sub.latest_invoice : sub.latest_invoice?.id;
        if (!inv) throw new AppError('conflict', 'Stripe has no invoice to retry.');
        const paid = await s.invoices.pay(inv, {}, idem);
        message = paid.status === 'paid' ? 'The renewal invoice was paid.' : `Stripe reports the invoice as ${paid.status}.`;
        break;
      }
    }
  } catch (err) {
    const error = err instanceof AppError ? err.message : stripeMessage(err);
    await recordSubscriptionAction(db(), user.id, plan, { ok: false, error }).catch((e) => console.error(e));
    return { ok: false, message: `Stripe refused the change: ${error}` };
  }
  await recordSubscriptionAction(db(), user.id, plan, { ok: true });
  revalidatePath('/admin/revenue');
  return { ok: true, message: `${message} Our records update when Stripe's notification arrives.` };
}

export async function disputeAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'revenue_dispute');
  const assign = form.get('assign');
  const evidence = form.get('evidence');
  try {
    await updateDispute(db(), user.id, {
      disputeId: String(form.get('id') ?? ''),
      assign: assign === 'me' || assign === 'nobody' ? assign : undefined,
      evidenceSubmitted: evidence === 'yes' ? true : evidence === 'no' ? false : undefined,
      note: String(form.get('note') ?? ''),
    });
    revalidatePath('/admin/revenue');
    return { ok: true, message: 'Dispute updated.' };
  } catch (err) {
    return friendly(err, 'The dispute could not be updated.');
  }
}

export async function flagAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.view', 'revenue_flag');
  try {
    const r = await flagTransaction(db(), user.id, {
      saleId: String(form.get('saleId') ?? ''),
      reason: String(form.get('reason') ?? ''),
    });
    revalidatePath('/admin/revenue');
    return { ok: true, message: `${r.ref} is flagged for review. It shows under Alerts until someone resolves it.` };
  } catch (err) {
    return friendly(err, 'The flag could not be saved.');
  }
}

export async function alertAction(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.view', 'revenue_alerts');
  try {
    await updateRevenueAlert(db(), user.id, {
      id: String(form.get('id') ?? ''),
      op: String(form.get('op') ?? ''),
      note: String(form.get('note') ?? ''),
    });
    revalidatePath('/admin/revenue');
    return { ok: true, message: 'Alert updated.' };
  } catch (err) {
    return friendly(err, 'The alert could not be updated.');
  }
}

export async function reconcileAction(_prev: ActionResult): Promise<ActionResult> {
  const { user } = await requireAdmin('revenue.view', 'revenue_reconcile');
  try {
    const r = await reconcileRevenue(user.id);
    revalidatePath('/admin/revenue');
    return { ok: true, message: `Reconciliation finished: ${r.checked} records checked, ${r.exceptions} exception${r.exceptions === 1 ? '' : 's'} found (new ones appear below).` };
  } catch (err) {
    return friendly(err, 'Reconciliation could not run.');
  }
}
