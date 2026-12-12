import { NextResponse } from 'next/server';
import { runWorkflowStep } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { requestMeta } from '@/lib/session';
import { toolRunOptions, workflowApiContext, workflowRunError } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Runs ONE step: { stepId, runId, maxCredits?, secrets? }. "Run Entire Workflow" calls this for
 * each id in `runPlan`, so no request runs longer than one tool. Credits are reserved, charged only
 * after the result is stored, and released on failure; the same runId never charges twice.
 * 402 `need_credits`, 409 `quote_changed` (re-approve the new price).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    const res = await runWorkflowStep(
      db(),
      storage(),
      actor,
      (await params).id,
      await req.json().catch(() => ({})),
      await requestMeta(),
      toolRunOptions(),
    );
    return NextResponse.json(res);
  } catch (err) {
    return workflowRunError(err) ?? apiError(err);
  }
}
