import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, withBillingSystem, type ActorContext, type Database } from '@st/db';
import type { SelfSignField, SelfSignMark } from '@st/db/schema';
import { AppError } from '../errors';
import { getConfigValue } from '../config';
import { getBalances, selfSignPrice } from '../billing';
import {
  docBalances,
  getCreditSettings,
  redeemDocumentCredits,
  reserveDocumentCredits,
  quoteServiceCredits,
} from '../credits/service';
import { formatCreditMoney } from '../credits/rates';
import type { ObjectStorage } from '../storage';
import {
  adoptSignature,
  completeSigning,
  finalizeRequest,
  getSigningWorkspace,
  giveConsent,
  openSelfSigning,
  sendForSignature,
  sendPaidRequest,
  startSigning,
} from '../signing';
import { saveFields } from '../documents';

/**
 * Sign for Yourself: a four-step wizard over the normal signing pipeline.
 *
 * The draft (placements, values, chosen appearance) lives in self_sign_sessions so nothing is lost
 * between steps or after a refresh. Signing itself creates a one-person signing request and goes
 * through the same consent, signature, completion, finalization and certificate as any request,
 * so the signed PDF, audit trail and certificate are the platform's own and immutable.
 */

export const SELF_SIGN_SERVICE = 'self-sign';
type Meta = { ipAddress?: string | null; userAgent?: string | null; ipTimeZone?: string | null };
const uuid = z.string().uuid();
const STEPS = ['upload', 'signature', 'review', 'complete'] as const;
export type SelfSignStep = (typeof STEPS)[number];

type SessionRow = typeof schema.selfSignSessions.$inferSelect;

async function loadOwnDocument(db: Database, actor: ActorContext, documentId: string) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  return withActor(db, actor, async (tx) => {
    const [doc] = await tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.id, documentId), sql`${schema.documents.deletedAt} is null`));
    if (!doc) throw new AppError('not_found', 'Document not found');
    const [me] = await tx
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
        verified: schema.user.emailVerified,
      })
      .from(schema.user)
      .where(eq(schema.user.id, actor.userId));
    const recips = await tx
      .select()
      .from(schema.documentRecipients)
      .where(eq(schema.documentRecipients.documentId, documentId));
    const [file] = await tx
      .select()
      .from(schema.documentFiles)
      .where(
        and(
          eq(schema.documentFiles.documentId, documentId),
          eq(schema.documentFiles.kind, 'original'),
        ),
      )
      .orderBy(desc(schema.documentFiles.version))
      .limit(1);
    return { doc, me: me!, recips, file: file ?? null };
  });
}

/**
 * Opens (or creates) the wizard draft for a document the signed-in person uploaded to sign
 * themselves. Makes them the only signer if the document has nobody yet. Never touches a document
 * that is already sent to other people.
 */
export async function ensureSelfSignSession(
  db: Database,
  actor: ActorContext,
  documentId: string,
  meta: Meta = {},
): Promise<SessionRow> {
  const { doc, me, recips, file } = await loadOwnDocument(db, actor, documentId);
  const existing = await withActor(db, actor, async (tx) => {
    const [s] = await tx
      .select()
      .from(schema.selfSignSessions)
      .where(eq(schema.selfSignSessions.documentId, documentId));
    return s ?? null;
  });
  if (existing) return existing;
  const self =
    recips.length === 1 &&
    recips[0]!.role === 'signer' &&
    recips[0]!.email.toLowerCase() === me.email.toLowerCase();
  if (!self) {
    if (recips.length)
      throw new AppError(
        'conflict',
        'This document has other people on it. Use Request Signatures to send it to them.',
      );
    if (!['draft', 'ready_for_preparation', 'preparing', 'ready_to_send'].includes(doc.status))
      throw new AppError('conflict', 'This document can no longer be prepared for signing.');
    const { saveRecipients } = await import('../documents');
    await saveRecipients(
      db,
      actor,
      documentId,
      {
        signingOrderEnabled: false,
        recipients: [
          {
            name: me.name || me.email,
            email: me.email,
            role: 'signer',
            signingOrder: 1,
            authMethod: 'email_link',
          },
        ],
      },
      { maxSigners: 5 },
      meta,
    );
  }
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .insert(schema.selfSignSessions)
      .values({
        workspaceId: doc.workspaceId,
        userId: actor.userId,
        documentId,
        step: 'signature',
        sourceSha256: file?.sha256 ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
    const [s] = await tx
      .select()
      .from(schema.selfSignSessions)
      .where(eq(schema.selfSignSessions.documentId, documentId));
    if (!s) throw new AppError('not_found', 'Draft not found');
    return s;
  });
}

