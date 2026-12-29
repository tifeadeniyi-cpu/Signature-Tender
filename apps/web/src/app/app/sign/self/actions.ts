'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import {
  AppError,
  commitSelfSignFields,
  createDraftFromBytes,
  ensureSelfSignSession,
  isFeatureEnabled,
  libraryPdf,
  LIBRARY_BY_SLUG,
  saveSelfSignDraft,
  signSelfDocument,
  type SelfSignSaveInput,
  type SignSelfInput,
} from '@st/core';
import { purchasedDesignPng } from '@st/core/studio/server';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { storage } from '@/lib/storage';
import { liveSendingEnabled } from '@/lib/billing';
import { dispatchAfterResponse } from '@/lib/notifications';
import { kickWebhooks } from '@/lib/webhooks';
import { requireWorkspace, requestMeta } from '@/lib/session';
import { studioDeps, studioSettings } from '@/lib/studio';
import { startRequestCheckout } from '@/app/app/billing/actions';

type Result = { ok: true } | { ok: false; message: string; conflict?: boolean };

function fail(err: unknown): { ok: false; message: string; conflict?: boolean } {
  if (err instanceof AppError)
    return { ok: false, message: err.message, conflict: err.code === 'conflict' };
  if (err instanceof ZodError)
    return { ok: false, message: err.issues[0]?.message ?? 'Please check your entries.' };
  console.error('[self-sign]', err);
  return { ok: false, message: 'Something went wrong. Please try again.' };
}

/** Starts the wizard from an uploaded or existing draft document. */
export async function startSelfSignAction(documentId: string): Promise<Result> {
  const { user } = await requireWorkspace();
  try {
    await ensureSelfSignSession(db(), { userId: user.id }, documentId, await requestMeta());
  } catch (err) {
    return fail(err);
  }
  redirect(`/app/sign/self/${documentId}/upload`);
}

/** Starts from a Signature Tender Library template: a new draft copy; the template is untouched. */
export async function startFromTemplateAction(slug: string): Promise<Result> {
  const { user, membership } = await requireWorkspace();
  const entry = LIBRARY_BY_SLUG[slug];
  if (!entry) return { ok: false, message: 'Template not found.' };
  let documentId: string;
  try {
    const g = await libraryPdf(slug);
    const r = await createDraftFromBytes(
      db(),
      storage(),
      { userId: user.id },
      membership.workspace.id,
      {
        title: entry.title,
        documentType: entry.documentType,
        bytes: g.bytes,
        filename: `${slug}.pdf`,
        signingOrder: false,
        people: [
          {
            key: 'me',
            name: user.name || user.email,
            email: user.email,
            role: 'signer',
            order: 1,
            colorIndex: 0,
          },
        ],
        fields: [],
        usage: { librarySlug: slug },
        audit: { source: 'self_sign_wizard', librarySlug: slug },
        meta: await requestMeta(),
      },
    );
    documentId = r.documentId;
    await ensureSelfSignSession(db(), { userId: user.id }, documentId, await requestMeta());
  } catch (err) {
    return fail(err);
  }
  redirect(`/app/sign/self/${documentId}/upload`);
}

export async function saveSelfSignDraftAction(
  documentId: string,
  input: SelfSignSaveInput,
): Promise<
  | { ok: true; revision: number; savedAt: string }
  | { ok: false; message: string; conflict?: boolean }
> {
  const { user } = await requireWorkspace();
  try {
    const r = await saveSelfSignDraft(db(), { userId: user.id }, documentId, input);
    return { ok: true, revision: r.revision, savedAt: r.savedAt.toISOString() };
  } catch (err) {
    return fail(err);
  }
}

/** A saved Signature Studio design the signer owns, as PNG (rendered on the server). */
export async function savedDesignPngAction(
  designId: string,
  kind: 'signature' | 'initials',
): Promise<{ ok: true; pngBase64: string } | { ok: false; message: string }> {
  const { user } = await requireWorkspace();
  try {
    const png = await purchasedDesignPng(
      db(),
      studioDeps(),
      user.id,
      designId,
      kind,
      await studioSettings(),
    );
    return { ok: true, pngBase64: png.toString('base64') };
  } catch (err) {
    return fail(err);
  }
}

export async function continueToReviewAction(
  documentId: string,
  revision: number,
): Promise<Result> {
  const { user } = await requireWorkspace();
  try {
    await commitSelfSignFields(
      db(),
      { userId: user.id },
      documentId,
      revision,
      await requestMeta(),
    );
  } catch (err) {
    return fail(err);
  }
  revalidatePath(`/app/sign/self/${documentId}`, 'layout');
  redirect(`/app/sign/self/${documentId}/review`);
}

/** Sign Document: the formal signing action (or the $0.99 checkout first, when that is chosen). */
export async function signDocumentAction(
  documentId: string,
  input: SignSelfInput,
): Promise<Result> {
  kickWebhooks();
  const { user } = await requireWorkspace();
  let next: string;
  let checkoutFor: string | null = null;
  try {
    const [live, test, credits] = await Promise.all([
      liveSendingEnabled(),
      isFeatureEnabled(db(), 'test_signing', env().APP_ENV),
      isFeatureEnabled(db(), 'universal_document_credits_enabled', env().APP_ENV),
    ]);
    const r = await signSelfDocument(
      db(),
      storage(),
      { userId: user.id },
      documentId,
      input,
      {
        liveSendingEnabled: live,
        testSigningEnabled: test,
        creditsEnabled: credits,
        appUrl: env().BETTER_AUTH_URL,
      },
      await requestMeta(),
    );
    if (r.status === 'in_progress')
      return {
        ok: false,
        message: 'Your document is already being signed. One moment…',
        conflict: true,
      };
    if (r.status === 'needs_payment') checkoutFor = r.requestId;
    else dispatchAfterResponse(r.requestId);
    next = `/app/sign/self/${documentId}/complete`;
  } catch (err) {
    return fail(err);
  }
  // Outside the try: opening checkout ends in a redirect to Stripe.
  if (checkoutFor) {
    const c = await startRequestCheckout(checkoutFor, `/app/sign/self/${documentId}/review?paid=1`);
    return { ok: false, message: c?.message ?? 'We could not open checkout.' };
  }
  revalidatePath('/app/documents');
  redirect(next);
}
