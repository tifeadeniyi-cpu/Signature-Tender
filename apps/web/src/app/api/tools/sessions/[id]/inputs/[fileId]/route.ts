import { NextResponse } from 'next/server';
import { readToolInput, removeToolInput } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { pdfResponse, sessionView, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string; fileId: string }> };

/** A working file, for page thumbnails and previews. Never cached. */
export async function GET(_req: Request, { params }: Params) {
  try {
    const { id, fileId } = await params;
    const { actor, session } = await toolSessionContext(id);
    const f = await readToolInput(db(), storage(), actor, session.id, fileId);
    const ref = session.inputs.find((x) => x.id === fileId);
    return pdfResponse(f.bytes, f.name, false, ref?.contentType ?? 'application/pdf');
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  try {
    const { id, fileId } = await params;
    const { actor, session } = await toolSessionContext(id);
    const s = await removeToolInput(db(), storage(), actor, session.id, fileId);
    return NextResponse.json(sessionView(s));
  } catch (err) {
    return apiError(err);
  }
}
