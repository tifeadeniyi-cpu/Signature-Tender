'use server';
import { getVisitorCountry } from '@/lib/market';
import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import { AppError } from '@st/core';
import {
  STUDIO_EVENTS,
  abandonStudioCheckout,
  applyStudioComplimentary,
  attachStudioCheckout,
  beginStudioCheckout,
  deleteDesign,
  archiveDesign,
  duplicateDesign,
  getPurchasedDesign,
  generateStudioAssets,
  getStudioCheckoutStatus,
  hitRateLimit,
  isComplimentaryUser,
  recordStudioEvent,
  renameDesign,
  saveDraft,
  setDefaultDesign,
  storeUpload,
  type StudioEvent,
  type StudioFormat,
} from '@st/core/studio/server';
import { db } from '@/lib/db';
import { paymentsAvailable, returnUrl } from '@/lib/billing';
import { getSession } from '@/lib/session';
import { stripe, stripePublishableKey } from '@/lib/stripe';
import { storage } from '@/lib/storage';
import {
  JPEG_BACKGROUNDS,
  signDownloadLink,
  studioActor,
  studioDeps,
  studioSettings,
  type DownloadFormat,
  type JpegBackground,
} from '@/lib/studio';

export type StudioResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

const SLOW_DOWN = 'You are doing that a lot. Please wait a few minutes and try again.';

function fail(err: unknown): { ok: false; message: string } {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof ZodError)
    return { ok: false, message: err.issues[0]?.message ?? 'Check your design and try again.' };
  console.error('Signature Studio action failed', err);
  return {
    ok: false,
    message: 'Something went wrong. Your design is still here; please try again.',
  };
}

async function signedInUser() {
  const s = await getSession();
  return s?.user.emailVerified ? s.user : null;
}

