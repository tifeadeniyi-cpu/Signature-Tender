import { NextResponse } from 'next/server';
import { deleteWorkflowPreset } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** Deletes one of the person's own presets. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ presetId: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    await deleteWorkflowPreset(db(), actor, (await params).presetId);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return apiError(err);
  }
}
