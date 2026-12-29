'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  createFolder,
  deleteDraft,
  deleteFolder,
  moveToFolder,
  renameFolder,
  restoreDeletedDraft,
  setArchived,
  setStarred,
} from '@st/core';
import { db } from '@/lib/db';
import { requireUser, requireWorkspace, requestMeta } from '@/lib/session';

export interface BulkResult {
  ok: boolean;
  message: string;
  failed?: number;
}

const done = (message: string, failed = 0): BulkResult => {
  revalidatePath('/app/documents');
  return {
    ok: failed === 0,
    message: failed ? `${message} ${failed} could not be changed.` : message,
    failed,
  };
};

const fail = (err: unknown): BulkResult => ({
  ok: false,
  message: err instanceof AppError ? err.message : 'Something went wrong. Please try again.',
});

export async function starAction(ids: string[], starred: boolean): Promise<BulkResult> {
  const user = await requireUser();
  try {
    const r = await setStarred(db(), { userId: user.id }, ids, starred);
    return done(
      starred ? `Starred ${r.updated}.` : `Removed ${r.updated} from Starred.`,
      r.failed.length,
    );
  } catch (e) {
    return fail(e);
  }
}

export async function moveAction(ids: string[], folderId: string | null): Promise<BulkResult> {
  const user = await requireUser();
  try {
    const r = await moveToFolder(db(), { userId: user.id }, ids, folderId);
    return done(
      folderId ? `Moved ${r.updated} to the folder.` : `Removed ${r.updated} from folders.`,
      r.failed.length,
    );
  } catch (e) {
    return fail(e);
  }
}

/** Drafts go to Trash; sent and signed documents are archived instead (never deleted here). */
export async function trashAction(ids: string[]): Promise<BulkResult> {
  const user = await requireUser();
  const meta = await requestMeta();
  let ok = 0;
  let failed = 0;
  for (const id of ids.slice(0, 100)) {
    try {
      await deleteDraft(db(), { userId: user.id }, id, meta);
      ok++;
    } catch {
      failed++;
    }
  }
  return done(
    `Moved ${ok} draft${ok === 1 ? '' : 's'} to Trash. Sent and signed documents can only be archived.`,
    failed,
  );
}

export async function archiveManyAction(ids: string[], archived: boolean): Promise<BulkResult> {
  const user = await requireUser();
  const meta = await requestMeta();
  let ok = 0;
  let failed = 0;
  for (const id of ids.slice(0, 100)) {
    try {
      await setArchived(db(), { userId: user.id }, id, archived, meta);
      ok++;
    } catch {
      failed++;
    }
  }
  return done(archived ? `Archived ${ok}.` : `Restored ${ok} from Archived.`, failed);
}

export async function restoreAction(ids: string[]): Promise<BulkResult> {
  const user = await requireUser();
  const meta = await requestMeta();
  let ok = 0;
  let failed = 0;
  for (const id of ids.slice(0, 100)) {
    try {
      await restoreDeletedDraft(db(), { userId: user.id }, id, meta);
      ok++;
    } catch {
      failed++;
    }
  }
  return done(`Restored ${ok}.`, failed);
}

export async function createFolderAction(name: string): Promise<BulkResult & { id?: string }> {
  const ctx = await requireWorkspace();
  try {
    const f = await createFolder(db(), { userId: ctx.user.id }, ctx.membership.workspace.id, name);
    revalidatePath('/app/documents');
    return { ok: true, message: 'Folder created.', id: f.id };
  } catch (e) {
    return fail(e);
  }
}

export async function renameFolderAction(id: string, name: string): Promise<BulkResult> {
  const user = await requireUser();
  try {
    await renameFolder(db(), { userId: user.id }, id, name);
    return done('Folder renamed.');
  } catch (e) {
    return fail(e);
  }
}

export async function deleteFolderAction(id: string): Promise<BulkResult> {
  const user = await requireUser();
  try {
    await deleteFolder(db(), { userId: user.id }, id);
    return done('Folder deleted. Its documents are still in All Documents.');
  } catch (e) {
    return fail(e);
  }
}