/** Saves the design as a draft for this account or (before sign-in) this browser. */
export async function saveStudioDraftAction(input: {
  id?: string | null;
  design: unknown;
  name?: string;
}): Promise<StudioResult<{ id: string }>> {
  try {
    const settings = await studioSettings();
    const { actor, userId } = await studioActor(true);
    if (!settings.enabled || (!userId && !settings.freePreview))
      return { ok: false, message: 'Sign in to save your design.' };
    const key = `draft:${userId ?? actor.guestHash}`;
    if (!(await hitRateLimit(db(), key, settings.limits.draftSavesPerHour)))
      return { ok: false, message: SLOW_DOWN };
    const r = await saveDraft(
      db(),
      actor,
      { id: input.id, design: input.design, displayName: input.name },
      settings,
    );
    if (r.created)
      await recordStudioEvent(db(), 'design_started', {
        userId,
        guestHash: actor.guestHash,
        designId: r.id,
      });
    return { ok: true, id: r.id };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Stores an uploaded signature. The browser has already cropped it, removed the background and
 * converted it to PNG; the server checks and rebuilds the PNG and keeps it private.
 */
export async function uploadStudioImageAction(
  form: FormData,
): Promise<StudioResult<{ ref: string; w: number; h: number }>> {
  try {
    const settings = await studioSettings();
    const { actor, userId } = await studioActor(true);
    if (!settings.enabled)
      return { ok: false, message: 'Signature Studio is not available right now.' };
    const file = form.get('file');
    if (!(file instanceof File)) return { ok: false, message: 'Choose an image to upload.' };
    if (file.size > 3_000_000)
      return { ok: false, message: 'That image is too large. Use one under 3 MB.' };
    if (
      !(await hitRateLimit(
        db(),
        `upload:${userId ?? actor.guestHash}`,
        settings.limits.uploadsPerHour,
      ))
    )
      return { ok: false, message: SLOW_DOWN };
    const r = await storeUpload(db(), storage(), actor, new Uint8Array(await file.arrayBuffer()));
    return { ok: true, ...r };
  } catch (err) {
    return fail(err);
  }
}

/** First-party funnel event. Only ids and short labels; never names or artwork. */
export async function studioEventAction(
  event: string,
  props: Record<string, string | number | boolean> = {},
) {
  if (!(STUDIO_EVENTS as readonly string[]).includes(event)) return;
  try {
    const { actor, userId } = await studioActor(false);
    if (!(await hitRateLimit(db(), `event:${userId ?? actor.guestHash ?? 'anon'}`, 600))) return;
    await recordStudioEvent(db(), event as StudioEvent, {
      userId,
      guestHash: actor.guestHash,
      designId: typeof props.design === 'string' ? props.design : null,
      props: Object.fromEntries(Object.entries(props).filter(([k]) => k !== 'design')),
    });
  } catch (err) {
    console.warn('Studio event not recorded', err);
  }
}

/**
 * "Download" in the editor: saves the latest version and says where to go next. Guests are asked
 * to sign in first (their draft is kept and moves to the account after sign-in).
 */
export async function continueToCheckoutAction(input: {
  id?: string | null;
  design: unknown;
}): Promise<StudioResult<{ id: string; next: string; needsAuth: boolean }>> {
  const saved = await saveStudioDraftAction(input);
  if (!saved.ok) return saved;
  const user = await signedInUser();
  const { actor } = await studioActor(false);
  await recordStudioEvent(db(), user ? 'checkout_started' : 'auth_started', {
    userId: user?.id ?? null,
    guestHash: actor.guestHash,
    designId: saved.id,
  }).catch(() => undefined);
  return {
    ok: true,
    id: saved.id,
    needsAuth: !user,
    next: user ? `/signature-studio/checkout/${saved.id}` : '/signature-studio/continue',
  };
}

const STRIPE_DOWN =
  'We could not reach our payment provider. You have not been charged. Please try again.';

export type StudioPayment =
  | { mode: 'popup'; purchaseId: string; clientSecret: string; publishableKey: string }
  | { mode: 'redirect'; url: string }
  /** A complimentary account: the design is already unlocked, no payment was taken. */
  | { mode: 'free'; designId: string; formats: StudioFormat[] };

/**
 * "Pay $0.99 & Unlock". The amount comes from settings, and payment is confirmed only by the
 * webhook. With a publishable key configured, Stripe's payment form opens in a pop-up on the
 * page (embedded Checkout); without one, the buyer goes to Stripe's hosted page and comes back.
 */
export async function startStudioPaymentAction(
  designId: string,
): Promise<StudioResult<{ payment: StudioPayment }>> {
  const user = await signedInUser();
  if (!user)
    return {
      ok: false,
      message: 'Your session has ended. Sign in again to pay; your design is saved.',
    };
  const settings = await studioSettings();
  const free = await isComplimentaryUser(db(), user.id);
  if (!free && !(await paymentsAvailable()))
    return { ok: false, message: 'Payments are not switched on yet. Your design is saved in your library.' };
  if (!(await hitRateLimit(db(), `checkout:${user.id}`, settings.limits.checkoutsPerHour)))
    return { ok: false, message: SLOW_DOWN };
  const publishableKey = stripePublishableKey();
  try {
    const { country } = await getVisitorCountry();
    const plan = await beginStudioCheckout(db(), user.id, designId, settings, {
      countryCode: country,
    });
    if (plan.complimentary) return { ok: true, payment: await unlockFree(user.id, plan.purchaseId, settings) };
    try {
      const meta = { st_kind: 'signature_studio', st_purchase_id: plan.purchaseId };
      // Back to the return page on the site the buyer is using, so they stay signed in.
      const back = await returnUrl(`/signature-studio/return?p=${plan.purchaseId}`);
      const session = await stripe().checkout.sessions.create(
        {
          mode: 'payment',
          customer_email: plan.customerEmail || undefined,
          client_reference_id: plan.purchaseId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: plan.currency.toLowerCase(),
                unit_amount: plan.amountCents,
                product_data: { name: plan.productName, description: plan.description },
              },
            },
          ],
          metadata: meta,
          payment_intent_data: { metadata: meta },
          ...(publishableKey
            ? {
                ui_mode: 'embedded_page' as const,
                // Cards finish inside the pop-up. Payment methods that must visit their bank
                // come back to the return page, which waits for the webhook as before.
                redirect_on_completion: 'if_required' as const,
                return_url: back,
              }
            : {
                success_url: back,
                cancel_url: await returnUrl(
                  `/signature-studio/checkout/${plan.designId}?checkout=cancelled`,
                ),
              }),
        },
        { idempotencyKey: `studio-checkout:${plan.purchaseId}` },
      );
      await attachStudioCheckout(db(), user.id, plan.purchaseId, session.id);
      if (publishableKey) {
        if (!session.client_secret) throw new Error('Stripe returned no client secret');
        return {
          ok: true,
          payment: {
            mode: 'popup',
            purchaseId: plan.purchaseId,
            clientSecret: session.client_secret,
            publishableKey,
          },
        };
      }
      if (!session.url) throw new Error('Stripe returned no checkout URL');
      return { ok: true, payment: { mode: 'redirect', url: session.url } };
    } catch (err) {
      console.error('Studio checkout failed', err);
      await abandonStudioCheckout(
        db(),
        user.id,
        plan.purchaseId,
        err instanceof Error ? err.message : 'error',
      );
      return { ok: false, message: STRIPE_DOWN };
    }
  } catch (err) {
    return fail(err);
  }
}

