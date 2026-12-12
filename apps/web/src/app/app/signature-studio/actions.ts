'use server';
import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import { AppError } from '@st/core';
import {
  createSavedStyle,
  duplicateSavedStyle,
  removeSavedStyle,
  renameSavedStyle,
  setDefaultSavedStyle,
  type savedStyleInput,
} from '@st/core/studio/server';
import type { z } from 'zod';
import { db } from '@/lib/db';
import { requireUser } from '@/lib/session';

export type StyleResult = { ok: true; id?: string } | { ok: false; message: string };

function fail(err: unknown): StyleResult {
  if (err instanceof AppError) return { ok: false, message: err.message };
  if (err instanceof ZodError)
    return { ok: false, message: err.issues[0]?.message ?? 'Check the style.' };
  console.error('Saved style action failed');
  return { ok: false, message: 'Something went wrong. Please try again.' };
}

async function run(fn: (userId: string) => Promise<string | void>): Promise<StyleResult> {
  try {
    const user = await requireUser();
    const id = await fn(user.id);
    revalidatePath('/app/signature-studio');
    return { ok: true, id: id ?? undefined };
  } catch (err) {
    return fail(err);
  }
}

export async function saveStyleAction(input: z.input<typeof savedStyleInput>) {
  return run(async (userId) => (await createSavedStyle(db(), { userId }, input)).id);
}
export async function renameStyleAction(id: string, name: string) {
  return run((userId) => renameSavedStyle(db(), { userId }, id, name));
}
export async function duplicateStyleAction(id: string) {
  return run(async (userId) => (await duplicateSavedStyle(db(), { userId }, id)).id);
}
export async function removeStyleAction(id: string) {
  return run((userId) => removeSavedStyle(db(), { userId }, id));
}
export async function defaultStyleAction(id: string | null) {
  return run((userId) => setDefaultSavedStyle(db(), { userId }, id));
}
