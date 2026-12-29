import { NextResponse } from 'next/server';
import { WorkflowRevisionError, deleteWorkflow, getWorkflowView, saveWorkflow } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { toolRunOptions, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** The workflow with derived step states, prices and the tool gallery. */
export async function GET(_req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    return NextResponse.json(
      await getWorkflowView(db(), actor, (await params).id, toolRunOptions()),
    );
  } catch (err) {
    return apiError(err);
  }
}

/**
 * Autosave: { revision, title?, uiState?, steps? }. Saving never runs or charges anything. 409
 * with `currentRevision` when another tab saved first.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    const id = (await params).id;
    await saveWorkflow(db(), storage(), actor, id, await req.json().catch(() => ({})));
    return NextResponse.json(await getWorkflowView(db(), actor, id, toolRunOptions()));
  } catch (err) {
    if (err instanceof WorkflowRevisionError)
      return NextResponse.json(
        { error: err.message, code: 'stale_revision', currentRevision: err.currentRevision },
        { status: 409 },
      );
    return apiError(err);
  }
}

/** Deletes the workflow and its working files. Saved documents and usage history are kept. */
export async function DELETE(_req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    await deleteWorkflow(db(), storage(), actor, (await params).id);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return apiError(err);
  }
}
