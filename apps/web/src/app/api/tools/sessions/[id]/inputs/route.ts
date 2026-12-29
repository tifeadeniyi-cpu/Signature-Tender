import { NextResponse } from 'next/server';
import { addToolInput, addToolInputFromDocument } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { receiveUpload } from '@/lib/uploads';
import { requestMeta } from '@/lib/session';
import { sessionView, toolSessionContext, toolUploadLimits } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Adds a PDF: multipart or a piece-wise upload (see lib/uploads), or JSON { documentId } to copy
 * an existing document's file. The document itself is never changed.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const limits = await toolUploadLimits();
    const isJson = (req.headers.get('content-type') ?? '').includes('application/json');
    if (isJson) {
      const peek = (await req
        .clone()
        .json()
        .catch(() => null)) as { documentId?: unknown } | null;
      if (peek && typeof peek.documentId === 'string') {
        const s = await addToolInputFromDocument(
          db(),
          storage(),
          actor,
          session.id,
          peek.documentId,
          limits,
          await requestMeta(),
        );
        return NextResponse.json(sessionView(s), { status: 201 });
      }
    }
    const upload = await receiveUpload(req, actor.userId, limits.maxMb);
    const s = await addToolInput(
      db(),
      storage(),
      actor,
      session.id,
      { filename: upload.filename, bytes: upload.bytes },
      limits,
    );
    return NextResponse.json(sessionView(s), { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
