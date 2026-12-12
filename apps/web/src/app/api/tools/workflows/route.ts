import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  addWorkflowSourceFromDocument,
  createWorkflow,
  getWorkflowView,
  listWorkflows,
  purgeExpiredWorkflows,
} from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import {
  currentWorkspaceId,
  toolRunOptions,
  toolUploadLimits,
  workflowApiContext,
} from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({
  title: z.string().max(200).optional(),
  /** Tools to start with (e.g. the tool card the person clicked). */
  tools: z.array(z.string().min(1).max(64)).max(20).optional(),
  presetId: z.string().min(1).max(80).optional(),
  /** Start from a library document (its file is copied; the document never changes). */
  documentId: z.string().uuid().optional(),
});

/** Workflow history for the current workspace (the person's own workflows). */
export async function GET() {
  try {
    const { actor } = await workflowApiContext();
    const workspaceId = await currentWorkspaceId(actor.userId);
    await purgeExpiredWorkflows(db(), storage(), actor, workspaceId).catch(() => 0);
    return NextResponse.json({ workflows: await listWorkflows(db(), actor, workspaceId) });
  } catch (err) {
    return apiError(err);
  }
}

/** Starts a workflow. Nothing is processed or charged. */
export async function POST(req: Request) {
  try {
    const { actor } = await workflowApiContext();
    const input = body.parse(await req.json().catch(() => ({})));
    const workspaceId = await currentWorkspaceId(actor.userId);
    const wf = await createWorkflow(db(), actor, {
      workspaceId,
      ...(input.title ? { title: input.title } : {}),
      ...(input.tools ? { tools: input.tools } : {}),
      ...(input.presetId ? { presetId: input.presetId } : {}),
    });
    if (input.documentId)
      await addWorkflowSourceFromDocument(
        db(),
        storage(),
        actor,
        wf.id,
        input.documentId,
        await toolUploadLimits(),
        await requestMeta(),
      );
    return NextResponse.json(await getWorkflowView(db(), actor, wf.id, toolRunOptions()), {
      status: 201,
    });
  } catch (err) {
    return apiError(err);
  }
}
