import { cookies } from 'next/headers';
import {
  documentFileInfo,
  documentStates,
  getConfigValue,
  hasPermission,
  libraryNavCounts,
  listDeletedDrafts,
  listFolders,
  searchLibrary,
  toolOriginsForDocuments,
  TOOLS,
  toolAvailable,
  type LibraryQuery,
} from '@st/core';
import type { AppContext } from '@/lib/session';
import { db } from '@/lib/db';
import { toolFlags } from '@/lib/document-tools';
import { documentStatus } from '@/lib/app-v2';
import { LibraryClient, type LibraryDoc, type LibraryNav } from './library-client';

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const LIBRARY_VIEW_COOKIE = 'st_docs_v2_view';
const NAVS = ['all', 'recent', 'shared', 'starred', 'trash'] as const;
const STAGES = ['any', 'draft', 'awaiting', 'progress', 'completed'] as const;
const SERVICE: Record<string, string> = {
  merge: 'Merge PDF',
  split: 'Split PDF',
  organize: 'Organize Pages',
  compress: 'Compress PDF',
};

/**
 * Redesigned documents library (staging): folders, starred, shared, trash, stage tabs, search,
 * sort, list or grid, bulk actions and a preview panel. Everything comes from RLS-checked services.
 */
export async function LibraryV2({ ctx, sp }: { ctx: AppContext; sp: Params }) {
  const actor = { userId: ctx.user.id };
  const ws = ctx.membership.workspace.id;
  const perms = ctx.membership.permissions;
  const canCreate = hasPermission(perms, 'documents.create');
  const navRaw = one(sp.nav) ?? 'all';
  const nav = (NAVS as readonly string[]).includes(navRaw) ? (navRaw as LibraryNav) : 'all';
  const folder = one(sp.folder) ?? undefined;
  const stage = (STAGES as readonly string[]).includes(one(sp.stage) ?? '')
    ? one(sp.stage)!
    : 'any';
  const q = (one(sp.q) ?? '').slice(0, 200);
  const sort = one(sp.sort) ?? 'activity';
  const dir = one(sp.dir) === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(one(sp.page) ?? 1) || 1);
  const view =
    (one(sp.view) ?? (await cookies()).get(LIBRARY_VIEW_COOKIE)?.value) === 'grid'
      ? 'grid'
      : 'list';
  const pageSize = 10;

  const base: LibraryQuery = {
    tab: 'all',
    q,
    sort: (['activity', 'title', 'created'].includes(sort) ? sort : 'activity') as 'activity',
    dir,
    page,
    pageSize,
    ...(nav === 'recent' ? { range: '30d' as const } : {}),
    ...(nav === 'shared' ? { scope: 'shared' as const } : {}),
    ...(nav === 'starred' ? { starred: true } : {}),
    ...(folder ? { folder } : {}),
  };

  const [navCounts, folders, flags, maxMb] = await Promise.all([
    libraryNavCounts(db(), actor, ws).catch(() => null),
    listFolders(db(), actor, ws).catch(() => []),
    toolFlags().catch(() => ({}) as Record<string, boolean>),
    getConfigValue(db(), 'limits.max_upload_mb', 25).catch(() => 25),
  ]);

  let docs: LibraryDoc[] = [];
  let total = 0;
  let pages = 1;
  let loadError = false;
  const stageCounts: Record<string, number> = {};
  if (nav === 'trash') {
    const rows = await listDeletedDrafts(db(), actor, ws).catch(() => null);
    if (!rows) loadError = true;
    docs = (rows ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      service: 'Draft',
      status: { label: 'In Trash', tone: 'neutral' },
      updatedAt: r.deletedAt!.toISOString(),
      sizeBytes: null,
      pageCount: null,
      starred: false,
      folderId: null,
      requestId: null,
      canDownload: false,
      isDraft: true,
      archived: false,
      restorableUntil: r.restorableUntil.toISOString(),
    }));
    total = docs.length;
  } else {
    const [result, ...stageTotals] = await Promise.all([
      searchLibrary(db(), actor, ws, { ...base, stage: stage as 'any' }).catch(() => null),
      ...STAGES.map((s) =>
        searchLibrary(db(), actor, ws, { ...base, stage: s, page: 1, pageSize: 5 })
          .then((r) => r.counts.all)
          .catch(() => 0),
      ),
    ]);
    STAGES.forEach((s, i) => (stageCounts[s] = stageTotals[i] ?? 0));
    if (!result) loadError = true;
    const rows = result?.rows ?? [];
    total = result?.total ?? 0;
    pages = result?.pages ?? 1;
    const ids = rows.map((r) => r.id);
    const [info, states, origins] = await Promise.all([
      documentFileInfo(db(), actor, ids).catch(() => ({}) as Record<string, never>),
      documentStates(db(), actor, ids).catch(() => ({}) as Record<string, never>),
      toolOriginsForDocuments(db(), actor, ids).catch(() => ({}) as Record<string, string>),
    ]);
    docs = rows.map((r) => {
      const f = info[r.id] as { sizeBytes: number; pageCount: number } | undefined;
      const st = states[r.id] as { starred: boolean; folderId: string | null } | undefined;
      return {
        id: r.id,
        title: r.title,
        service: origins[r.id]
          ? (SERVICE[origins[r.id]!] ?? 'Document Tools')
          : r.requestStatus
            ? 'eSignature'
            : 'Upload',
        status:
          r.bucket === 'archived'
            ? { label: 'Archived', tone: 'neutral' }
            : documentStatus(r.status, r.requestStatus),
        updatedAt: r.lastActivity.toISOString(),
        sizeBytes: f?.sizeBytes ?? null,
        pageCount: f?.pageCount ?? r.pageCount,
        starred: st?.starred ?? false,
        folderId: st?.folderId ?? null,
        requestId: r.requestId,
        canDownload: r.canDownload,
        isDraft: !r.requestStatus,
        archived: r.bucket === 'archived',
        restorableUntil: null,
      };
    });
  }

  const avail = (slug: string) => {
    const t = TOOLS.find((x) => x.slug === slug);
    return Boolean(t && toolAvailable(t, flags));
  };

  return (
    <LibraryClient
      nav={nav}
      folder={folder ?? null}
      stage={stage}
      q={q}
      sort={sort}
      dir={dir}
      page={page}
      pages={pages}
      total={total}
      pageSize={pageSize}
      view={view}
      docs={docs}
      loadError={loadError}
      navCounts={navCounts}
      stageCounts={stageCounts}
      folders={folders}
      canCreate={canCreate}
      maxMb={maxMb}
      tools={{
        edit: avail('edit'),
        merge: avail('merge'),
        split: avail('split'),
        convert: avail('convert-to-pdf'),
        protect: avail('protect'),
        organize: avail('organize'),
        compress: avail('compress'),
      }}
      initialSelected={one(sp.selected) ?? null}
      initialDetails={one(sp.doc) ?? null}
    />
  );
}
