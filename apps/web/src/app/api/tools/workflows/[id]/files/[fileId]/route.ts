import { readWorkflowFile } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { pdfResponse, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** An original, step input or result, for the viewer (inline) or ?download=1. Owner only. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; fileId: string }> },
) {
  try {
    const { actor } = await workflowApiContext();
    const { id, fileId } = await params;
    const f = await readWorkflowFile(db(), storage(), actor, id, fileId);
    const download = new URL(req.url).searchParams.get('download') === '1';
    return pdfResponse(f.bytes, f.name, download, f.contentType);
  } catch (err) {
    return apiError(err);
  }
}
