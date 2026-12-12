import { NextResponse } from 'next/server';
import {
  addWorkflowSource,
  addWorkflowSourceFromDocument,
  getWorkflowView,
  removeWorkflowSource,
} from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { receiveUpload } from '@/lib/uploads';
import { requestMeta } from '@/lib/session';
import { toolRunOptions, toolUploadLimits, workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Adds an original file: multipart or piece-wise upload (lib/uploads), or JSON { documentId } to
 * copy a library document's file. The format is checked from the bytes, never the label.
 */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    const id = (await params).id;
    const limits = await toolUploadLimits();
    const isJson = (req.headers.get('content-type') ?? '').includes('application/json');
    if (isJson) {
      const b = (await req.json().catch(() => null)) as { documentId?: unknown } | null;
      if (!b || typeof b.documentId !== 'string')
        return NextResponse.json({ error: 'Choose a document.' }, { status: 400 });
      await addWorkflowSourceFromDocument(
        db(),
        storage(),
        actor,
        id,
        b.documentId,
        limits,
        await requestMeta(),
      );
    } else {
      const upload = await receiveUpload(req, actor.userId, limits.maxMb);
      await addWorkflowSource(
        db(),
        storage(),
        actor,
        id,
        { filename: upload.filename, bytes: upload.bytes },
        limits,
      );
    }
    return NextResponse.json(await getWorkflowView(db(), actor, id, toolRunOptions()), {
      status: 201,
    });
  } catch (err) {
    return apiError(err);
  }
}

/** Removes an original file: ?fileId=… */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { actor } = await workflowApiContext();
    const id = (await params).id;
    const fileId = new URL(req.url).searchParams.get('fileId') ?? '';
    await removeWorkflowSource(db(), storage(), actor, id, fileId);
    return NextResponse.json(await getWorkflowView(db(), actor, id, toolRunOptions()));
  } catch (err) {
    return apiError(err);
  }
}