const markSchema = z
  .object({
    method: z.enum(['typed', 'drawn', 'uploaded', 'saved']),
    pngBase64: z
      .string()
      .min(10)
      .max(1_500_000)
      .regex(/^[A-Za-z0-9+/=]+$/),
    typedText: z.string().trim().max(120).nullish(),
    font: z.string().trim().max(60).nullish(),
    ink: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .nullish(),
    designId: z.string().uuid().nullish(),
  })
  .nullable();

const fieldSchema = z
  .object({
    key: z.string().min(1).max(64),
    type: z.enum(['signature', 'initials', 'date_signed', 'name', 'text', 'checkbox']),
    page: z.number().int().min(1).max(10_000),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
    required: z.boolean(),
    label: z.string().trim().max(120).nullable(),
    value: z.string().max(500).nullable(),
    needsReview: z.boolean().optional(),
  })
  .refine(
    (f) => f.x + f.width <= 1.0001 && f.y + f.height <= 1.0001,
    'Field must stay on the page',
  );

export const selfSignSaveInput = z.object({
  revision: z.number().int().min(1),
  step: z.enum(STEPS).optional(),
  fields: z.array(fieldSchema).max(200).optional(),
  signature: markSchema.optional(),
  initials: markSchema.optional(),
});
export type SelfSignSaveInput = z.input<typeof selfSignSaveInput>;

/**
 * Autosave. Optimistic concurrency: the save applies only to the revision the browser last saw,
 * so a second tab cannot silently overwrite newer work. Returns the new revision.
 */
