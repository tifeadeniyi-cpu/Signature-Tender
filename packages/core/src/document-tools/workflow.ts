import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, withBillingSystem, type ActorContext, type Database } from '@st/db';
import type { AppEnv } from '../config';
import { isFeatureEnabled } from '../config';
import { AppError } from '../errors';
import type { ObjectStorage } from '../storage';
import { docBalances, getCreditSettings } from '../credits/service';
import { findTool } from './catalog';
import {
  addToolInput,
  continueWithTool,
  createToolSession,
  getToolSession,
  measureToolUnits,
  quoteToolCredits,
  readToolInput,
  runTool,
  sessionTool,
  DEFAULT_TOOL_LIMITS,
  type RunOptions,
  type ToolSession,
} from './service';

/**
 * Multi-tool workflow: one uploaded PDF, several tools applied in order (for example Edit PDF,
 * then Add Watermark, then Compress). Each step is an ordinary tool run on the previous step's
 * result, so each is quoted, reserved, charged only on success and recorded on its own. Choosing
 * or configuring steps never charges anything. The total is checked against the balance before
 * the first step, so a workflow does not start that the balance cannot finish.
 */

/** Tools that take a PDF and return one PDF, so they can be chained. */
export const WORKFLOW_TOOLS = [
  'edit',
  'watermark',
  'page-numbers',
  'rotate',
  'compress',
  'ocr',
  'protect',
] as const;

export const workflowStepSchema = z.object({
  slug: z.enum(WORKFLOW_TOOLS),
  params: z.unknown(),
});
export const workflowSchema = z
  .array(workflowStepSchema)
  .min(1, 'Add at least one tool.')
  .max(6, 'A workflow has at most six tools.')
  .superRefine((steps, ctx) => {
    // A protected PDF cannot be processed further, so Protect goes last.
    const p = steps.findIndex((s) => s.slug === 'protect');
    if (p !== -1 && p !== steps.length - 1)
      ctx.addIssue({ code: 'custom', message: 'Protect PDF must be the last tool in a workflow.' });
  });
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export interface WorkflowQuote {
  steps: {
    slug: string;
    name: string;
    credits: number;
    explanation: string;
    overLimit: string | null;
  }[];
  total: number;
  balance: number | null;
  charged: boolean;
  sufficient: boolean;
}

export async function quoteWorkflow(
  db: Database,
  actor: ActorContext,
  sessionId: string,
  rawSteps: unknown,
  opts: RunOptions = {},
): Promise<WorkflowQuote> {
  const steps = workflowSchema.parse(rawSteps);
  const session = await getToolSession(db, actor, sessionId);
  if (!session.inputs.length) throw new AppError('invalid', 'Add a PDF first.');
  const costs = await getCreditSettings(db);
  const out: WorkflowQuote['steps'] = [];
  for (const s of steps) {
    const def = findTool(s.slug)!;
    const units = await measureToolUnits(db, opts.storage, def, {
      inputs: session.inputs.slice(0, 1),
    });
    const q = await quoteToolCredits(db, def, units, costs);
    out.push({
      slug: s.slug,
      name: def.name,
      credits: q.credits,
      explanation: q.explanation,
      overLimit: q.overLimit,
    });
  }
  const total = out.reduce((n, s) => n + s.credits, 0);
  const charged = opts.env
    ? await isFeatureEnabled(db, 'universal_document_credits_enabled', opts.env as AppEnv)
    : false;
  const balance = charged
    ? await withBillingSystem(
        db,
        async (tx) => (await docBalances(tx, session.workspaceId)).totalAvailable,
      )
    : null;
  return { steps: out, total, balance, charged, sufficient: !charged || (balance ?? 0) >= total };
}

export interface WorkflowResult {
  session: ToolSession;
  steps: { slug: string; sessionId: string; credits: number; mock: boolean }[];
  creditsCharged: number;
  replay: boolean;
}

export async function runToolWorkflow(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  raw: { steps: unknown; runId: string },
  meta: Record<string, unknown> = {},
  opts: RunOptions = {},
): Promise<WorkflowResult> {
  const runId = z
    .string()
    .min(8)
    .max(60)
    .regex(/^[A-Za-z0-9_-]+$/)
    .parse(raw.runId);
  const steps = workflowSchema.parse(raw.steps);
  const base = await getToolSession(db, actor, sessionId);
  // A retry of a finished workflow returns its result.
  const done = (
    base.draft as { workflows?: Record<string, { final: string; steps: WorkflowResult['steps'] }> }
  ).workflows?.[runId];
  if (done) {
    return {
      session: await getToolSession(db, actor, done.final),
      steps: done.steps,
      creditsCharged: done.steps.reduce((n, s) => n + s.credits, 0),
      replay: true,
    };
  }
  const quote = await quoteWorkflow(db, actor, sessionId, steps, { ...opts, storage });
  const over = quote.steps.find((s) => s.overLimit);
  if (over) throw new AppError('invalid', over.overLimit!);
  if (!quote.sufficient)
    throw new AppError(
      'conflict',
      `Not enough Document Credits: this workflow needs ${quote.total} and ${quote.balance ?? 0} are available.`,
    );
  const first = base.inputs[0]!;
  const done_: WorkflowResult['steps'] = [];
  let current: ToolSession | null = null;
  for (const [i, step] of steps.entries()) {
    if (i === 0) {
      if (sessionTool(base).slug === step.slug) current = base;
      else {
        const file = await readToolInput(db, storage, actor, base.id, first.id);
        const limits = { ...DEFAULT_TOOL_LIMITS, maxBytes: 50 * 1024 * 1024, maxPagesPerFile: 500 };
        current = await createToolSession(
          db,
          actor,
          { workspaceId: base.workspaceId, tool: step.slug, title: base.title },
          limits,
        );
        current = await addToolInput(
          db,
          storage,
          actor,
          current.id,
          {
            filename: first.name,
            bytes: file.bytes,
            ...(first.sourceDocumentId ? { sourceDocumentId: first.sourceDocumentId } : {}),
          },
          limits,
        );
      }
    } else current = await continueWithTool(db, storage, actor, current!.id, { tool: step.slug });
    const res = await runTool(
      db,
      storage,
      actor,
      current.id,
      { params: step.params ?? {}, payment: 'credits', runId: `${runId}-s${i}` },
      meta,
      opts,
    );
    current = res.session;
    done_.push({
      slug: step.slug,
      sessionId: current.id,
      credits: res.creditsCharged ?? 0,
      mock: Boolean(res.mock),
    });
  }
  // Remember the run on the starting session so a retry returns it.
  await withActor(db, actor, async (tx) => {
    const [row] = await tx
      .select({ draft: schema.documentToolSessions.draft })
      .from(schema.documentToolSessions)
      .where(eq(schema.documentToolSessions.id, base.id));
    const draft = (row?.draft ?? {}) as Record<string, unknown>;
    const workflows = {
      ...((draft.workflows as Record<string, unknown>) ?? {}),
      [runId]: { final: current!.id, steps: done_ },
    };
    await tx
      .update(schema.documentToolSessions)
      .set({ draft: { ...draft, workflows } })
      .where(eq(schema.documentToolSessions.id, base.id));
  });
  return {
    session: current!,
    steps: done_,
    creditsCharged: done_.reduce((n, s) => n + s.credits, 0),
    replay: false,
  };
}
