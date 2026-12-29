import { NextResponse } from 'next/server';
import { listWorkflowPresets } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { currentWorkspaceId, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** Built-in presets, the person's own, and presets shared with the workspace. */
export async function GET() {
  try {
    const { actor } = await workflowApiContext();
    const workspaceId = await currentWorkspaceId(actor.userId);
    return NextResponse.json({ presets: await listWorkflowPresets(db(), actor, workspaceId) });
  } catch (err) {
    return apiError(err);
  }
}
