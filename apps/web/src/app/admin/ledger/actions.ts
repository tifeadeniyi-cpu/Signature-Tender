'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AppError, addServiceCost, ledgerSavedViews, setLedgerThresholds } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { isFreshSignIn } from '../revenue/fresh';

export type LedgerActionResult = { ok: boolean; message: string } | null;

function friendly(err: unknown, fallback: string): LedgerActionResult {
  if (err instanceof AppError) return { ok: false, message: err.message };
  console.error(fallback, err);
  return { ok: false, message: fallback };
}

/** Saves the current filters under a name (each staff member's own list). */
export async function saveViewAction(form: FormData) {
  const { user } = await requireAdmin('revenue.view', 'ledger_views');
  const params: Record<string, string> = {};
  try {
    const q = new URLSearchParams(String(form.get('params') ?? ''));
    for (const [k, v] of q) params[k] = v;
    await ledgerSavedViews(db(), { userId: user.id }, 'save', { name: String(form.get('name') ?? ''), params });
  } catch (err) {
    if (!(err instanceof AppError)) console.error('Saving a ledger view failed', err);
  }
  redirect(`/admin/ledger?${new URLSearchParams(params)}`);
}

export async function deleteViewAction(form: FormData) {
  const { user } = await requireAdmin('revenue.view', 'ledger_views');
  await ledgerSavedViews(db(), { userId: user.id }, 'delete', { id: String(form.get('id') ?? '') }).catch(() => undefined);
  revalidatePath('/admin/ledger');
}

const NOT_FRESH: LedgerActionResult = {
  ok: false,
  message: 'Settings changes need a sign-in within the last 15 minutes. Sign out and in again, then repeat this.',
};

export async function addCostAction(_prev: LedgerActionResult, form: FormData): Promise<LedgerActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'ledger_costs');
  if (!(await isFreshSignIn())) return NOT_FRESH;
  try {
    await addServiceCost(db(), { userId: user.id }, {
      service: String(form.get('service') ?? ''),
      unit: String(form.get('unit') ?? ''),
      usd: String(form.get('usd') ?? ''),
      basis: String(form.get('basis') ?? ''),
      from: String(form.get('from') ?? '') || undefined,
      note: String(form.get('note') ?? ''),
    });
    revalidatePath('/admin/ledger/settings');
    return { ok: true, message: 'Cost recorded. Earlier figures stay in the history.' };
  } catch (err) {
    return friendly(err, 'The cost could not be saved.');
  }
}

export async function thresholdsAction(_prev: LedgerActionResult, form: FormData): Promise<LedgerActionResult> {
  const { user } = await requireAdmin('revenue.manage', 'ledger_thresholds');
  if (!(await isFreshSignIn())) return NOT_FRESH;
  const keys = ['large_purchase_usd', 'daily_volume_multiple', 'repeated_failures', 'refund_rate_pct', 'promo_credits_per_day', 'adjustment_credits', 'unit_cost_usd'] as const;
  const values: Record<string, string | boolean> = { negative_margin: form.get('negative_margin') === 'on' };
  for (const k of keys) values[k] = String(form.get(k) ?? '');
  try {
    await setLedgerThresholds(db(), { userId: user.id }, values, String(form.get('reason') ?? ''));
    revalidatePath('/admin/ledger/settings');
    return { ok: true, message: 'Alert thresholds saved. The next reconciliation uses them.' };
  } catch (err) {
    return friendly(err, 'The thresholds could not be saved.');
  }
}
