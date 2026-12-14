import { isClickPage, isClickTarget, recordClick } from '@st/core';
import { db } from '@/lib/db';
import { acceptMeasurement, noContent } from '@/lib/measure-guard';

export const dynamic = 'force-dynamic';

/** Counts one click: the page group and a short click code. */
export async function POST(req: Request) {
  const body = await acceptMeasurement(req, 60);
  if (body && isClickPage(body.page) && isClickTarget(body.target)) {
    await recordClick(db(), body.page, body.target).catch(() => undefined);
  }
  return noContent();
}
