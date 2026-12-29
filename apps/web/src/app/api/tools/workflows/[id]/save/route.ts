import { NextResponse } from 'next/server';
import { z } from 'zod';
import { saveWorkflowResult } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { documentSaveLimits, toolRunOptions, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({
  fileId: z.string().uuid().optional(),
  title: z.string().max(200).optional(),
  /** Open the existing Send for Signature wizard on the result. */
  forSigning: z.boolean().optional(),
});

/** Saves the current result as a new, unsigned document; `href` says where to go next. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    const input = body.parse(await req.json().catch(() => ({})));
    const res = await saveWorkflowResult(
      db(),
      storage(),
      actor,
      (await params).id,
      input,
      await documentSaveLimits(),
      await requestMeta(),
      toolRunOptions(),
    );
    return NextResponse.json(res, { status: res.created ? 201 : 200 });
  } catch (err) {
    return apiError(err);
  }
}
