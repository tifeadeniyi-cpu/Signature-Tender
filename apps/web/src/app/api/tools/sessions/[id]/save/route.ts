import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getConfigValue, saveToolOutputAsDocument } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({
  title: z.string().max(200).optional(),
  documentType: z.string().max(40).optional(),
  part: z.number().int().min(0).optional(),
});

/**
 * Saves the result as a new, unsigned document. The response says where to go next: the
 * document, or the signing wizard for "Send for Signature".
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const input = body.parse(await req.json().catch(() => ({})));
    const maxMb = await getConfigValue(db(), 'limits.max_upload_mb', 25);
    const maxPages = await getConfigValue(db(), 'limits.max_pages', 200);
    const res = await saveToolOutputAsDocument(
      db(),
      storage(),
      actor,
      session.id,
      input,
      { maxBytes: maxMb * 1024 * 1024, maxPages },
      await requestMeta(),
    );
    return NextResponse.json(res, { status: res.created ? 201 : 200 });
  } catch (err) {
    return apiError(err);
  }
}
