import { NextResponse } from 'next/server';
import { AppError, runTool } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { sessionView, toolRunOptions, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Runs the session's tool. Body: { params, payment?: 'credits' | 'pay_once', runId? }. Credits are
 * reserved before processing and charged only on success; a retry with the same runId never
 * processes or charges twice. 402 with `needCredits` when the balance is too small.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const body = await req.json().catch(() => ({}));
    const res = await runTool(
      db(),
      storage(),
      actor,
      session.id,
      body,
      await requestMeta(),
      toolRunOptions(),
    );
    return NextResponse.json({
      session: sessionView(res.session),
      operation: {
        id: res.operation.id,
        operation: res.operation.operation,
        durationMs: res.operation.durationMs,
        creditsCharged: res.operation.creditsCharged,
        chargeMethod: res.operation.chargeMethod,
      },
      compression: res.compression ?? null,
      mock: res.mock ?? false,
      text: res.text ?? null,
      replay: res.replay ?? false,
    });
  } catch (err) {
    if (err instanceof AppError && /Not enough (eligible )?Document Credits/.test(err.message))
      return NextResponse.json(
        { error: err.message, code: 'need_credits', needCredits: true },
        { status: 402 },
      );
    return apiError(err);
  }
}
