'use server';
import { snoozeSecurityPrompt } from '@st/core';
import { db } from '@/lib/db';
import { requireUser } from '@/lib/session';

/** "Remind me later" on the "Protect your account" prompt. */
export async function remindMeLater(): Promise<void> {
  const user = await requireUser();
  await snoozeSecurityPrompt(db(), user.id);
}
