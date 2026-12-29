import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type Database, type ActorContext } from '@st/db';
import type { ObjectStorage } from './storage';
import { AppError } from './errors';
import { recordAudit } from './audit';
import { createDocumentFromUpload, documentDetailsSchema } from './documents';
import { readDocumentVersion } from './library';
import { toolOriginsForDocuments } from './document-tools/service';

/**
 * Document Details (staging): one authorised view of a document, its versions, signing progress,
 * related records, notes and links. Everything is read through row-level security, so a related
 * record the viewer cannot open is simply not counted. Editing details never touches the PDF.
 */

const uuid = z.string().uuid();
type Meta = { ipAddress?: string | null; userAgent?: string | null };
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export interface DocumentDetails {
  document: {
    id: string;
    title: string;
    description: string | null;
    documentType: string;
    status: string;
    pageCount: number | null;
    createdAt: string;
    updatedAt: string;
    completedAt: string | null;
    archivedAt: string | null;
    workspaceId: string;
    workspaceName: string;
    reference: string;
  };
  owner: { name: string | null; isYou: boolean };
  folder: { id: string; name: string } | null;
  starred: boolean;
  toolOrigin: string | null;
  template: { id: string; name: string; version: number | null } | null;
  versions: {
    id: string;
    kind: 'original' | 'signed' | 'certificate' | string;
    version: number;
    filename: string;
    sizeBytes: number;
    pageCount: number | null;
    createdAt: string;
    label: string;
  }[];
  request: {
    id: string;
    status: string;
    isTest: boolean;
    sentAt: string | null;
    completedAt: string | null;
    signingOrderEnabled: boolean;
    certificateFileId: string | null;
    signedFileId: string | null;
  } | null;
  requestCount: number;
  signers: {
    id: string;
    name: string;
    email: string;
    role: string;
    order: number;
    status: string;
    invitedAt: string | null;
    viewedAt: string | null;
    signedAt: string | null;
    declinedAt: string | null;
    contactId: string | null;
    required: boolean;
  }[];
  related: {
    contacts: { id: string; name: string; email: string; roles: string[] }[];
    organizations: { id: string; name: string; via: string }[];
    documents: { id: string; title: string; status: string; linkId: string }[];
  };
  notesCount: number;
  canEdit: boolean;
  canManage: boolean;
  isDraft: boolean;
  finalized: boolean;
}

const KIND_LABEL: Record<string, string> = {
  original: 'Uploaded file',
  signed: 'Final (Signed)',
  certificate: 'Certificate of Completion',
};

/** Signer statuses that mean a required person still has to act. */
const REQUIRED_ROLES = new Set(['signer', 'approver']);

