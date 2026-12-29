import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from './errors';
import { getMembership } from './workspaces';

const uuid = z.string().uuid();
const folderName = z
  .string()
  .trim()
  .min(1, 'Enter a folder name.')
  .max(80, 'Use at most 80 characters.')
  .refine((s) => !/[\u0000-\u001f]/.test(s), 'That name has characters that are not allowed.');

/** This person's folders in a workspace, with how many documents they hold (not nested). */
export async function listFolders(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    const rows = (await tx.execute(sql`
      select f.id, f.name,
        (select count(*)::int from document_user_state s join documents d on d.id = s.document_id
          where s.folder_id = f.id and s.user_id = ${actor.userId} and d.deleted_at is null) as count
      from document_folders f
      where f.workspace_id = ${workspaceId}::uuid and f.owner_user_id = ${actor.userId}
      order by lower(f.name)
    `)) as unknown as { id: string; name: string; count: number }[];
    return rows;
  });
}

export async function createFolder(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  name: string,
) {
  const n = folderName.parse(name);
  await getMembership(db, actor, workspaceId);
  return withActor(db, actor, async (tx) => {
    const existing = await tx
      .select({ id: schema.documentFolders.id })
      .from(schema.documentFolders)
      .where(
        and(
          eq(schema.documentFolders.workspaceId, workspaceId),
          eq(schema.documentFolders.ownerUserId, actor.userId),
          sql`lower(${schema.documentFolders.name}) = lower(${n})`,
        ),
      );
    if (existing.length)
      throw new AppError('conflict', 'You already have a folder with that name.');
    const [row] = await tx
      .insert(schema.documentFolders)
      .values({ workspaceId, ownerUserId: actor.userId, name: n })
      .returning();
    return row!;
  });
}

export async function renameFolder(
  db: Database,
  actor: ActorContext,
  folderId: string,
  name: string,
) {
  const n = folderName.parse(name);
  if (!uuid.safeParse(folderId).success) throw new AppError('not_found', 'Folder not found');
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentFolders)
      .set({ name: n, updatedAt: new Date() })
      .where(eq(schema.documentFolders.id, folderId))
      .returning(),
  );
  if (!row) throw new AppError('not_found', 'Folder not found');
  return row;
}

/** Deletes a folder. Its documents are kept and simply leave the folder. */
export async function deleteFolder(db: Database, actor: ActorContext, folderId: string) {
  if (!uuid.safeParse(folderId).success) throw new AppError('not_found', 'Folder not found');
  const res = await withActor(db, actor, async (tx) => {
    await tx
      .update(schema.documentUserState)
      .set({ folderId: null, updatedAt: new Date() })
      .where(
        and(
          eq(schema.documentUserState.userId, actor.userId),
          eq(schema.documentUserState.folderId, folderId),
        ),
      );
    return tx
      .delete(schema.documentFolders)
      .where(eq(schema.documentFolders.id, folderId))
      .returning({ id: schema.documentFolders.id });
  });
  if (!res.length) throw new AppError('not_found', 'Folder not found');
}

async function upsertState(
  db: Database,
  actor: ActorContext,
  documentIds: string[],
  patch: { starred?: boolean; folderId?: string | null; lastViewedAt?: Date },
) {
  const ids = [...new Set(documentIds)].filter((id) => uuid.safeParse(id).success).slice(0, 200);
  if (!ids.length) throw new AppError('invalid', 'Select at least one document.');
  const results: { id: string; ok: boolean }[] = [];
  for (const id of ids) {
    try {
      await withActor(db, actor, (tx) =>
        tx
          .insert(schema.documentUserState)
          .values({
            userId: actor.userId,
            documentId: id,
            starred: patch.starred ?? false,
            folderId: patch.folderId ?? null,
            lastViewedAt: patch.lastViewedAt ?? null,
          })
          .onConflictDoUpdate({
            target: [schema.documentUserState.userId, schema.documentUserState.documentId],
            set: {
              ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
              ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
              ...(patch.lastViewedAt ? { lastViewedAt: patch.lastViewedAt } : {}),
              updatedAt: new Date(),
            },
          }),
      );
      results.push({ id, ok: true });
    } catch {
      // Not visible to this person (or the folder is not theirs): reported, never silent.
      results.push({ id, ok: false });
    }
  }
  return {
    updated: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).map((r) => r.id),
  };
}

/** Stars or unstars documents for this person only. */
export function setStarred(
  db: Database,
  actor: ActorContext,
  documentIds: string[],
  starred: boolean,
) {
  return upsertState(db, actor, documentIds, { starred });
}

/** Moves documents into one of this person's folders, or out of folders (null). */
export async function moveToFolder(
  db: Database,
  actor: ActorContext,
  documentIds: string[],
  folderId: string | null,
) {
  if (folderId && !uuid.safeParse(folderId).success)
    throw new AppError('not_found', 'Folder not found');
  return upsertState(db, actor, documentIds, { folderId });
}

export function markViewed(db: Database, actor: ActorContext, documentId: string) {
  return upsertState(db, actor, [documentId], { lastViewedAt: new Date() }).catch(() => null);
}

/** Starred flag and folder for each of these documents, for this person. */
export async function documentStates(db: Database, actor: ActorContext, documentIds: string[]) {
  if (!documentIds.length)
    return {} as Record<string, { starred: boolean; folderId: string | null }>;
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentUserState)
      .where(
        and(
          eq(schema.documentUserState.userId, actor.userId),
          inArray(schema.documentUserState.documentId, documentIds),
        ),
      ),
  );
  return Object.fromEntries(
    rows.map((r) => [r.documentId, { starred: r.starred, folderId: r.folderId }]),
  );
}

/** Counts for the library's navigation: starred, shared with me, recently active. */
export async function libraryNavCounts(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    const [r] = (await tx.execute(sql`
      select
        count(*) filter (where d.archived_at is null)::int as all,
        count(*) filter (where d.archived_at is null and d.updated_at >= now() - interval '30 days')::int as recent,
        count(*) filter (where d.archived_at is null and d.created_by <> ${actor.userId})::int as shared,
        count(*) filter (where exists (select 1 from document_user_state s where s.document_id = d.id
          and s.user_id = ${actor.userId} and s.starred))::int as starred
      from documents d where d.workspace_id = ${workspaceId}::uuid and d.deleted_at is null
    `)) as unknown as { all: number; recent: number; shared: number; starred: number }[];
    return r ?? { all: 0, recent: 0, shared: 0, starred: 0 };
  });
}
