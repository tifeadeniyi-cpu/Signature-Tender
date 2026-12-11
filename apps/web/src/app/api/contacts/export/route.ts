import { exportContactsCsv, listContactsV2 } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { requireWorkspace, requestMeta } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Downloads the contacts the viewer can see as CSV. Cells are escaped against formula injection. */
export async function GET(req: Request) {
  try {
    const { user, membership } = await requireWorkspace();
    const actor = { userId: user.id };
    const ws = membership.workspace.id;
    const sp = new URL(req.url).searchParams;
    // Optional scope: selected ids, or the current filter (group, tag, search...). Without one,
    // every contact the viewer can see is exported.
    let ids: string[] | undefined = sp.get('ids')?.split(',').filter(Boolean).slice(0, 5000);
    const filter = ['q', 'group', 'tag', 'org', 'type', 'view'].some((k) => sp.get(k));
    if (!ids && filter) {
      ids = [];
      for (let page = 1; page <= 50; page++) {
        const r = await listContactsV2(db(), actor, ws, {
          q: sp.get('q') ?? '',
          group: sp.get('group') ?? '',
          tag: sp.get('tag') ?? '',
          org: sp.get('org') ?? '',
          type: sp.get('type') ?? '',
          view: (sp.get('view') as 'all') ?? 'all',
          page,
          size: 100,
        });
        ids.push(...r.rows.map((x) => x.id));
        if (page >= r.pages) break;
      }
    }
    const csv = await exportContactsCsv(db(), actor, ws, await requestMeta(), ids);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
