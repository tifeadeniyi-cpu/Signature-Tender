'use server';
import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import {
  AppError,
  importPriceBook,
  readPriceBookXlsx,
  releasePrices,
  setMarketStatus,
  setWorkbookPrice,
  withdrawPrices,
  type MarketStatusValue,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export type PricingResult = { ok: boolean; message: string };

const fail = (err: unknown): PricingResult => {
  if (err instanceof ZodError)
    return { ok: false, message: err.issues[0]?.message ?? 'Check the form.' };
  if (err instanceof AppError) return { ok: false, message: err.message };
  throw err;
};

async function staff() {
  const { user } = await requireAdmin('settings.manage', 'pricing');
  return { userId: user.id };
}

export async function setPriceAction(input: {
  countryCode: string;
  productCode: string;
  amount: number;
  overage?: number | null;
  includedRequests?: number | null;
  reason: string;
  /** Release straight away instead of leaving a draft. */
  release?: boolean;
}): Promise<PricingResult> {
  const actor = await staff();
  const { release, ...price } = input;
  let id: string;
  try {
    id = (await setWorkbookPrice(db(), actor, price)).id;
  } catch (err) {
    return fail(err);
  }
  revalidatePath('/admin/pricing');
  if (!release) return { ok: true, message: 'Saved as a draft. Release it when you are ready.' };
  try {
    const r = await releasePrices(db(), actor, [id], { confirm: true });
    revalidatePath('/pricing');
    revalidatePath('/');
    const first = r.failed[0];
    if (first)
      return {
        ok: false,
        message: `Saved as a draft, but it could not be released: ${first.message}`,
      };
  } catch (err) {
    return fail(err);
  }
  return { ok: true, message: 'Price changed. New purchases use it now.' };
}

export async function releaseAction(ids: string[]): Promise<PricingResult> {
  const actor = await staff();
  try {
    const r = await releasePrices(db(), actor, ids, { confirm: true });
    revalidatePath('/admin/pricing');
    revalidatePath('/pricing');
    revalidatePath('/');
    const first = r.failed[0];
    return {
      ok: r.failed.length === 0,
      message:
        `${r.released} price${r.released === 1 ? '' : 's'} released.` +
        (first ? ` ${r.failed.length} not released: ${first.message}` : ''),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function withdrawAction(ids: string[]): Promise<PricingResult> {
  const actor = await staff();
  try {
    const n = await withdrawPrices(db(), actor, ids, 'Withdrawn in Founder Admin');
    revalidatePath('/admin/pricing');
    return { ok: true, message: `${n} pending change${n === 1 ? '' : 's'} withdrawn.` };
  } catch (err) {
    return fail(err);
  }
}

export async function marketStatusAction(
  codes: string[],
  status: MarketStatusValue,
  reason: string,
): Promise<PricingResult> {
  const actor = await staff();
  try {
    const r = await setMarketStatus(db(), actor, codes, status, reason);
    revalidatePath('/admin/pricing');
    revalidatePath('/pricing');
    const first = r.skipped[0];
    return {
      ok: r.skipped.length === 0,
      message:
        `${r.changed} market${r.changed === 1 ? '' : 's'} updated.` +
        (first ? ` ${r.skipped.length} skipped: ${first.message}` : ''),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function uploadWorkbookAction(_prev: unknown, form: FormData): Promise<PricingResult> {
  const actor = await staff();
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: 'Choose a .xlsx file.' };
  if (file.size > 5 * 1024 * 1024) return { ok: false, message: 'The file is larger than 5 MB.' };
  try {
    const data = Buffer.from(await file.arrayBuffer());
    const book = await readPriceBookXlsx(data, { roundUpToWhole: form.get('round') === 'on' });
    const s = await importPriceBook(
      db(),
      actor,
      { filename: file.name, sha256: createHash('sha256').update(data).digest('hex') },
      book,
    );
    revalidatePath('/admin/pricing');
    return {
      ok: true,
      message: `Imported as drafts: ${s.draftsCreated} new, ${s.draftsUpdated} updated, ${s.unchanged} unchanged, ${s.skippedPending} skipped because a change was already waiting. ${s.reviewRows} rows are marked for review. Nothing is live until you release it.`,
    };
  } catch (err) {
    if (err instanceof Error && !(err instanceof AppError) && !(err instanceof ZodError))
      return { ok: false, message: `The workbook could not be read: ${err.message}` };
    return fail(err);
  }
}
