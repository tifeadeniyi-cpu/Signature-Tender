import { NextResponse } from 'next/server';
import { quoteToolRun } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { toolRunOptions, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** What a run costs before processing: credits, Pay Once price, balance and provider mode. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const body = (await req.json().catch(() => ({}))) as { params?: unknown };
    const q = await quoteToolRun(db(), actor, session.id, body.params ?? {}, toolRunOptions());
    return NextResponse.json(q);
  } catch (err) {
    return apiError(err);
  }
}
