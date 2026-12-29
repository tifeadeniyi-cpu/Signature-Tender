'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  createCreditRateDraft,
  getCreditSettings,
  publishCreditRate,
  saveCreditSettings,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

type State = { ok: boolean; message: string } | null;

function failed(err: unknown): State {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof Error && err.name === 'ZodError')
    return { ok: false, message: 'Please check the values you entered.' };
  if (err instanceof Error && /platform admin/.test(err.message))
    return { ok: false, message: 'Founder Admin access is required.' };
  throw err;
}

const ints = (v: FormDataEntryValue | null) =>
  String(v ?? '')
    .split(/[,\s]+/)
    .map((x) => Number(x.replace(/[^0-9]/g, '')))
    .filter((n) => Number.isInteger(n) && n > 0);

export async function createRateDraftAction(_p: State, form: FormData): Promise<State> {
  const { user } = await requireAdmin('settings.manage', 'credits');
  try {
    await createCreditRateDraft(
      db(),
      { userId: user.id },
      {
        currency: String(form.get('currency')) as 'USD',
        per100Minor: Math.round(Number(form.get('perCredit')) * 100) * 100,
        minCredits: Number(form.get('minCredits')),
        maxCredits: Number(form.get('maxCredits')),
        packages: ints(form.get('packages')),
        allowCustom: form.get('allowCustom') === 'on',
        note: String(form.get('note') ?? ''),
      },
    );
    revalidatePath('/admin/document-credits');
    return { ok: true, message: 'Draft saved. It changes nothing until you publish it.' };
  } catch (err) {
    return failed(err);
  }
}

export async function publishRateAction(id: string, _p: State): Promise<State> {
  const { user } = await requireAdmin('settings.manage', 'credits');
  try {
    await publishCreditRate(db(), { userId: user.id }, id);
    revalidatePath('/admin/document-credits');
    return {
      ok: true,
      message: 'Published. New purchases use this rate; past payments keep theirs.',
    };
  } catch (err) {
    return failed(err);
  }
}

export async function saveCreditSettingsAction(_p: State, form: FormData): Promise<State> {
  const { user } = await requireAdmin('settings.manage', 'credits');
  try {
    const current = await getCreditSettings(db());
    const serviceCosts = current.serviceCosts.map((c) => ({
      ...c,
      credits: Number(form.get(`cost_${c.service}`)) || c.credits,
      status: (form.get(`approved_${c.service}`) === 'on' ? 'approved' : 'proposed') as
        'approved' | 'proposed',
    }));
    const planAllowances: Record<string, number> = {};
    for (const [k, v] of form.entries())
      if (k.startsWith('allow_') && String(v).trim() !== '')
        planAllowances[k.slice(6)] = Number(String(v).replace(/[^0-9]/g, ''));
    await saveCreditSettings(
      db(),
      { userId: user.id },
      {
        serviceCosts,
        planAllowances,
        redemptionOrder: String(form.get('order') ?? 'subscription,promotional,purchased')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      },
    );
    revalidatePath('/admin/document-credits');
    return { ok: true, message: 'Settings saved and audited.' };
  } catch (err) {
    return failed(err);
  }
}
