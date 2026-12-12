'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  approvePlanAllowances,
  approveSigningRewards,
  createCreditRateDraft,
  createServicePriceDraft,
  discardServicePriceDraft,
  previewServicePriceDraft,
  publishCreditRate,
  publishServicePrices,
  updateServicePriceDraft,
  saveTaxSettings,
} from '@st/core';
import { stripeTaxStatus } from '@/lib/stripe-tax';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export type State = { ok: boolean; message: string; preview?: unknown } | null;

async function admin() {
  const { user } = await requireAdmin('settings.manage', 'pricing-markets');
  return { userId: user.id };
}
function failed(err: unknown): State {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof Error && /platform admin|Founder Admin/.test(err.message))
    return { ok: false, message: 'Founder Admin access is required.' };
  if (err instanceof Error && /effective date cannot be in the past/.test(err.message))
    return { ok: false, message: 'The effective date cannot be in the past.' };
  throw err;
}
const done = (message: string): State => {
  revalidatePath('/admin/pricing-markets');
  return { ok: true, message };
};
const money = (v: FormDataEntryValue | null) => {
  const t = String(v ?? '').replace(/[^0-9.]/g, '');
  return t ? Math.round(Number(t) * 100) : NaN;
};
const int = (v: FormDataEntryValue | null) => Number(String(v ?? '').replace(/[^0-9]/g, '') || NaN);
const when = (v: FormDataEntryValue | null) => {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** A new rate version (conversion rate, presets, limits) for one currency, saved as a draft. */
export async function saveRateDraftAction(_p: State, form: FormData): Promise<State> {
  const actor = await admin();
  try {
    // Priced per 100 credits, so currencies with fractional cents per credit (GBP 0.75p) are exact.
    const per100 = money(form.get('pricePer100'));
    const presets = String(form.get('presets') ?? '')
      .split(/[\s,]+/)
      .map((x) => money(x))
      .filter((x) => Number.isFinite(x) && x > 0);
    if (!Number.isFinite(per100) || per100 <= 0)
      return { ok: false, message: 'Enter the price of 100 credits.' };
    const toCredits = (minor: number) => (minor * 100) / per100;
    if (presets.some((p) => !Number.isInteger(toCredits(p))))
      return { ok: false, message: 'Each preset amount must buy a whole number of credits.' };
    const min = money(form.get('minimum'));
    const max = money(form.get('maximum'));
    const review = money(form.get('reviewAbove'));
    await createCreditRateDraft(db(), actor, {
      currency: String(form.get('currency')) as 'USD',
      per100Minor: per100,
      minCredits: Math.ceil(toCredits(min)),
      maxCredits: Math.floor(toCredits(max)),
      packages: presets.map(toCredits),
      allowCustom: form.get('allowCustom') === 'on',
      reviewAboveCredits:
        Number.isFinite(review) && review > 0 ? Math.floor(toCredits(review)) : null,
      note: String(form.get('note') ?? ''),
    });
    return done('Draft saved. Publish it to make it the price customers see.');
  } catch (err) {
    return failed(err);
  }
}

export async function publishRateAction(id: string, _p: State, form: FormData): Promise<State> {
  const actor = await admin();
  try {
    const eff = when(form.get('effectiveAt'));
    await publishCreditRate(db(), actor, id, eff);
    return done(
      eff
        ? `Scheduled for ${eff.toISOString().slice(0, 16).replace('T', ' ')} UTC.`
        : 'Published. New purchases use it now.',
    );
  } catch (err) {
    return failed(err);
  }
}

export async function startServiceDraftAction(_p: State): Promise<State> {
  const actor = await admin();
  try {
    await createServicePriceDraft(db(), actor, { note: 'Draft' });
    return done('Draft started from the prices in force.');
  } catch (err) {
    return failed(err);
  }
}

export async function saveServiceDraftAction(
  id: string,
  _p: State,
  form: FormData,
): Promise<State> {
  const actor = await admin();
  try {
    const prices = JSON.parse(String(form.get('prices') ?? '[]')) as unknown;
    const usdMin = money(form.get('minChargeUSD'));
    await updateServicePriceDraft(db(), actor, id, {
      prices,
      minChargeMinor: { USD: Number.isFinite(usdMin) ? usdMin : 100 },
      note: String(form.get('note') ?? ''),
    });
    const preview = await previewServicePriceDraft(db(), actor, id);
    revalidatePath('/admin/pricing-markets');
    return {
      ok: true,
      message: 'Draft saved. Nothing changes for customers until you publish.',
      preview,
    };
  } catch (err) {
    return failed(err);
  }
}

export async function previewServiceDraftAction(id: string, _p: State): Promise<State> {
  const actor = await admin();
  try {
    const preview = await previewServicePriceDraft(db(), actor, id);
    return { ok: true, message: 'Preview ready.', preview };
  } catch (err) {
    return failed(err);
  }
}

export async function publishServiceDraftAction(
  id: string,
  _p: State,
  form: FormData,
): Promise<State> {
  const actor = await admin();
  try {
    const eff = when(form.get('effectiveAt'));
    await publishServicePrices(db(), actor, id, eff);
    return done(
      eff
        ? `Service prices scheduled for ${eff.toISOString().slice(0, 16).replace('T', ' ')} UTC.`
        : 'Service prices published. Quotes use them now.',
    );
  } catch (err) {
    return failed(err);
  }
}

export async function discardServiceDraftAction(id: string, _p: State): Promise<State> {
  const actor = await admin();
  try {
    await discardServicePriceDraft(db(), actor, id);
    return done('Draft discarded. It stays in the history.');
  } catch (err) {
    return failed(err);
  }
}

export async function approveAllowancesAction(_p: State, form: FormData): Promise<State> {
  const actor = await admin();
  try {
    const allowances: Record<string, number> = {};
    for (const [k, v] of form.entries())
      if (k.startsWith('plan:')) {
        const n = int(v);
        if (Number.isFinite(n)) allowances[k.slice(5)] = n;
      }
    await approvePlanAllowances(db(), actor, allowances);
    return done(
      'Plan credits approved for the current credit rate. They are granted from each next paid invoice.',
    );
  } catch (err) {
    return failed(err);
  }
}

export async function approveRewardsAction(approve: boolean, _p: State): Promise<State> {
  const actor = await admin();
  try {
    await approveSigningRewards(db(), actor, approve);
    return done(
      approve
        ? 'Signing rewards approved at the current rate. New completions earn rewards.'
        : 'Approval withdrawn. No new rewards are issued.',
    );
  } catch (err) {
    return failed(err);
  }
}

/** Switches Stripe Tax at checkout on or off; on only when Stripe says tax settings are active. */
export async function saveTaxAction(_p: State, form: FormData): Promise<State> {
  const actor = await admin();
  try {
    const enabled = form.get('enabled') === 'on';
    if (enabled) {
      const status = await stripeTaxStatus();
      if (status.status !== 'active')
        return {
          ok: false,
          message:
            'Stripe Tax is not active on this Stripe account yet. Finish the steps listed above first.',
        };
    }
    await saveTaxSettings(db(), actor, {
      enabled,
      productTaxCode: String(form.get('productTaxCode') ?? 'txcd_10000000').trim(),
      inclusiveCurrencies: String(form.get('inclusiveCurrencies') ?? '')
        .split(/[\s,]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{3}$/.test(c)),
      collectTaxIds: form.get('collectTaxIds') === 'on',
    });
    return done(enabled ? 'Tax is now calculated at checkout.' : 'Tax at checkout is off.');
  } catch (err) {
    if (err instanceof Error && err.name === 'ZodError')
      return { ok: false, message: 'The tax code must look like txcd_10000000.' };
    return failed(err);
  }
}
