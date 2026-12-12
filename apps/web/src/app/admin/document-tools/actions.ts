'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  getProviderSettings,
  getToolsAdmin,
  saveProviderSettings,
  saveToolsAdmin,
  testProviderConnection,
  TOOLS,
} from '@st/core';
import { db } from '@/lib/db';
import { providerEnv } from '@/lib/env';
import { requireAdmin } from '@/lib/session';

type State = { ok: boolean; message: string } | null;

function failed(err: unknown): State {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof Error && /platform admin/.test(err.message))
    return { ok: false, message: 'Founder Admin access is required.' };
  throw err;
}
const num = (v: FormDataEntryValue | null) => Number(String(v ?? '').replace(/[^0-9.]/g, '')) || 0;
const usdToMicros = (v: FormDataEntryValue | null) => Math.round(num(v) * 1_000_000);

export async function saveToolsAdminAction(_p: State, form: FormData): Promise<State> {
  const { user } = await requireAdmin('settings.manage', 'document-tools');
  try {
    const cur = await getToolsAdmin(db());
    const oneTimeCents: Record<string, number> = {};
    const disabled: string[] = [];
    for (const t of TOOLS) {
      if (!t.workspace) continue;
      if (form.get(`enabled:${t.slug}`) !== 'on') disabled.push(t.slug);
      const raw = String(form.get(`once:${t.slug}`) ?? '').trim();
      if (raw) {
        const cents = Math.round(num(raw) * 100);
        if (cents < 50)
          return { ok: false, message: `${t.name}: one-time price must be at least $0.50.` };
        oneTimeCents[t.slug] = cents;
      }
    }
    await saveToolsAdmin(
      db(),
      { userId: user.id },
      {
        disabled,
        oneTimeCents,
        pageSurcharge: {
          includedPages: num(form.get('includedPages')) || cur.pageSurcharge.includedPages,
          perBlock: num(form.get('perBlock')),
          blockPages: num(form.get('blockPages')) || cur.pageSurcharge.blockPages,
        },
      },
    );
    revalidatePath('/admin/document-tools');
    return { ok: true, message: 'Saved. Changes apply to new runs immediately.' };
  } catch (err) {
    return failed(err);
  }
}

export async function saveProviderSettingsAction(_p: State, form: FormData): Promise<State> {
  const { user } = await requireAdmin('settings.manage', 'document-tools');
  try {
    const cur = await getProviderSettings(db());
    await saveProviderSettings(
      db(),
      { userId: user.id },
      {
        adobe: {
          ...cur.adobe,
          enabled: form.get('adobe.enabled') === 'on',
          monthlyTransactionLimit: num(form.get('adobe.monthlyTransactionLimit')),
          costPerTransactionMicros: usdToMicros(form.get('adobe.costPerTransaction')),
          dailySpendLimitMicros: usdToMicros(form.get('adobe.daily')),
          monthlySpendLimitMicros: usdToMicros(form.get('adobe.monthly')),
          hardLimit: form.get('adobe.hardLimit') === 'on',
        },
        openai: {
          ...cur.openai,
          enabled: form.get('openai.enabled') === 'on',
          model: String(form.get('openai.model') ?? '').trim() || cur.openai.model,
          inputPerMillionMicros: usdToMicros(form.get('openai.inputPerMillion')),
          outputPerMillionMicros: usdToMicros(form.get('openai.outputPerMillion')),
          dailySpendLimitMicros: usdToMicros(form.get('openai.daily')),
          monthlySpendLimitMicros: usdToMicros(form.get('openai.monthly')),
          maxInputChars: num(form.get('openai.maxInputChars')) || cur.openai.maxInputChars,
          maxOutputTokens: num(form.get('openai.maxOutputTokens')) || cur.openai.maxOutputTokens,
          hardLimit: form.get('openai.hardLimit') === 'on',
        },
      },
    );
    revalidatePath('/admin/document-tools');
    return { ok: true, message: 'Provider settings saved.' };
  } catch (err) {
    return failed(err);
  }
}

export async function testProviderAction(provider: 'adobe' | 'openai', _p: State): Promise<State> {
  await requireAdmin('settings.manage', 'document-tools');
  const r = await testProviderConnection(provider, providerEnv());
  return { ok: r.ok, message: r.message };
}
