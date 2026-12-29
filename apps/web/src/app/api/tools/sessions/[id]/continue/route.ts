import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AppError, continueWithTool, findTool, getToolsAdmin, toolAvailable } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { sessionView, toolSessionContext, toolUploadLimits } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({
  tool: z.string().min(1).max(64),
  part: z.number().int().min(0).optional(),
});

/** Opens another tool on this result, without uploading again. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session, flags } = await toolSessionContext((await params).id);
    const input = body.parse(await req.json().catch(() => ({})));
    const def = findTool(input.tool);
    const admin = await getToolsAdmin(db());
    if (!def || !toolAvailable(def, flags, admin.disabled))
      throw new AppError('not_found', 'This tool is not available.');
    const next = await continueWithTool(
      db(),
      storage(),
      actor,
      session.id,
      input,
      await toolUploadLimits(),
    );
    return NextResponse.json(sessionView(next), { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