/** Unlocks a complimentary account's design straight away and makes its files. Never charges. */
async function unlockFree(
  userId: string,
  purchaseId: string,
  settings: Awaited<ReturnType<typeof studioSettings>>,
): Promise<StudioPayment> {
  const done = await applyStudioComplimentary(db(), userId, purchaseId);
  await recordStudioEvent(db(), 'purchase_completed', { userId, designId: done.designId }).catch(() => undefined);
  try {
    await generateStudioAssets(db(), studioDeps(), done.purchaseId, settings);
  } catch (err) {
    console.error(`Studio files for ${done.purchaseId} will be generated on download`, err);
  }
  const info = await getPurchasedDesign(db(), userId, done.designId, settings);
  return { mode: 'free', designId: done.designId, formats: info?.formats ?? [] };
}

export type StudioPaymentStatus =
  | { state: 'pending' }
  | { state: 'paid'; designId: string; formats: StudioFormat[] }
  | { state: 'failed'; message: string };

/**
 * Polled by the payment pop-up after Stripe says the form is done. Only our own records count,
 * and only the signed webhook marks a purchase paid.
 */
export async function studioPaymentStatusAction(
  purchaseId: string,
): Promise<StudioResult<{ status: StudioPaymentStatus }>> {
  try {
    const user = await signedInUser();
    if (!user)
      return { ok: false, message: 'Your session has ended. Sign in again to see your signature.' };
    const status = await getStudioCheckoutStatus(db(), user.id, purchaseId);
    if (!status) return { ok: false, message: 'Purchase not found.' };
    if (status.status === 'paid') {
      const info = await getPurchasedDesign(db(), user.id, status.designId, await studioSettings());
      return {
        ok: true,
        status: { state: 'paid', designId: status.designId, formats: info?.formats ?? [] },
      };
    }
    if (['failed', 'expired', 'refunded', 'disputed', 'duplicate'].includes(status.status))
      return {
        ok: true,
        status: {
          state: 'failed',
          message:
            status.status === 'duplicate'
              ? 'You already own this design, so this payment is being refunded.'
              : 'Your payment did not go through and you have not been charged.',
        },
      };
    return { ok: true, status: { state: 'pending' } };
  } catch (err) {
    return fail(err);
  }
}

/** A short-lived link to one purchased file. It only works for the signed-in owner. */
export async function studioDownloadLinkAction(
  designId: string,
  format: DownloadFormat,
  bg: JpegBackground = 'white',
): Promise<StudioResult<{ url: string }>> {
  try {
    const user = await signedInUser();
    if (!user) return { ok: false, message: 'Sign in to download your signature.' };
    if (!(bg in JPEG_BACKGROUNDS)) return { ok: false, message: 'Choose a background.' };
    const settings = await studioSettings();
    const info = await getPurchasedDesign(db(), user.id, designId, settings);
    if (!info?.entitlement) return { ok: false, message: 'Buy this design to download it.' };
    if (format !== 'zip' && !info.formats.includes(format))
      return { ok: false, message: 'That format is not available for this design.' };
    await recordStudioEvent(db(), 'download_clicked', {
      userId: user.id,
      designId,
      props: { format },
    }).catch(() => undefined);
    return {
      ok: true,
      url: signDownloadLink(user.id, designId, format, bg, settings.downloadLinkSeconds),
    };
  } catch (err) {
    return fail(err);
  }
}

async function libraryAction(fn: (userId: string) => Promise<unknown>): Promise<StudioResult> {
  try {
    const user = await signedInUser();
    if (!user) return { ok: false, message: 'Sign in to manage your signatures.' };
    await fn(user.id);
    revalidatePath('/signature-studio/library');
    revalidatePath('/app/signature-studio/library');
    revalidatePath('/app/signature-studio');
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function renameDesignAction(id: string, name: string) {
  return libraryAction((u) => renameDesign(db(), u, id, name));
}
export async function setDefaultDesignAction(id: string) {
  return libraryAction((u) => setDefaultDesign(db(), u, id));
}
export async function duplicateDesignAction(id: string) {
  return libraryAction(async (u) => duplicateDesign(db(), u, id, await studioSettings()));
}
export async function deleteDesignAction(id: string) {
  return libraryAction((u) => deleteDesign(db(), u, id));
}
export async function archiveDesignAction(id: string, archived: boolean) {
  return libraryAction((u) => archiveDesign(db(), u, id, archived));
}
