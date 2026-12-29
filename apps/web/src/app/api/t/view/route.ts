import { isSitePage, recordPageView } from '@st/core';
import { db } from '@/lib/db';
import { acceptMeasurement, noContent, visitorKey } from '@/lib/measure-guard';

export const dynamic = 'force-dynamic';

/** Counts one page view (page group only) and the visitor once per day. */
export async function POST(req: Request) {
  const body = await acceptMeasurement(req, 60);
  if (body && isSitePage(body.page)) {
    await recordPageView(db(), body.page, await visitorKey(req)).catch(() => undefined);
  }
  return noContent();
}
