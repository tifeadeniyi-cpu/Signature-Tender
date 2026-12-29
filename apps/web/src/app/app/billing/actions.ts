'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  abandonCheckout,
  attachCheckoutSession,
  beginCheckout,
  beginCreditRefund,
  checkoutTaxParams,
  getTaxSettings,
  cancelCreditRefund,
  getStripeLinks,
  linkStripeCustomer,
  beginCardSetup,
  planChange,
  removeCreditAllocation,
  saveBillingCountry,
  saveBillingProfile,
  setCreditAllocation,
  type CheckoutInput,
} from '@st/core';
import { db } from '@/lib/db';
import { getVisitorCountry } from '@/lib/market';
import { updateSubscriptionPlan } from '@/lib/plan-change';
import { stripe } from '@/lib/stripe';
import { paymentsAvailable, returnUrl } from '@/lib/billing';
import { requireWorkspace, requestMeta } from '@/lib/session';

export type BillingActionState = { ok: boolean; message?: string } | null;

const UNAVAILABLE = 'Payments are not switched on yet. No charge was made.';
const STRIPE_DOWN = 'Stripe could not be reached. No charge was made. Please try again.';

/**
 * Starts Stripe Checkout for credits, one request or a plan. The amount comes from our database;
 * the browser only says which product. Payment is confirmed later by the webhook, never by the
 * redirect back.
 */
