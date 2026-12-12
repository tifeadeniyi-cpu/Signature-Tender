import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { replaceTemplateSource, getConfigValue, AppError } from '@st/core';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { receiveUpload } from '@/lib/uploads';
import { requestMeta } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Replace the PDF on a template's draft version: mode=preview reports the impact only. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const session = await auth().api.getSession({ headers: await headers() });
    if (!session) throw new AppError('unauthenticated', 'Sign in to continue');
    const maxMb = await getConfigValue(db(), 'limits.max_upload_mb', 25);
    const maxPages = await getConfigValue(db(), 'limits.max_pages', 200);
    const upload = await receiveUpload(req, session.user.id, maxMb);
    const confirm = upload.field('mode') === 'confirm';
    const impact = await replaceTemplateSource(
      db(),
      storage(),
      { userId: session.user.id },
      id,
      upload.filename,
      upload.bytes,
      { maxBytes: maxMb * 1024 * 1024, maxPages },
      { confirm },
      await requestMeta(),
    );
    if (confirm) revalidatePath(`/app/templates/${id}`, 'layout');
    return NextResponse.json({ impact, replaced: confirm });
  } catch (err) {
    return apiError(err);
  }
}
