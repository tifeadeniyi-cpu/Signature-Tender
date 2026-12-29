import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { previewDraftReplacement, replaceDraftSource, getConfigValue, AppError } from '@st/core';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { receiveUpload } from '@/lib/uploads';
import { requestMeta } from '@/lib/session';

export const dynamic = 'force-dynamic';

/**
 * Replace the PDF of an unsent draft. `mode=preview` reports what would change and stores
 * nothing; `mode=confirm` stores it as a new version (the old file is kept) and flags every
 * field for review. Sent or completed documents are refused.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const session = await auth().api.getSession({ headers: await headers() });
    if (!session) throw new AppError('unauthenticated', 'Sign in to continue');
    const actor = { userId: session.user.id };
    const maxMb = await getConfigValue(db(), 'limits.max_upload_mb', 25);
    const maxPages = await getConfigValue(db(), 'limits.max_pages', 200);
    const upload = await receiveUpload(req, session.user.id, maxMb);
    const limits = { maxBytes: maxMb * 1024 * 1024, maxPages };
    if (upload.field('mode') === 'confirm') {
      const impact = await replaceDraftSource(
        db(),
        storage(),
        actor,
        id,
        upload.filename,
        upload.bytes,
        limits,
        await requestMeta(),
      );
      revalidatePath(`/app/documents/${id}`, 'layout');
      return NextResponse.json({ impact, replaced: true });
    }
    const impact = await previewDraftReplacement(
      db(),
      storage(),
      actor,
      id,
      upload.filename,
      upload.bytes,
      limits,
    );
    return NextResponse.json({ impact, replaced: false });
  } catch (err) {
    return apiError(err);
  }
}
