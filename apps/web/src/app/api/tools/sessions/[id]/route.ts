import { NextResponse } from 'next/server';
import { z } from 'zod';
import { deleteToolSession, saveToolDraft } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { sessionView, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  try {
    const { session } = await toolSessionContext((await params).id);
    return NextResponse.json(sessionView(session));
  } catch (err) {
    return apiError(err);
  }
}

const patch = z.object({
  title: z.string().max(200).optional(),
  draft: z.record(z.string(), z.unknown()).optional(),
  order: z.array(z.string().uuid()).max(100).optional(),
});

/** Autosave: tool settings, title and file order. */
export async function PATCH(req: Request, { params }: Params) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const input = patch.parse(await req.json().catch(() => ({})));
    const s = await saveToolDraft(db(), actor, session.id, input);
    return NextResponse.json(sessionView(s));
  } catch (err) {
    return apiError(err);
  }
}

/** Deletes the session and its working files. Documents saved from it are kept. */
export async function DELETE(_req: Request, { params }: Params) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    await deleteToolSession(db(), storage(), actor, session.id);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return apiError(err);
  }
}
