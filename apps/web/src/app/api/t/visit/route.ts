import { countryCode, deviceType, isSitePage, isTrafficSource, recordVisitDetail } from '@st/core';
import { db } from '@/lib/db';
import { acceptMeasurement, noContent } from '@/lib/measure-guard';

export const dynamic = 'force-dynamic';

/**
 * Counts one website visit: the page group it started on, a coarse source category, the country
 * (from the hosting provider's two-letter code) and a device type (desktop, mobile or tablet).
 */
export async function POST(req: Request) {
  const body = await acceptMeasurement(req, 20);
  if (body && isSitePage(body.page) && isTrafficSource(body.source)) {
    await recordVisitDetail(db(), {
      page: body.page,
      source: body.source,
      country: countryCode(req.headers.get('x-vercel-ip-country')),
      device: deviceType(req.headers.get('user-agent')),
    }).catch(() => undefined);
  }
  return noContent();
}