async function checkout(input: CheckoutInput, returnPath: string): Promise<BillingActionState> {
  if (!(await paymentsAvailable())) return { ok: false, message: UNAVAILABLE };
  const { user, membership } = await requireWorkspace();
  const actor = { userId: user.id };
  const workspaceId = membership.workspace.id;
  let url: string;
  try {
    const { country } = await getVisitorCountry();
    const plan = await beginCheckout(db(), actor, workspaceId, { ...input, countryCode: country });
    try {
      let customer = plan.customerId;
      // Someone paying for their own self-signing without billing access: no workspace customer
      // is created for them; Stripe takes their email for the receipt.
      if (!customer && plan.canLinkCustomer) {
        const c = await stripe().customers.create(
          {
            name: plan.workspaceName,
            email: plan.customerEmail || undefined,
            metadata: { st_workspace_id: workspaceId },
          },
          { idempotencyKey: `customer:${workspaceId}` },
        );
        customer = c.id;
        await linkStripeCustomer(db(), actor, workspaceId, customer);
      }
      // Codes only: no document title, signer or content ever goes to Stripe.
      const meta: Record<string, string> = {
        st_payment_id: plan.paymentId,
        st_workspace_id: workspaceId,
        ...(plan.option ? { st_option: plan.option } : {}),
        ...(plan.packCode ? { st_pack: plan.packCode } : {}),
      };
      // The Sign for Yourself wizard returns to its own Review & Sign page.
      const back =
        plan.documentId && !returnPath.startsWith('/app/sign/')
          ? `/app/documents/${plan.documentId}`
          : returnPath;
      const tax = checkoutTaxParams(await getTaxSettings(db()), {
        currency: plan.lineItem.currency,
        hasCustomer: Boolean(customer),
      });
      const session = await stripe().checkout.sessions.create(
        {
          ...tax.session,
          mode: plan.mode,
          ...(customer ? { customer } : { customer_email: plan.customerEmail || undefined }),
          client_reference_id: plan.paymentId,
          // One checkout, one line per item (a request and an added pack both show on the receipt).
          line_items: plan.lineItems.map((item) => ({
            quantity: 1,
            price_data: {
              currency: item.currency.toLowerCase(),
              unit_amount: item.amountCents,
              ...tax.price,
              product_data: { name: item.name, description: item.description, ...tax.product },
              ...(plan.mode === 'subscription'
                ? { recurring: { interval: 'month' as const } }
                : {}),
            },
          })),
          metadata: meta,
          ...(plan.mode === 'payment'
            ? {
                payment_intent_data: { metadata: meta },
                invoice_creation: {
                  enabled: true,
                  invoice_data: { description: plan.lineItem.name, metadata: meta },
                },
              }
            : {
                subscription_data: {
                  metadata: { st_workspace_id: workspaceId, st_plan_code: plan.planCode ?? '' },
                },
              }),
          success_url: await returnUrl(
            `/app/billing/return?session_id={CHECKOUT_SESSION_ID}&back=${encodeURIComponent(back)}`,
          ),
          cancel_url: await returnUrl(`${back}${back.includes('?') ? '&' : '?'}checkout=cancelled`),
        },
        { idempotencyKey: `checkout:${plan.paymentId}` },
      );
      if (!session.url) throw new Error('Stripe returned no checkout URL');
      await attachCheckoutSession(db(), actor, plan.paymentId, session.id, await requestMeta());
      url = session.url;
    } catch (err) {
      console.error('Stripe checkout failed', err);
      await abandonCheckout(
        db(),
        actor,
        plan.paymentId,
        err instanceof Error ? err.message : 'error',
      );
      return { ok: false, message: STRIPE_DOWN };
    }
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
  redirect(url);
}

/** Only our own in-app pages can be a return address. */
function safeBack(path: string | undefined, fallback: string) {
  return path && path.startsWith('/app/') && !path.startsWith('//') && !path.includes('\\')
    ? path.slice(0, 300)
    : fallback;
}

export async function buyCreditsAction(
  priceCode: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  return checkout({ kind: 'credits', priceCode }, '/app/billing?tab=credits');
}

/**
 * The Buy Signing Credits modal. Returns to the page it was opened from, so nothing on that page
 * is lost; only the pack code comes from the browser, never a price or a credit count.
 */
export async function buyCreditsFromAction(
  priceCode: string,
  returnPath: string,
): Promise<BillingActionState> {
  return checkout({ kind: 'credits', priceCode }, safeBack(returnPath, '/app/billing?tab=credits'));
}

/**
 * "Ready to send your document?": pay for this request, buy a pack that also pays for it, or pay
 * for it and add a pack, all in one checkout. The server prices every option.
 */
export async function payForRequestWithAction(
  requestId: string,
  option: 'single' | 'pack' | 'single_plus_pack',
  packCode: string | null,
): Promise<BillingActionState> {
  return checkout(
    { kind: 'request', requestId, option, packCode: packCode ?? undefined },
    '/app/documents',
  );
}

export async function subscribeAction(
  planCode: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  return checkout({ kind: 'subscription', planCode }, '/app/billing?tab=plans');
}

/**
 * Saves a card on file for the company (Stripe Checkout in setup mode, nothing is charged).
 * Required to add team members. The webhook records it once Stripe confirms.
 */
export async function saveCardAction(
  returnPath: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  if (!(await paymentsAvailable())) return { ok: false, message: UNAVAILABLE };
  const { user, membership } = await requireWorkspace();
  const actor = { userId: user.id };
  const workspaceId = membership.workspace.id;
  const back = returnPath.startsWith('/app/') ? returnPath : '/app/billing';
  let url: string;
  try {
    const setup = await beginCardSetup(db(), actor, workspaceId);
    let customer = setup.customerId;
    if (!customer) {
      const c = await stripe().customers.create(
        {
          name: setup.workspaceName,
          email: setup.customerEmail || undefined,
          metadata: { st_workspace_id: workspaceId },
        },
        { idempotencyKey: `customer:${workspaceId}` },
      );
      customer = c.id;
      await linkStripeCustomer(db(), actor, workspaceId, customer);
    }
    const sep = back.includes('?') ? '&' : '?';
    const session = await stripe().checkout.sessions.create({
      mode: 'setup',
      currency: 'usd',
      customer,
      metadata: { st_purpose: 'card_on_file', st_workspace_id: workspaceId },
      setup_intent_data: { metadata: { st_purpose: 'card_on_file', st_workspace_id: workspaceId } },
      success_url: await returnUrl(`${back}${sep}card=saved`),
      cancel_url: await returnUrl(`${back}${sep}card=cancelled`),
    });
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    url = session.url;
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    console.error('Card setup failed', err);
    return { ok: false, message: 'We could not open Stripe. Please try again.' };
  }
  redirect(url);
}

/** Opens Stripe Checkout for one request straight away (used right after "Sign it yourself"). */
export async function startRequestCheckout(
  requestId: string,
  returnPath = '/app/documents',
): Promise<BillingActionState> {
  return checkout({ kind: 'request', requestId }, returnPath);
}

export async function payForRequestAction(
  requestId: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  return checkout({ kind: 'request', requestId }, '/app/documents');
}

/** Upgrades take effect and are invoiced now (prorated); downgrades apply from the next bill. */
export async function changePlanAction(
  planCode: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  if (!(await paymentsAvailable())) return { ok: false, message: UNAVAILABLE };
  const { user, membership } = await requireWorkspace();
  const workspaceId = membership.workspace.id;
  let change: Awaited<ReturnType<typeof planChange>>;
  try {
    change = await planChange(db(), { userId: user.id }, workspaceId, planCode);
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
  try {
    await updateSubscriptionPlan(change, workspaceId);
  } catch (err) {
    console.error('Plan change failed', err);
    return {
      ok: false,
      message: 'Your plan could not be changed. No change was made. Please try again.',
    };
  }
  revalidatePath('/app/billing');
  return {
    ok: true,
    message: change.upgrade
      ? `Upgraded to ${change.plan.name}. The extra requests are added as soon as Stripe confirms the prorated charge.`
      : `Your plan changes to ${change.plan.name} from your next billing date. This month's requests stay available.`,
  };
}

/** Stripe's hosted portal: payment methods, cancel or reactivate renewal, invoices. */
export async function openPortalAction(_prev: BillingActionState): Promise<BillingActionState> {
  if (!(await paymentsAvailable())) return { ok: false, message: UNAVAILABLE };
  const { user, membership } = await requireWorkspace();
  let url: string;
  try {
    const links = await getStripeLinks(db(), { userId: user.id }, membership.workspace.id);
    if (!links.customerId)
      return { ok: false, message: 'There is nothing to manage yet. Make a purchase first.' };
    const portal = await stripe().billingPortal.sessions.create({
      customer: links.customerId,
      return_url: await returnUrl('/app/billing'),
    });
    url = portal.url;
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    console.error('Billing portal failed', err);
    return { ok: false, message: 'Stripe could not be reached. Please try again.' };
  }
  redirect(url);
}

/**
 * Buys Document Credits for the active billing account. The browser sends only a quantity; the
 * amount is computed on the server from the published rate. `returnPath` brings the buyer back to
 * the document or tool they were working on once Stripe confirms.
 */
export async function buyDocumentCreditsAction(
  _prev: BillingActionState,
  form: FormData,
): Promise<BillingActionState> {
  // A preset sends a number of credits; Custom Amount sends money (minor units). The server
  // turns either into whole credits and the price, from the published rate.
  const credits = Number(form.get('credits') || NaN);
  const amountMinor = Number(form.get('amountMinor') || NaN);
  const raw = String(form.get('returnPath') ?? '');
  const returnPath = raw.startsWith('/app/') && !raw.startsWith('//') ? raw : null;
  if (Number.isInteger(credits) && credits > 0)
    return checkout(
      { kind: 'document_credits', credits, returnPath },
      returnPath ?? '/app/billing',
    );
  if (Number.isInteger(amountMinor) && amountMinor > 0)
    return checkout(
      { kind: 'document_credits', amountMinor, returnPath },
      returnPath ?? '/app/billing',
    );
  return { ok: false, message: 'Choose an amount.' };
}

function fail(err: unknown): BillingActionState {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof Error && err.name === 'ZodError')
    return { ok: false, message: 'Please check the values you entered.' };
  throw err;
}

export async function setAllocationAction(
  _prev: BillingActionState,
  form: FormData,
): Promise<BillingActionState> {
  const { user, membership } = await requireWorkspace();
  const type = String(form.get('type')) as 'fixed' | 'monthly' | 'shared' | 'none';
  const limitRaw = String(form.get('limit') ?? '')
    .replace(/,/g, '')
    .trim();
  try {
    const r = await setCreditAllocation(db(), { userId: user.id }, membership.workspace.id, {
      userId: String(form.get('userId')),
      type,
      limit: limitRaw === '' ? null : Number(limitRaw),
      reset: form.get('reset') === 'on',
    });
    revalidatePath('/app/billing');
    return {
      ok: true,
      message:
        r.limit === null
          ? 'Allocation saved.'
          : `Allocation saved: ${r.limit.toLocaleString('en-US')} credits (${r.used.toLocaleString('en-US')} used).`,
    };
  } catch (err) {
    return fail(err);
  }
}

export async function removeAllocationAction(
  userId: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  const { user, membership } = await requireWorkspace();
  try {
    await removeCreditAllocation(db(), { userId: user.id }, membership.workspace.id, userId);
    revalidatePath('/app/billing');
    return { ok: true, message: 'Allocation removed. Their past usage stays in the history.' };
  } catch (err) {
    return fail(err);
  }
}

export async function saveBillingSettingsAction(
  _prev: BillingActionState,
  form: FormData,
): Promise<BillingActionState> {
  const { user, membership } = await requireWorkspace();
  const ws = membership.workspace.id;
  const str = (k: string) => (form.has(k) ? String(form.get(k) ?? '') : undefined);
  const recipients = str('receiptRecipients');
  try {
    await saveBillingProfile(db(), { userId: user.id }, ws, {
      billingName: str('billingName'),
      billingEmail: str('billingEmail'),
      addressLine1: str('addressLine1'),
      addressLine2: str('addressLine2'),
      city: str('city'),
      region: str('region'),
      postalCode: str('postalCode'),
      taxId: str('taxId'),
      receiptRecipients:
        recipients === undefined
          ? undefined
          : recipients
              .split(/[,\s]+/)
              .map((e) => e.trim())
              .filter(Boolean),
      notifySubscription: form.has('notifySubscriptionSet')
        ? form.get('notifySubscription') === 'on'
        : undefined,
      notifyReceipts: form.has('notifyReceiptsSet')
        ? form.get('notifyReceipts') === 'on'
        : undefined,
      allocationMode: (str('allocationMode') as 'caps' | 'reserved' | undefined) || undefined,
      memberDefault: (str('memberDefault') as 'shared' | 'none' | undefined) || undefined,
      accountType: (str('accountType') as 'individual' | 'organization' | undefined) || undefined,
    });
    const country = str('country');
    if (country !== undefined)
      await saveBillingCountry(db(), { userId: user.id }, ws, country ? country : null);
    revalidatePath('/app/billing');
    return { ok: true, message: 'Billing settings saved.' };
  } catch (err) {
    return fail(err);
  }
}

/** Pay Once for one Document Tools run (amount set in Founder Admin). Returns to the tool. */
export async function payOnceToolAction(
  _prev: BillingActionState,
  form: FormData,
): Promise<BillingActionState> {
  const toolSessionId = String(form.get('toolSessionId') ?? '');
  const raw = String(form.get('returnPath') ?? '');
  const returnPath = raw.startsWith('/app/tools/') && !raw.startsWith('//') ? raw : '/app/tools';
  return checkout({ kind: 'tool_operation', toolSessionId, returnPath }, returnPath);
}

/**
 * Refunds a recent credit purchase's unused credits. The credits leave the balance first; Stripe
 * then refunds exactly their price. If Stripe refuses, the credits come back.
 */
export async function requestCreditRefundAction(
  paymentId: string,
  _prev: BillingActionState,
): Promise<BillingActionState> {
  if (!(await paymentsAvailable())) return { ok: false, message: UNAVAILABLE };
  const { user, membership } = await requireWorkspace();
  const workspaceId = membership.workspace.id;
  let r;
  try {
    r = await beginCreditRefund(db(), { userId: user.id }, workspaceId, paymentId);
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
  try {
    await stripe().refunds.create(
      {
        payment_intent: r.paymentIntentId,
        amount: r.amountMinor,
        reason: 'requested_by_customer',
        metadata: { st_payment_id: r.paymentId, st_workspace_id: workspaceId },
      },
      { idempotencyKey: `credit-refund:${r.key}` },
    );
  } catch (err) {
    console.error('Stripe refund failed', err);
    await cancelCreditRefund(db(), { ...r, workspaceId });
    return {
      ok: false,
      message: 'Stripe could not process the refund. Your credits were not changed.',
    };
  }
  revalidatePath('/app/billing');
  return {
    ok: true,
    message: `Refund of ${r.credits.toLocaleString('en-US')} credits requested. The money usually reaches your card in 5 to 10 business days.`,
  };
}
