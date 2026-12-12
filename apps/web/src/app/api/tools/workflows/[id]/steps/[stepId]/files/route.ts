import { NextResponse } from 'next/server';
import { addStepFile, addStepFileFromDocument, removeStepFile } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { receiveUpload } from '@/lib/uploads';
import { requestMeta } from '@/lib/session';
import { toolUploadLimits, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string; stepId: string }> };

/** Adds a file to one step only (Merge: the other PDFs). Upload or JSON { documentId }. */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    const { id, stepId } = await params;
    const limits = await toolUploadLimits();
    const isJson = (req.headers.get('content-type') ?? '').includes('application/json');
    const peek = isJson
      ? ((await req
          .clone()
          .json()
          .catch(() => null)) as { documentId?: unknown } | null)
      : null;
    if (peek && typeof peek.documentId === 'string') {
      const v = await addStepFileFromDocument(
        db(),
        storage(),
        actor,
        id,
        stepId,
        peek.documentId,
        limits,
        await requestMeta(),
      );
      return NextResponse.json(v, { status: 201 });
    }
    const upload = await receiveUpload(req, actor.userId, limits.maxMb);
    const v = await addStepFile(
      db(),
      storage(),
      actor,
      id,
      stepId,
      { filename: upload.filename, bytes: upload.bytes },
      limits,
    );
    return NextResponse.json(v, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}

/** Removes a file from the step: ?fileId=… */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    const { id, stepId } = await params;
    const fileId = new URL(req.url).searchParams.get('fileId') ?? '';
    return NextResponse.json(await removeStepFile(db(), storage(), actor, id, stepId, fileId));
  } catch (err) {
    return apiError(err);
  }
}
