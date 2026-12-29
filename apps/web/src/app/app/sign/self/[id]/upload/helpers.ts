'use server';
import { flagSelfSignReplacement as flag } from '@st/core';
import { db } from '@/lib/db';
import { requireWorkspace } from '@/lib/session';
import { selfSignPriceLabel } from '@/lib/self-sign';

export async function flagSelfSignReplacement(documentId: string) {
  const { user } = await requireWorkspace();
  await flag(db(), { userId: user.id }, documentId);
}

export async function selfSignPriceLabelSafe() {
  return `${await selfSignPriceLabel()} per document, or Document Credits where enabled. You see the cost before you sign.`;
}
