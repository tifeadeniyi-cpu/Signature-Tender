import { desc, eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { schema, withActor, type Database, type ActorContext } from '@st/db';
import type { ObjectStorage } from './storage';
import { AppError } from './errors';
import { recordAudit } from './audit';
import { assertNotSent, beginEdit, getDocument, inspectPdf } from './documents';

/**
 * Replacing the PDF of a draft that is being prepared. The old file stays as an earlier version;
 * recipients, message and settings are untouched; every field is kept and flagged for review.
 * Fields on pages that no longer exist move to the last page. Sending stays blocked until the
 * sender confirms placements in the field editor. Sent or completed documents cannot be replaced.
 */

type Meta = { ipAddress?: string | null; userAgent?: string | null };

export interface ReplacementImpact {
  original: { filename: string; pages: number };
  replacement: { filename: string; pages: number };
  recipientsRetained: number;
  fieldsTotal: number;
  fieldsOnMissingPages: number;
  pagesWithNewSize: number[];
  fieldsToReview: number;
  messageRetained: boolean;
  settingsRetained: boolean;
}

async function pageSizes(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return pdf.getPages().map((p) => {
    const { width, height } = p.getSize();
    const r = p.getRotation().angle % 180 !== 0;
    return r ? { width: height, height: width } : { width, height };
  });
}

async function impactFor(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  documentId: string,
  filename: string,
  bytes: Uint8Array,
  limits: { maxBytes: number; maxPages: number },
) {
  const data = await getDocument(db, actor, documentId);
  if (!data.canEdit)
    throw new AppError(
      'forbidden',
      'Only a draft that has not been sent can have its document replaced.',
    );
  if (!data.file) throw new AppError('not_found', 'This draft has no document yet.');
  await withActor(db, actor, (tx) => assertNotSent(tx, documentId));
  const info = await inspectPdf(bytes, limits);
  const [oldSizes, newSizes] = await Promise.all([
    storage.get(data.file.storageKey).then(pageSizes),
    pageSizes(bytes),
  ]);
  const changed = newSizes
    .map((s, i) => {
      const o = oldSizes[i];
      return o && (Math.abs(o.width - s.width) > 1 || Math.abs(o.height - s.height) > 1)
        ? i + 1
        : 0;
    })
    .filter(Boolean);
  const missing = data.fields.filter((f) => f.page > info.pageCount).length;
  const impact: ReplacementImpact = {
    original: { filename: data.file.originalFilename, pages: data.file.pageCount },
    replacement: { filename, pages: info.pageCount },
    recipientsRetained: data.recipients.length,
    fieldsTotal: data.fields.length,
    fieldsOnMissingPages: missing,
    pagesWithNewSize: changed,
    // Every placement is confirmed again: content may have moved even when pages look the same.
    fieldsToReview: data.fields.length,
    messageRetained: true,
    settingsRetained: true,
  };
  return { impact, info, data };
}

/** What replacing the file would change. Nothing is stored. */
export async function previewDraftReplacement(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  documentId: string,
  filename: string,
  bytes: Uint8Array,
  limits: { maxBytes: number; maxPages: number },
): Promise<ReplacementImpact> {
  return (await impactFor(db, storage, actor, documentId, filename, bytes, limits)).impact;
}

/** Stores the replacement as the new current version and flags every field for review. */
export async function replaceDraftSource(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  documentId: string,
  filename: string,
  bytes: Uint8Array,
  limits: { maxBytes: number; maxPages: number },
  meta: Meta = {},
): Promise<ReplacementImpact> {
  const { impact, info, data } = await impactFor(
    db,
    storage,
    actor,
    documentId,
    filename,
    bytes,
    limits,
  );
  const ws = data.document.workspaceId;
  const key = `ws/${ws}/doc/${documentId}/v-${crypto.randomUUID()}.pdf`;
  await storage.put(key, bytes, 'application/pdf');
  try {
    await withActor(db, actor, async (tx) => {
      // Same checks as every draft edit: editable, not sent; moves ready_to_send back to preparing.
      await beginEdit(tx, documentId);
      const [last] = await tx
        .select({ v: schema.documentFiles.version })
        .from(schema.documentFiles)
        .where(eq(schema.documentFiles.documentId, documentId))
        .orderBy(desc(schema.documentFiles.version))
        .limit(1);
      await tx.insert(schema.documentFiles).values({
        workspaceId: ws,
        documentId,
        version: (last?.v ?? 1) + 1,
        kind: 'original',
        storageKey: key,
        originalFilename: filename.slice(0, 255) || 'document.pdf',
        contentType: 'application/pdf',
        sizeBytes: bytes.byteLength,
        sha256: info.sha256,
        pageCount: info.pageCount,
        createdBy: actor.userId,
      });
      // Keep every field; move those on missing pages to the last page; all need review.
      await tx
        .update(schema.documentFields)
        .set({
          page: sql`least(${schema.documentFields.page}, ${info.pageCount})`,
          reviewRequired: true,
        })
        .where(eq(schema.documentFields.documentId, documentId));
      await tx
        .update(schema.documents)
        .set({ pageCount: info.pageCount, updatedAt: new Date() })
        .where(eq(schema.documents.id, documentId));
      await recordAudit(tx, {
        workspaceId: ws,
        actorUserId: actor.userId,
        action: 'document.source_replaced',
        targetType: 'document',
        targetId: documentId,
        metadata: {
          sha256: info.sha256,
          pages: info.pageCount,
          previousPages: impact.original.pages,
          fieldsToReview: impact.fieldsToReview,
        },
        ...meta,
      });
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
  return impact;
}
