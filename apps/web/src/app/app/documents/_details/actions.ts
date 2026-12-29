'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  documentDetails,
  updateDocumentMeta,
  listDocumentNotes,
  addDocumentNote,
  updateDocumentNote,
  deleteDocumentNote,
  searchDocumentsToLink,
  linkDocuments,
  unlinkDocuments,
  createEditableCopy,
  listFolders,
  getConfigValue,
} from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { requireUser, requireWorkspace, requestMeta } from '@/lib/session';

export type DetailsResult<T = undefined> =
  { ok: true; data: T; message?: string } | { ok: false; message: string };

async function run<T>(fn: (actor: { userId: string }) => Promise<T>, message?: string) {
  const user = await requireUser();
  try {
    return { ok: true, data: await fn({ userId: user.id }), message } as DetailsResult<T>;
  } catch (err) {
    if (!(err instanceof AppError)) console.error('Document details action failed', err);
    const msg =
      err instanceof AppError
        ? err.message
        : err && typeof err === 'object' && 'issues' in err
          ? ((err as { issues: { message: string }[] }).issues[0]?.message ?? 'Check the form.')
          : 'Something went wrong. Please try again.';
    return { ok: false, message: msg } as DetailsResult<T>;
  }
}
const refresh = () => {
  revalidatePath('/app/documents');
  revalidatePath('/app');
};

export async function documentDetailsAction(id: string) {
  return run((actor) => documentDetails(db(), actor, id));
}

export async function updateDocumentMetaAction(
  id: string,
  input: { title: string; description: string; documentType: string },
) {
  const meta = await requestMeta();
  const res = await run(
    (actor) => updateDocumentMeta(db(), actor, id, input, meta),
    'Details saved. The PDF itself was not changed.',
  );
  refresh();
  return res;
}

export async function documentNotesAction(id: string) {
  return run((actor) => listDocumentNotes(db(), actor, id));
}
export async function addDocumentNoteAction(id: string, body: string) {
  return run(async (actor) => (await addDocumentNote(db(), actor, id, body)).id, 'Note added.');
}
export async function updateDocumentNoteAction(noteId: string, body: string) {
  return run((actor) => updateDocumentNote(db(), actor, noteId, body), 'Note saved.');
}
export async function deleteDocumentNoteAction(noteId: string) {
  return run((actor) => deleteDocumentNote(db(), actor, noteId), 'Note deleted.');
}

export async function searchLinkableAction(id: string, term: string) {
  return run((actor) => searchDocumentsToLink(db(), actor, id, term));
}
export async function linkDocumentAction(id: string, relatedId: string) {
  return run((actor) => linkDocuments(db(), actor, id, relatedId), 'Documents linked.');
}
export async function unlinkDocumentAction(linkId: string) {
  return run(
    (actor) => unlinkDocuments(db(), actor, linkId),
    'Link removed. Both documents are unchanged.',
  );
}

/** New unsigned draft from the uploaded file; the original and its signatures stay untouched. */
export async function editableCopyAction(id: string) {
  const meta = await requestMeta();
  const [mb, pages] = await Promise.all([
    getConfigValue(db(), 'limits.max_upload_mb', 25),
    getConfigValue(db(), 'limits.max_pages', 200),
  ]);
  const res = await run(
    (actor) =>
      createEditableCopy(
        db(),
        storage(),
        actor,
        id,
        { maxBytes: Number(mb) * 1024 * 1024, maxPages: Number(pages) },
        meta,
      ),
    'Editable copy created. The original is unchanged.',
  );
  refresh();
  return res;
}

export async function documentFoldersAction() {
  const { membership } = await requireWorkspace();
  return run((actor) => listFolders(db(), actor, membership.workspace.id));
}
