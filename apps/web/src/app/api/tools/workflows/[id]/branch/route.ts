import { NextResponse } from 'next/server';
import { z } from 'zod';
import { branchWorkflow, getWorkflowView } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { toolRunOptions, toolUploadLimits, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({ fileId: z.string().uuid() });

/** Starts a new workflow from an earlier version (original or any result). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    const { fileId } = body.parse(await req.json().catch(() => ({})));
    const wf = await branchWorkflow(
      db(),
      storage(),
      actor,
      (await params).id,
      fileId,
      await toolUploadLimits(),
    );
    return NextResponse.json(await getWorkflowView(db(), actor, wf.id, toolRunOptions()), {
      status: 201,
    });
  } catch (err) {
    return apiError(err);
  }
}
