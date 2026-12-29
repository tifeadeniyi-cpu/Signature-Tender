import {
  csvCell,
  getWebsiteAnalytics,
  recordAdminExport,
  resolvePeriod,
  websiteCsv,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Website Analytics as CSV. Aggregates only, logged as admin.report_exported. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const { user } = await requireAdmin('analytics.view', 'website_analytics_export');
  const p = resolvePeriod(Object.fromEntries(url.searchParams));
  const actor = { userId: user.id };
  const rows = websiteCsv(await getWebsiteAnalytics(db(), actor, p));
  await recordAdminExport(db(), actor, 'website_analytics', p);
  const csv = rows.map((r) => r.map((v) => csvCell(v)).join(',')).join('\r\n');
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return new Response(`﻿${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="website-analytics-${day(p.from)}-to-${day(new Date(p.to.getTime() - 1))}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
