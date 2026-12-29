import { zipWorkflowResults } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { pdfResponse, toolRunOptions, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Every file of the latest result as one ZIP download. Owner only; nothing is charged. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    const z = await zipWorkflowResults(db(), storage(), actor, (await params).id, toolRunOptions());
    return pdfResponse(z.bytes, z.name, true, 'application/zip');
  } catch (err) {
    return apiError(err);
  }
}
