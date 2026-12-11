import { NextResponse } from 'next/server';
import { runTool } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { sessionView, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Runs the session's tool with the given settings and returns the updated session. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const body = await req.json().catch(() => ({}));
    const res = await runTool(db(), storage(), actor, session.id, body, await requestMeta());
    return NextResponse.json({
      session: sessionView(res.session),
      operation: {
        id: res.operation.id,
        operation: res.operation.operation,
        durationMs: res.operation.durationMs,
        creditsCharged: res.operation.creditsCharged,
      },
      compression: res.compression ?? null,
    });
  } catch (err) {
    return apiError(err);
  }
}