export async function saveSelfSignDraft(
  db: Database,
  actor: ActorContext,
  documentId: string,
  raw: SelfSignSaveInput,
): Promise<{ revision: number; savedAt: Date }> {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Draft not found');
  const input = selfSignSaveInput.parse(raw);
  const { file } = await loadOwnDocument(db, actor, documentId);
  if (input.fields)
    for (const f of input.fields)
      if (file && f.page > file.pageCount)
        throw new AppError('invalid', 'A field is placed on a page that does not exist.');
  return withActor(db, actor, async (tx) => {
    const set: Partial<typeof schema.selfSignSessions.$inferInsert> = {
      revision: input.revision + 1,
      updatedAt: new Date(),
    };
    if (input.step) set.step = input.step;
    if (input.fields) {
      // New placements must be confirmed again (Continue) before Review & Sign.
      set.step = 'signature';
      set.fields = input.fields as SelfSignField[];
      set.reviewRequired = input.fields.some((f) => f.needsReview);
    }
    if (input.signature !== undefined) set.signature = input.signature as SelfSignMark | null;
    if (input.initials !== undefined) set.initials = input.initials as SelfSignMark | null;
    const [row] = await tx
      .update(schema.selfSignSessions)
      .set(set)
      .where(
        and(
          eq(schema.selfSignSessions.documentId, documentId),
          eq(schema.selfSignSessions.revision, input.revision),
          eq(schema.selfSignSessions.status, 'draft'),
        ),
      )
      .returning({
        revision: schema.selfSignSessions.revision,
        at: schema.selfSignSessions.updatedAt,
      });
    if (row) return { revision: row.revision, savedAt: row.at };
    const [cur] = await tx
      .select()
      .from(schema.selfSignSessions)
      .where(eq(schema.selfSignSessions.documentId, documentId));
    if (!cur) throw new AppError('not_found', 'Draft not found');
    if (cur.status !== 'draft')
      throw new AppError('conflict', 'This document is being signed or is already signed.');
    throw new AppError(
      'conflict',
      'This draft was changed in another window. Reload to see the latest version.',
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Quote

export interface SelfSignQuote {
  complimentary: boolean;
  payPerUse: { amountMinor: number; currency: string; label: string };
  credits: {
    enabled: boolean;
    /** From the active service-pricing configuration. */
    cost: number;
    status: 'proposed' | 'approved';
    available: number;
    sufficient: boolean;
  } | null;
}

export async function selfSignQuote(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  opts: { creditsEnabled: boolean },
): Promise<SelfSignQuote> {
  const settings = await getCreditSettings(db);
  const base = settings.serviceCosts.find((c) => c.service === SELF_SIGN_SERVICE);
  const q = base
    ? await quoteServiceCredits(db, SELF_SIGN_SERVICE, { pages: 1 }, base.credits)
    : null;
  const svc = base && q ? { ...base, credits: q.credits } : base;
  const { complimentary, price } = await withActor(db, actor, async (tx) => ({
    complimentary: (await getBalances(tx, workspaceId)).unlimited,
    price: await selfSignPrice(tx),
  }));
  let credits: SelfSignQuote['credits'] = null;
  if (opts.creditsEnabled && svc) {
    const b = await withBillingSystem(db, (tx) => docBalances(tx, workspaceId));
    credits = {
      enabled: true,
      cost: svc.credits,
      status: svc.status,
      available: b.totalAvailable,
      sufficient: b.totalAvailable >= svc.credits,
    };
  }
  return {
    complimentary,
    payPerUse: {
      amountMinor: price.amountCents,
      currency: price.currency,
      label: formatCreditMoney(price.amountCents, price.currency),
    },
    credits,
  };
}

// ---------------------------------------------------------------------------------------------
// Wizard view

export interface SelfSignIssue {
  key: string;
  message: string;
  step: SelfSignStep;
  page?: number;
  fieldKey?: string;
}

export function selfSignReadiness(
  s: Pick<SessionRow, 'fields' | 'signature' | 'initials' | 'reviewRequired' | 'sourceSha256'>,
  fileSha: string | null,
): SelfSignIssue[] {
  const issues: SelfSignIssue[] = [];
  if (!fileSha) issues.push({ key: 'file', message: 'Upload a document.', step: 'upload' });
  else if (s.sourceSha256 && s.sourceSha256 !== fileSha)
    issues.push({
      key: 'version',
      message: 'The document was replaced. Check your fields on the new version.',
      step: 'signature',
    });
  const fields = s.fields ?? [];
  if (!fields.some((f) => f.type === 'signature'))
    issues.push({
      key: 'no_signature_field',
      message: 'Place at least one signature field.',
      step: 'signature',
    });
  if (fields.some((f) => f.type === 'signature') && !s.signature)
    issues.push({
      key: 'signature',
      message: 'Create your signature and apply it.',
      step: 'signature',
    });
  if (fields.some((f) => f.type === 'initials') && !s.initials)
    issues.push({
      key: 'initials',
      message: 'Create your initials and apply them.',
      step: 'signature',
    });
  for (const f of fields) {
    if (f.needsReview)
      issues.push({
        key: `review:${f.key}`,
        message: `Check the ${f.type.replace('_', ' ')} field on page ${f.page}; the document changed.`,
        step: 'signature',
        page: f.page,
        fieldKey: f.key,
      });
    if (!f.required) continue;
    if ((f.type === 'text' || f.type === 'name') && !(f.value ?? '').trim())
      issues.push({
        key: `value:${f.key}`,
        message: `Fill in the ${f.label || f.type} field on page ${f.page}.`,
        step: 'signature',
        page: f.page,
        fieldKey: f.key,
      });
    if (f.type === 'checkbox' && f.value !== 'true')
      issues.push({
        key: `value:${f.key}`,
        message: `Tick the required checkmark on page ${f.page}.`,
        step: 'signature',
        page: f.page,
        fieldKey: f.key,
      });
  }
  return issues;
}

export async function getSelfSignWizard(db: Database, actor: ActorContext, documentId: string) {
  const { doc, me, file } = await loadOwnDocument(db, actor, documentId);
  const session = await withActor(db, actor, async (tx) => {
    const [s] = await tx
      .select()
      .from(schema.selfSignSessions)
      .where(eq(schema.selfSignSessions.documentId, documentId));
    return s ?? null;
  });
  if (!session) throw new AppError('not_found', 'No self-signing draft for this document.');
  const request = session.requestId
    ? await withActor(db, actor, async (tx) => {
        const [r] = await tx
          .select()
          .from(schema.signingRequests)
          .where(eq(schema.signingRequests.id, session.requestId!));
        return r ?? null;
      })
    : null;
  const [recipient] = request
    ? await withActor(db, actor, (tx) =>
        tx
          .select()
          .from(schema.requestRecipients)
          .where(eq(schema.requestRecipients.requestId, request.id)),
      )
    : [];
  return {
    document: {
      id: doc.id,
      title: doc.title,
      status: doc.status,
      workspaceId: doc.workspaceId,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    },
    file: file
      ? {
          id: file.id,
          version: file.version,
          filename: file.originalFilename,
          contentType: file.contentType,
          sizeBytes: file.sizeBytes,
          pageCount: file.pageCount,
          sha256: file.sha256,
        }
      : null,
    me: { name: me.name, email: me.email, verified: me.verified },
    session,
    readiness: selfSignReadiness(session, file?.sha256 ?? null),
    request: request
      ? {
          id: request.id,
          status: request.status,
          isTest: request.isTest,
          completedAt: request.completedAt,
          signedFileId: request.signedFileId,
          certificateFileId: request.certificateFileId,
          certificateNumber: request.certificateNumber,
          signedAt: recipient?.signedAt ?? null,
          signerTimeZone: recipient?.timeZone ?? null,
          recipientStatus: recipient?.status ?? null,
          finalizationError: request.status === 'finalization_failed',
        }
      : null,
  };
}

/** Unfinished self-signing drafts, newest first, for "Resume". */
export async function listSelfSignDrafts(db: Database, actor: ActorContext, limit = 10) {
  return withActor(db, actor, async (tx) =>
    tx
      .select({
        documentId: schema.selfSignSessions.documentId,
        step: schema.selfSignSessions.step,
        status: schema.selfSignSessions.status,
        updatedAt: schema.selfSignSessions.updatedAt,
        title: schema.documents.title,
      })
      .from(schema.selfSignSessions)
      .innerJoin(schema.documents, eq(schema.documents.id, schema.selfSignSessions.documentId))
      .where(
        and(
          eq(schema.selfSignSessions.userId, actor.userId),
          inArray(schema.selfSignSessions.status, ['draft', 'signing', 'failed']),
          sql`${schema.documents.deletedAt} is null`,
        ),
      )
      .orderBy(desc(schema.selfSignSessions.updatedAt))
      .limit(limit),
  );
}

/**
 * Writes the draft's placements to the document's fields (Continue from Add Signature). Records
 * the version they were placed on, so a later replacement is detected.
 */
export async function commitSelfSignFields(
  db: Database,
  actor: ActorContext,
  documentId: string,
  revision: number,
  meta: Meta = {},
) {
  const w = await getSelfSignWizard(db, actor, documentId);
  if (w.session.revision !== revision)
    throw new AppError('conflict', 'This draft was changed in another window. Reload first.');
  if (w.session.status !== 'draft')
    throw new AppError('conflict', 'This document is being signed or is already signed.');
  const recipientId = await withActor(db, actor, async (tx) => {
    const [r] = await tx
      .select({ id: schema.documentRecipients.id })
      .from(schema.documentRecipients)
      .where(eq(schema.documentRecipients.documentId, documentId));
    return r?.id;
  });
  if (!recipientId) throw new AppError('conflict', 'This draft has no signer.');
  await saveFields(
    db,
    actor,
    documentId,
    w.session.fields.map((f) => ({
      recipientId,
      type: f.type,
      page: f.page,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      required: f.required,
      label: f.label,
      options: null,
    })),
    meta,
  );
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .update(schema.selfSignSessions)
      .set({
        step: 'review',
        sourceSha256: w.file?.sha256 ?? null,
        revision: revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.selfSignSessions.documentId, documentId),
          eq(schema.selfSignSessions.revision, revision),
        ),
      )
      .returning({ revision: schema.selfSignSessions.revision });
    if (!row) throw new AppError('conflict', 'This draft was changed in another window.');
    return row;
  });
}

/**
 * After the source file is replaced: placements that no longer fit (page gone) are flagged, the
 * rest are kept and flagged for a quick check. Nothing is deleted.
 */
export async function flagSelfSignReplacement(
  db: Database,
  actor: ActorContext,
  documentId: string,
) {
  const { file } = await loadOwnDocument(db, actor, documentId);
  await withActor(db, actor, async (tx) => {
    const [s] = await tx
      .select()
      .from(schema.selfSignSessions)
      .where(eq(schema.selfSignSessions.documentId, documentId));
    if (!s || s.status !== 'draft') return;
    const pages = file?.pageCount ?? 0;
    const fields = s.fields.map((f) => ({
      ...f,
      page: Math.min(f.page, Math.max(1, pages)),
      needsReview: true,
    }));
    await tx
      .update(schema.selfSignSessions)
      .set({
        fields,
        reviewRequired: fields.length > 0,
        revision: s.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.selfSignSessions.id, s.id));
  });
}

// ---------------------------------------------------------------------------------------------
// Signing

export const signSelfInput = z.object({
  revision: z.number().int().min(1),
  agree: z.literal(true, { message: 'Agree to use electronic records and signatures.' }),
  reviewed: z.literal(true, { message: 'Confirm that you reviewed the document.' }),
  disclosureVersion: z.string().min(1).max(80),
  payWith: z.enum(['complimentary', 'credits', 'card', 'test']),
  timeZone: z.string().max(64).optional(),
  /** Confirms the document does not need extra formalities (wills, notarized deeds…). */
  specializedAck: z.boolean().optional(),
});
export type SignSelfInput = z.input<typeof signSelfInput>;

export type SignSelfResult =
  | { status: 'completed'; requestId: string }
  | { status: 'signed_finalizing'; requestId: string }
  | { status: 'needs_payment'; requestId: string }
  | { status: 'in_progress' };

const sameGeometry = (
  a: { type: string; page: number; x: number; y: number; width: number; height: number },
  b: { type: string; page: number; x: number; y: number; width: number; height: number },
) =>
  a.type === b.type &&
  a.page === b.page &&
  Math.abs(a.x - b.x) < 1e-6 &&
  Math.abs(a.y - b.y) < 1e-6 &&
  Math.abs(a.width - b.width) < 1e-6 &&
  Math.abs(a.height - b.height) < 1e-6;

/**
 * The Sign Document action. Idempotent: the draft is claimed (draft → signing) by one call; a
 * repeated click gets `in_progress`, and a retry after an interruption resumes from the request's
 * real state instead of signing twice. Credits are reserved before sending and redeemed once the
 * signature is recorded.
 */
export async function signSelfDocument(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  documentId: string,
  raw: SignSelfInput,
  opts: {
    liveSendingEnabled: boolean;
    testSigningEnabled: boolean;
    creditsEnabled: boolean;
    appUrl?: string;
  },
  meta: Meta = {},
): Promise<SignSelfResult> {
  const input = signSelfInput.parse(raw);
  const w = await getSelfSignWizard(db, actor, documentId);
  if (w.session.status === 'completed')
    return { status: 'completed', requestId: w.session.requestId! };
  if (w.readiness.length) throw new AppError('invalid', w.readiness[0]!.message);
  if (w.session.revision !== input.revision)
    throw new AppError(
      'conflict',
      'This draft changed in another window. Reload and review it again.',
    );

  // Claim the draft. A second click finds it already signing.
  const claimed = await withActor(db, actor, async (tx) => {
    const [row] = await tx
      .update(schema.selfSignSessions)
      .set({ status: 'signing', paymentMethod: input.payWith, error: null, updatedAt: new Date() })
      .where(
        and(
          eq(schema.selfSignSessions.id, w.session.id),
          inArray(schema.selfSignSessions.status, ['draft', 'failed']),
        ),
      )
      .returning();
    return row ?? null;
  });
  if (!claimed) return { status: 'in_progress' };

  const release = async (error: string | null) =>
    withActor(db, actor, (tx) =>
      tx
        .update(schema.selfSignSessions)
        .set({ status: error ? 'failed' : 'draft', error, updatedAt: new Date() })
        .where(eq(schema.selfSignSessions.id, w.session.id)),
    );

  try {
    // 1. The signing request (one signer: you). Created once and reused on retry.
    let requestId = w.session.requestId;
    let requestStatus = w.request?.status ?? null;
    if (!requestId) {
      const live = input.payWith !== 'test';
      if (live && !opts.liveSendingEnabled)
        throw new AppError('forbidden', 'Real signing is not switched on here yet.');
      if (!live && !opts.testSigningEnabled)
        throw new AppError('forbidden', 'Test signing is not available.');
      const res = await sendForSignature(
        db,
        storage,
        actor,
        documentId,
        live
          ? {
              mode: 'live',
              testSigningEnabled: false,
              liveSendingEnabled: true,
              specializedAck: input.specializedAck ? { source: 'sender' } : undefined,
            }
          : {
              mode: 'test',
              testSigningEnabled: true,
              specializedAck: input.specializedAck ? { source: 'sender' } : undefined,
            },
        meta,
      );
      requestId = res.requestId;
      requestStatus = res.status;
      await withActor(db, actor, (tx) =>
        tx
          .update(schema.selfSignSessions)
          .set({ requestId, updatedAt: new Date() })
          .where(eq(schema.selfSignSessions.id, w.session.id)),
      );
    }

    // 2. Entitlement: complimentary, a confirmed $0.99 payment, or Document Credits.
    if (requestStatus === 'awaiting_payment' || requestStatus === 'payment_processing') {
      if (input.payWith === 'credits') {
        if (!opts.creditsEnabled)
          throw new AppError('forbidden', 'Paying with Document Credits is not available here.');
        const settings = await getCreditSettings(db);
        const fallback = settings.serviceCosts.find(
          (c) => c.service === SELF_SIGN_SERVICE,
        )?.credits;
        const q = await quoteServiceCredits(db, SELF_SIGN_SERVICE, { pages: 1 }, fallback ?? 0);
        if (!q.credits)
          throw new AppError('conflict', 'Self-signing has no credit price configured.');
        const hold = await reserveDocumentCredits(db, actor, w.document.workspaceId, {
          service: SELF_SIGN_SERVICE,
          credits: q.credits,
          referenceType: 'signing_request',
          referenceId: requestId,
          idempotencyKey: `selfsign:${requestId}`,
          priceVersionId: q.priceVersionId,
        });
        await withActor(db, actor, (tx) =>
          tx
            .update(schema.selfSignSessions)
            .set({ holdId: hold.holdId })
            .where(eq(schema.selfSignSessions.id, w.session.id)),
        );
        await sendPaidRequest(
          db,
          actor,
          requestId,
          { liveSendingEnabled: opts.liveSendingEnabled },
          meta,
        );
      } else {
        await release(null);
        return { status: 'needs_payment', requestId };
      }
    }

    // 3. Sign through the normal signer path: session, consent, marks, completion.
    const { token } = await openSelfSigning(db, actor, requestId).catch(async (err) => {
      if (err instanceof AppError && /already signed/.test(err.message)) return { token: '' };
      throw err;
    });
    if (token) {
      const started = await startSigning(db, token, meta);
      if (!('session' in started)) throw new AppError('conflict', 'Signing could not start.');
      const session = started.session;
      await giveConsent(
        db,
        token,
        session,
        { disclosureVersion: input.disclosureVersion, agree: true },
        meta,
      );
      const ws = await getSigningWorkspace(db, token, session, meta);
      const fieldsFor = (type: string) => ws.fields.filter((f) => f.type === type).map((f) => f.id);
      let signatureId: string | null = null;
      let initialsId: string | null = null;
      const adopt = async (kind: 'signature' | 'initials', mark: SelfSignMark) => {
        const r = await adoptSignature(
          db,
          token,
          session,
          {
            kind,
            method: mark.method === 'saved' ? 'uploaded' : mark.method,
            typedText: mark.method === 'typed' ? (mark.typedText ?? undefined) : undefined,
            font: mark.font ?? undefined,
            pngBase64: mark.pngBase64,
            applyTo: fieldsFor(kind),
          },
          meta,
          mark.method === 'saved' && mark.designId
            ? { kind: 'signature_studio', designId: mark.designId }
            : undefined,
        );
        return r.id;
      };
      if (fieldsFor('signature').length && w.session.signature)
        signatureId = await adopt('signature', w.session.signature);
      if (fieldsFor('initials').length && w.session.initials)
        initialsId = await adopt('initials', w.session.initials);
      const values = ws.fields.map((rf) => {
        const mine = w.session.fields.find((f) => sameGeometry(f, rf));
        if (rf.type === 'signature') return { fieldId: rf.id, signatureId };
        if (rf.type === 'initials') return { fieldId: rf.id, signatureId: initialsId };
        if (rf.type === 'name') return { fieldId: rf.id, value: mine?.value || w.me.name };
        return { fieldId: rf.id, value: mine?.value ?? null };
      });
      const done = await completeSigning(
        db,
        storage,
        token,
        session,
        { intent: true, documentVersion: w.file?.sha256, timeZone: input.timeZone, values },
        meta,
      );
      requestId = done.requestId;
    }

    // 4. Credits are redeemed exactly once, now that the signature is recorded.
    const [cur] = await withActor(db, actor, (tx) =>
      tx.select().from(schema.selfSignSessions).where(eq(schema.selfSignSessions.id, w.session.id)),
    );
    if (cur?.holdId) await redeemDocumentCredits(db, cur.holdId);

    // 5. Finalize: signed PDF, hash, certificate. A failure here keeps the signature; it is retried.
    let finalized = true;
    try {
      const [r] = await withActor(db, actor, (tx) =>
        tx
          .select({ status: schema.signingRequests.status })
          .from(schema.signingRequests)
          .where(eq(schema.signingRequests.id, requestId!)),
      );
      if (r?.status !== 'completed')
        await finalizeRequest(db, storage, { actor }, requestId, {
          appUrl: opts.appUrl,
          rewards: opts.creditsEnabled,
        });
    } catch (err) {
      finalized = false;
      console.error('[self-sign] finalization failed; will retry', err);
    }
    await withActor(db, actor, (tx) =>
      tx
        .update(schema.selfSignSessions)
        .set({
          status: 'completed',
          step: 'complete',
          completedAt: new Date(),
          error: finalized ? null : 'finalization_pending',
          updatedAt: new Date(),
        })
        .where(eq(schema.selfSignSessions.id, w.session.id)),
    );
    return finalized
      ? { status: 'completed', requestId }
      : { status: 'signed_finalizing', requestId };
  } catch (err) {
    await release(err instanceof AppError ? err.message : 'Signing failed. Try again.');
    throw err;
  }
}

/** Disclosure shown on Review & Sign (the same text the request will carry). */
export async function selfSignDisclosure(db: Database) {
  const d = await getConfigValue<{ version?: string; text?: string }>(
    db,
    'legal.esign_disclosure',
    {},
  );
  return { version: d.version ?? 'unversioned', text: d.text ?? '' };
}

/** Your own unsent drafts that can be signed by you alone ("My Documents" picker). */
export async function listSelfSignCandidates(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  limit = 30,
) {
  if (!uuid.safeParse(workspaceId).success) return [];
  return withActor(db, actor, async (tx) => {
    const rows = (await tx.execute(sql`
      select d.id, d.title, d.page_count, d.updated_at
      from documents d
      where d.workspace_id = ${workspaceId}::uuid and d.created_by = ${actor.userId}
        and d.deleted_at is null
        and d.status in ('draft', 'ready_for_preparation', 'preparing', 'ready_to_send')
        and not exists (select 1 from signing_requests r where r.document_id = d.id
          and r.status not in ('declined', 'expired', 'cancelled'))
        and not exists (select 1 from document_recipients p where p.document_id = d.id
          and lower(p.email) <> lower((select email from "user" where id = ${actor.userId})))
      order by d.updated_at desc limit ${limit}`)) as unknown as {
      id: string;
      title: string;
      page_count: number | null;
      updated_at: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      pageCount: r.page_count,
      updatedAt: new Date(r.updated_at),
    }));
  });
}

/** Published Signature Tender Library templates, for "Use a Template". */
export async function listSelfSignTemplates(db: Database, actor: ActorContext) {
  return withActor(db, actor, async (tx) =>
    tx
      .select({
        slug: schema.templateLibrary.slug,
        category: schema.templateLibrary.category,
      })
      .from(schema.templateLibrary)
      .where(eq(schema.templateLibrary.status, 'published'))
      .orderBy(schema.templateLibrary.category, schema.templateLibrary.displayOrder),
  );
}
