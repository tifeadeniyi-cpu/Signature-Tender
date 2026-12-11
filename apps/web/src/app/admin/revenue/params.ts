import type { Period } from '@st/core';

/** Applies the chart interval chosen on the page; daily only for ranges up to about 3 months. */
export function withBucket(p: Period, b: string | null | undefined): Period {
  if (b === 'week' || b === 'month') return { ...p, bucket: b };
  if (b === 'day' && p.to.getTime() - p.from.getTime() <= 92 * 86_400_000)
    return { ...p, bucket: 'day' };
  return p;
}