export async function documentDetails(
  db: Database,
  actor: ActorContext,
  documentId: string,
): Promise<DocumentDetails> {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const origins: Record<string, string> = await toolOriginsForDocuments(db, actor, [
    documentId,
  ]).catch(() => ({}));
  const origin = origins[documentId];
  return withActor(db, actor, async (tx) => {
    const [doc] = await tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.id, documentId), sql`${schema.documents.deletedAt} is null`));
    if (!doc) throw new AppError('not_found', 'Document not found');
    const [ws] = await tx
      .select({ name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, doc.workspaceId));
    const [owner] = await tx
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, doc.createdBy));
    const [state] = (await tx.execute(sql`
      select s.starred, f.id as folder_id, f.name as folder_name
      from document_user_state s left join document_folders f on f.id = s.folder_id
      where s.document_id = ${documentId}::uuid and s.user_id = ${actor.userId}
    `)) as unknown as { starred: boolean; folder_id: string | null; folder_name: string | null }[];
    const files = await tx
      .select()
      .from(schema.documentFiles)
      .where(eq(schema.documentFiles.documentId, documentId))
      .orderBy(asc(schema.documentFiles.createdAt));
    const requests = await tx
      .select()
      .from(schema.signingRequests)
      .where(eq(schema.signingRequests.documentId, documentId))
      .orderBy(desc(schema.signingRequests.createdAt));
    const current = requests[0] ?? null;
    // Only show signed copies and certificates of completed requests.
    const completedFileIds = new Set(
      requests
        .filter((r) => r.status === 'completed')
        .flatMap((r) => [r.signedFileId, r.certificateFileId])
        .filter(Boolean),
    );
    const versions = files
      .filter((f) => f.kind === 'original' || completedFileIds.has(f.id))
      .map((f) => ({
        id: f.id,
        kind: f.kind,
        version: f.version,
        filename: f.originalFilename,
        sizeBytes: Number(f.sizeBytes),
        pageCount: f.pageCount,
        createdAt: f.createdAt.toISOString(),
        label:
          f.kind === 'original' && f.version > 1
            ? `Revision ${f.version}`
            : f.kind === 'original'
              ? 'Original upload'
              : (KIND_LABEL[f.kind] ?? f.kind),
      }));
    const recips = current
      ? await tx
          .select()
          .from(schema.requestRecipients)
          .where(eq(schema.requestRecipients.requestId, current.id))
          .orderBy(asc(schema.requestRecipients.signingOrder))
      : await tx
          .select()
          .from(schema.documentRecipients)
          .where(eq(schema.documentRecipients.documentId, documentId))
          .orderBy(asc(schema.documentRecipients.signingOrder));
    const signers = recips
      .map((r) => {
        const x = r as typeof r & {
          status?: string;
          notifiedAt?: Date | null;
          viewedAt?: Date | null;
          signedAt?: Date | null;
          declinedAt?: Date | null;
        };
        return {
          id: r.id,
          name: r.name,
          email: r.email,
          role: r.role,
          order: r.signingOrder,
          status: x.status ?? 'draft',
          invitedAt: iso(x.notifiedAt),
          viewedAt: iso(x.viewedAt),
          signedAt: iso(x.signedAt),
          declinedAt: iso(x.declinedAt),
          contactId: r.contactId ?? null,
          required: REQUIRED_ROLES.has(r.role),
        };
      })
      .sort((a, b) => a.order - b.order || Number(b.required) - Number(a.required));

    // Related contacts: the saved link on each recipient, or (older rows) the same address.
    // Only contacts this viewer can see are returned (contacts RLS).
    const emails = [...new Set(signers.map((s) => s.email.toLowerCase()))];
    const linkedIds = [...new Set(signers.map((s) => s.contactId).filter(Boolean))] as string[];
    const contactRows =
      emails.length || linkedIds.length
        ? ((await tx.execute(sql`
            select c.id, c.name, c.email, c.extra_emails from contacts c
            where c.workspace_id = ${doc.workspaceId}::uuid and c.merged_into_contact_id is null
              and (${
                linkedIds.length
                  ? sql`c.id = any(${sql`array[${sql.join(
                      linkedIds.map((i) => sql`${i}::uuid`),
                      sql`, `,
                    )}]`})`
                  : sql`false`
              }
                or lower(c.email) = any(${sql`array[${sql.join(
                  emails.map((e) => sql`${e}`),
                  sql`, `,
                )}]::text[]`}))
          `)) as unknown as { id: string; name: string; email: string; extra_emails: string[] }[])
        : [];
    const ROLE_NAME: Record<string, string> = {
      signer: 'Signer',
      approver: 'Approver',
      cc: 'Recipient',
      viewer: 'Recipient',
    };
    const contacts = contactRows.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      roles: [
        ...new Set(
          signers
            .filter(
              (s) =>
                s.contactId === c.id ||
                (!s.contactId &&
                  [c.email.toLowerCase(), ...(c.extra_emails ?? [])].includes(
                    s.email.toLowerCase(),
                  )),
            )
            .map((s) => ROLE_NAME[s.role] ?? 'Recipient'),
        ),
      ],
    }));
    const organizations = contacts.length
      ? ((await tx.execute(sql`
          select distinct on (o.id) o.id, o.name, c.name as via
          from contact_organization_links l
          join contact_organizations o on o.id = l.organization_id
          join contacts c on c.id = l.contact_id
          where l.contact_id = any(${sql`array[${sql.join(
            contacts.map((c) => sql`${c.id}::uuid`),
            sql`, `,
          )}]`})
            and o.archived_at is null
          order by o.id, l.is_primary desc
        `)) as unknown as { id: string; name: string; via: string }[])
      : [];
    const links = (await tx.execute(sql`
      select l.id as link_id, d.id, d.title, d.status::text as status
      from document_links l
      join documents d on d.id = case when l.document_id = ${documentId}::uuid then l.related_document_id else l.document_id end
      where (l.document_id = ${documentId}::uuid or l.related_document_id = ${documentId}::uuid)
        and d.deleted_at is null
      order by l.created_at desc
    `)) as unknown as { link_id: string; id: string; title: string; status: string }[];
    let template: DocumentDetails['template'] = null;
    if (doc.templateId) {
      const [t] = await tx
        .select({ id: schema.templates.id, name: schema.templates.title })
        .from(schema.templates)
        .where(eq(schema.templates.id, doc.templateId));
      const [v] = doc.templateVersionId
        ? await tx
            .select({ version: schema.templateVersions.version })
            .from(schema.templateVersions)
            .where(eq(schema.templateVersions.id, doc.templateVersionId))
        : [];
      if (t) template = { ...t, version: v?.version ?? null };
    }
    const [notes] = (await tx.execute(
      sql`select count(*)::int as n from document_notes where document_id = ${documentId}::uuid`,
    )) as unknown as { n: number }[];
    const [perm] = (await tx.execute(sql`
      select st_can_edit_document(${documentId}::uuid) as edit,
             st_has_permission(${doc.workspaceId}::uuid, 'documents.create')
               and (${doc.createdBy} = st_current_user() or st_has_permission(${doc.workspaceId}::uuid, 'documents.view_all')) as manage
    `)) as unknown as { edit: boolean; manage: boolean }[];
    const finalized = current?.status === 'completed';
    return {
      document: {
        id: doc.id,
        title: doc.title,
        description: doc.description ?? null,
        documentType: doc.documentType,
        status: doc.status,
        pageCount: doc.pageCount,
        createdAt: doc.createdAt.toISOString(),
        updatedAt: doc.updatedAt.toISOString(),
        completedAt: iso(current?.completedAt),
        archivedAt: iso(doc.archivedAt),
        workspaceId: doc.workspaceId,
        workspaceName: ws?.name ?? '',
        reference: `DOC-${doc.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
      },
      owner: { name: owner?.name ?? null, isYou: doc.createdBy === actor.userId },
      folder: state?.folder_id ? { id: state.folder_id, name: state.folder_name! } : null,
      starred: Boolean(state?.starred),
      toolOrigin: origin ?? null,
      template,
      versions,
      request: current
        ? {
            id: current.id,
            status: current.status,
            isTest: current.isTest,
            sentAt: iso(current.sentAt),
            completedAt: iso(current.completedAt),
            signingOrderEnabled: current.signingOrderEnabled,
            certificateFileId: finalized ? current.certificateFileId : null,
            signedFileId: finalized ? current.signedFileId : null,
          }
        : null,
      requestCount: requests.length,
      signers,
      related: {
        contacts,
        organizations,
        documents: links.map((l) => ({
          id: l.id,
          title: l.title,
          status: l.status,
          linkId: l.link_id,
        })),
      },
      notesCount: notes?.n ?? 0,
      // Editable only before anything was sent (st_can_edit_document checks the same rule).
      canEdit: Boolean(perm?.edit) && !current,
      canManage: Boolean(perm?.manage),
      isDraft: !current,
      finalized,
    };
  });
}

const metaSchema = documentDetailsSchema.extend({
  description: z
    .string()
    .trim()
    .max(500, 'Keep the description under 500 characters.')
    .optional()
    .transform((v) => v || null),
});

/**
 * Updates the name, description and category. Allowed after signing too: these are library
 * details only. The finalized PDF, its embedded title, certificate and audit trail never change.
 */
export async function updateDocumentMeta(
  db: Database,
  actor: ActorContext,
  documentId: string,
  input: z.input<typeof metaSchema>,
  meta: Meta = {},
) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const data = metaSchema.parse(input);
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .update(schema.documents)
      .set({
        title: data.title,
        documentType: data.documentType,
        description: data.description,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.documents.id, documentId), sql`${schema.documents.deletedAt} is null`))
      .returning({ workspaceId: schema.documents.workspaceId });
    if (!res.length)
      throw new AppError('forbidden', 'Your role does not allow editing this document.');
    await recordAudit(tx, {
      workspaceId: res[0]!.workspaceId,
      actorUserId: actor.userId,
      action: 'document.details_updated',
      targetType: 'document',
      targetId: documentId,
      ...meta,
    });
  });
}

// ----- notes ---------------------------------------------------------------------------------

const noteBody = z.string().trim().min(1, 'Write a note first.').max(4000);

export async function listDocumentNotes(db: Database, actor: ActorContext, documentId: string) {
  if (!uuid.safeParse(documentId).success) return [];
  return withActor(db, actor, async (tx) => {
    const rows = (await tx.execute(sql`
      select n.id, n.body, n.created_at, n.updated_at, n.author_user_id, u.name as author
      from document_notes n join "user" u on u.id = n.author_user_id
      where n.document_id = ${documentId}::uuid order by n.created_at desc limit 200
    `)) as unknown as {
      id: string;
      body: string;
      created_at: string;
      updated_at: string;
      author_user_id: string;
      author: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      body: r.body,
      author: r.author_user_id === actor.userId ? 'You' : r.author,
      mine: r.author_user_id === actor.userId,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  });
}

export async function addDocumentNote(
  db: Database,
  actor: ActorContext,
  documentId: string,
  body: string,
) {
  const text = noteBody.parse(body);
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  return withActor(db, actor, async (tx) => {
    const [n] = await tx
      .insert(schema.documentNotes)
      .values({ documentId, authorUserId: actor.userId, body: text })
      .returning();
    return n!;
  });
}

export async function updateDocumentNote(
  db: Database,
  actor: ActorContext,
  noteId: string,
  body: string,
) {
  const text = noteBody.parse(body);
  if (!uuid.safeParse(noteId).success) throw new AppError('not_found', 'Note not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .update(schema.documentNotes)
      .set({ body: text, updatedAt: new Date() })
      .where(eq(schema.documentNotes.id, noteId))
      .returning({ id: schema.documentNotes.id });
    if (!res.length) throw new AppError('forbidden', 'Only the author can edit this note.');
  });
}

export async function deleteDocumentNote(db: Database, actor: ActorContext, noteId: string) {
  if (!uuid.safeParse(noteId).success) throw new AppError('not_found', 'Note not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .delete(schema.documentNotes)
      .where(eq(schema.documentNotes.id, noteId))
      .returning({ id: schema.documentNotes.id });
    if (!res.length) throw new AppError('forbidden', 'Only the author can delete this note.');
  });
}

// ----- related documents ---------------------------------------------------------------------

/** Documents the viewer can open, for the "Link Existing Document" picker. */
export async function searchDocumentsToLink(
  db: Database,
  actor: ActorContext,
  documentId: string,
  term: string,
) {
  if (!uuid.safeParse(documentId).success) return [];
  const like = `%${term
    .trim()
    .slice(0, 100)
    .replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  return withActor(db, actor, async (tx) => {
    const [doc] = await tx
      .select({ ws: schema.documents.workspaceId })
      .from(schema.documents)
      .where(eq(schema.documents.id, documentId));
    if (!doc) return [];
    return (await tx.execute(sql`
      select d.id, d.title, d.status::text as status, d.document_type, d.updated_at, u.name as owner
      from documents d join "user" u on u.id = d.created_by
      where d.workspace_id = ${doc.ws}::uuid and d.id <> ${documentId}::uuid and d.deleted_at is null
        and d.title ilike ${like}
      order by d.updated_at desc limit 10
    `)) as unknown as {
      id: string;
      title: string;
      status: string;
      document_type: string;
      updated_at: string;
      owner: string;
    }[];
  });
}

export async function linkDocuments(
  db: Database,
  actor: ActorContext,
  documentId: string,
  relatedId: string,
) {
  if (!uuid.safeParse(documentId).success || !uuid.safeParse(relatedId).success)
    throw new AppError('not_found', 'Document not found');
  if (documentId === relatedId) throw new AppError('invalid', 'A document cannot link to itself.');
  return withActor(db, actor, async (tx) => {
    const visible = await tx
      .select({ id: schema.documents.id, ws: schema.documents.workspaceId })
      .from(schema.documents)
      .where(inArray(schema.documents.id, [documentId, relatedId]));
    if (visible.length < 2 || visible[0]!.ws !== visible[1]!.ws)
      throw new AppError('not_found', 'Document not found');
    await tx
      .insert(schema.documentLinks)
      .values({ documentId, relatedDocumentId: relatedId, createdBy: actor.userId })
      .onConflictDoNothing();
  });
}

export async function unlinkDocuments(db: Database, actor: ActorContext, linkId: string) {
  if (!uuid.safeParse(linkId).success) throw new AppError('not_found', 'Link not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .delete(schema.documentLinks)
      .where(eq(schema.documentLinks.id, linkId))
      .returning({ id: schema.documentLinks.id });
    if (!res.length) throw new AppError('not_found', 'Link not found');
  });
}

// ----- copies --------------------------------------------------------------------------------

/**
 * Creates a new unsigned draft from this document's uploaded file (never from the signed copy).
 * The original, its signatures, certificate and audit trail stay exactly as they are; the copy
 * gets its own identity and signing lifecycle, and the two are linked for traceability.
 */
export async function createEditableCopy(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  documentId: string,
  limits: { maxBytes: number; maxPages: number },
  meta: Meta = {},
) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const src = await withActor(db, actor, async (tx) => {
    const [doc] = await tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.id, documentId), sql`${schema.documents.deletedAt} is null`));
    if (!doc) throw new AppError('not_found', 'Document not found');
    const [file] = await tx
      .select({ id: schema.documentFiles.id })
      .from(schema.documentFiles)
      .where(
        and(
          eq(schema.documentFiles.documentId, documentId),
          eq(schema.documentFiles.kind, 'original'),
        ),
      )
      .orderBy(desc(schema.documentFiles.version))
      .limit(1);
    if (!file) throw new AppError('not_found', 'This document has no stored file to copy.');
    return { doc, fileId: file.id };
  });
  const { bytes, filename } = await readDocumentVersion(
    db,
    storage,
    actor,
    documentId,
    src.fileId,
    meta,
    'download',
  );
  const title = `Copy of ${src.doc.title}`.slice(0, 200);
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    {
      workspaceId: src.doc.workspaceId,
      title,
      documentType: src.doc.documentType,
      filename,
      bytes,
    },
    limits,
    meta,
  );
  await withActor(db, actor, async (tx) => {
    await tx
      .insert(schema.documentLinks)
      .values({ documentId: id, relatedDocumentId: documentId, createdBy: actor.userId })
      .onConflictDoNothing();
    await recordAudit(tx, {
      workspaceId: src.doc.workspaceId,
      actorUserId: actor.userId,
      action: 'document.copied',
      targetType: 'document',
      targetId: id,
      metadata: { sourceDocumentId: documentId },
      ...meta,
    });
  });
  return { id };
}
