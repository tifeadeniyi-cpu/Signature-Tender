import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AppError, quoteWorkflow, runToolWorkflow } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { sessionView, toolRunOptions, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const body = z.object({
  sessionId: z.string().uuid(),
  steps: z.unknown(),
  /** Absent: quote only. Present: run (a retry with the same id returns the same result). */
  runId: z.string().min(8).max(60).optional(),
});

/**
 * Multi-tool workflow. Without runId: each tool's charge and the total, nothing charged. With
 * runId: runs the tools in order; each is charged only when it succeeds.
 */
export async function POST(req: Request) {
  try {
    const input = body.parse(await req.json().catch(() => ({})));
    const { actor, session } = await toolSessionContext(input.sessionId);
    if (!input.runId)
      return NextResponse.json(
        await quoteWorkflow(db(), actor, session.id, input.steps, toolRunOptions()),
      );
    const res = await runToolWorkflow(
      db(),
      storage(),
      actor,
      session.id,
      { steps: input.steps, runId: input.runId },
      await requestMeta(),
      toolRunOptions(),
    );
    return NextResponse.json({
      session: sessionView(res.session),
      steps: res.steps,
      creditsCharged: res.creditsCharged,
      replay: res.replay,
    });
  } catch (err) {
    if (err instanceof AppError && /Not enough (eligible )?Document Credits/.test(err.message))
      return NextResponse.json({ error: err.message, needCredits: true }, { status: 402 });
    if (err instanceof z.ZodError)
      return NextResponse.json(
        { error: err.issues[0]?.message ?? 'Check the workflow.' },
        { status: 400 },
      );
    return apiError(err);
  }
}
