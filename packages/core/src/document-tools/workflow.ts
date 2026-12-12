/**
 * Document Workspace: chain several Document Tools on one document without uploading again.
 *
 * Design (see docs/operations/document-workspace.md):
 * - A workflow keeps the uploaded originals ("sources") untouched and holds an ordered list of
 *   steps. Each step runs in its own Document Tools session through `runTool`, so processing,
 *   charging (reserve, redeem, release), idempotent retries and usage records are the existing
 *   ones. Nothing here charges credits by itself.
 * - A step's state is derived, never trusted from storage: a completed step is current only while
 *   its stored fingerprint (tool, settings, exact input hashes) still matches. Change an earlier
 *   step and every later result shows "needs a new run", with its credits quoted again.
 * - Steps that produce several files (Split) need an explicit choice before the next step.
 * - Passwords are never saved with a step; the person supplies them when running.
 * - Send for Signature is a hand-off, not a transformation: the final result becomes a new,
 *   unsigned document and the existing signing wizard takes over (its own billing applies).
 */
import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { z } from 'zod';
import { schema, withActor, withBillingSystem, type ActorContext, type Database } from '@st/db';
import type { ToolFileRef, WorkflowStepInput } from '@st/db/schema';
import { recordAudit } from '../audit';
import { getConfigValue, isFeatureEnabled, type AppEnv } from '../config';
import { createDocumentFromUpload, inspectPdf, readDocumentFile } from '../documents';
import { AppError } from '../errors';
import type { ObjectStorage } from '../storage';
import { getMembership } from '../workspaces';
import {
  activeServicePricing,
  activeUsdRate,
  billingAccess,
  docBalances,
  getCreditSettings,
} from '../credits/service';
import { creditPriceMinor } from '../credits/rates';
import { minimumCredits, type ServicePricing } from '../credits/pricing';
import { providerMode, type ProviderEnv } from '../providers';
import { TOOLS, findTool, toolAvailable, type ToolDef, type ToolFlags } from './catalog';
import { IMAGE_KINDS, KIND_MIME, detectKind, type FileKind } from './convert';
import { ENGINE_TOOLS, providerFor, type EngineTool } from './engine';
import {
  DEFAULT_TOOL_LIMITS,
  IMAGE_MAX_BYTES,
  addToolInput,
  createToolSession,
  deleteToolSession,
  getToolFlags,
  getToolSession,
  getToolsAdmin,
  quoteToolFromPricing,
  readRef,
  removeToolInput,
  runTool,
  safeName,
  saveToolOutputAsDocument,
  sha256,
  toolRunSchemas,
  type RunOptions,
  type ToolLimits,
  type ToolSession,
} from './service';

type Meta = { ipAddress?: string | null; userAgent?: string | null };
type UploadLimits = ToolLimits & { maxBytes: number; maxPagesPerFile: number };

export type Workflow = typeof schema.documentWorkflows.$inferSelect;
export type WorkflowStepRow = typeof schema.documentWorkflowSteps.$inferSelect;
export type WorkflowPreset = typeof schema.documentWorkflowPresets.$inferSelect;

// ---------- Limits ----------

export interface WorkflowLimits {
  /** Most steps in one workflow. Founder Admin: app_config `document_workflows.limits`. */
  maxSteps: number;
  /** Days a workflow and its results are kept after the last change. */
  retentionDays: number;
}
export const DEFAULT_WORKFLOW_LIMITS: WorkflowLimits = { maxSteps: 10, retentionDays: 7 };

export async function getWorkflowLimits(db: Database): Promise<WorkflowLimits> {
  const v = await getConfigValue<Partial<WorkflowLimits>>(db, 'document_workflows.limits', {});
  const n = (x: unknown, d: number, max: number) =>
    Number.isInteger(x) && (x as number) > 0 ? Math.min(x as number, max) : d;
  return {
    maxSteps: n(v.maxSteps, DEFAULT_WORKFLOW_LIMITS.maxSteps, 50),
    retentionDays: n(v.retentionDays, DEFAULT_WORKFLOW_LIMITS.retentionDays, 90),
  };
}

const expiry = (limits: WorkflowLimits) => new Date(Date.now() + limits.retentionDays * 86400_000);

// ---------- Which tools can be workflow steps ----------

export const SEND_FOR_SIGNATURE = 'send-for-signature';

/** Catalog tools that can be a step: built tools with a processing workspace (no AI), plus Send. */
export function isWorkflowTool(def: ToolDef | undefined): def is ToolDef {
  if (!def) return false;
  if (def.slug === SEND_FOR_SIGNATURE) return true;
  return Boolean(def.built && def.workspace && def.workspace !== 'ai');
}
export const WORKFLOW_TOOLS: ToolDef[] = TOOLS.filter((t) => isWorkflowTool(t));

/** File families a step consumes or produces. */
export type FileGroup = 'pdf' | 'image' | 'office' | 'text' | 'zip';

export function groupOf(ref: Pick<ToolFileRef, 'contentType'>): FileGroup {
  const ct = ref.contentType ?? 'application/pdf';
  if (ct === 'application/pdf') return 'pdf';
  if (ct.startsWith('image/')) return 'image';
  if (ct.startsWith('text/') || ct === 'application/json') return 'text';
  if (ct === 'application/zip') return 'zip';
  return 'office';
}

function kindOf(ref: ToolFileRef): FileKind {
  const ct = ref.contentType ?? 'application/pdf';
  return (Object.entries(KIND_MIME).find(([, m]) => m === ct)?.[0] ?? 'pdf') as FileKind;
}

/** What a tool takes. Create PDF also combines PDFs (as the tool itself allows). */
function accepts(def: ToolDef): FileGroup[] {
  const a: FileGroup[] = def.accepts.length ? [...def.accepts] : ['pdf'];
  if (def.workspace === 'create' && !a.includes('pdf')) a.push('pdf');
  return a;
}

function takesMany(def: ToolDef): boolean {
  return Boolean(def.multiple || def.workspace === 'merge');
}

/** What a step is expected to produce, before it runs. */
export function predictOutput(
  def: ToolDef,
  settings: Record<string, unknown>,
): { group: FileGroup; multiple: boolean } {
  if (def.workspace === 'from_pdf') {
    const f = settings.format;
    if (f === 'png' || f === 'jpeg') return { group: 'image', multiple: true };
    if (f === 'txt') return { group: 'text', multiple: false };
    return { group: 'office', multiple: false };
  }
  if (def.workspace === 'split') return { group: 'pdf', multiple: settings.mode !== 'select' };
  return { group: 'pdf', multiple: false };
}

// ---------- Settings: never keep passwords ----------

const SECRET_KEY = /password/i;

export function stripSecrets(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEY.test(k)));
}

function secretsNeeded(def: ToolDef): string[] {
  return def.workspace === 'protect' ? ['password'] : [];
}

/** The run parameters for a step: saved settings plus passwords given at run time. */
function runParams(
  def: ToolDef,
  settings: Record<string, unknown>,
  secrets: Record<string, unknown> = {},
): Record<string, unknown> {
  const base: Record<string, unknown> = { ...settings };
  if (def.mode === 'page_numbers') base.op = 'page_numbers';
  else if (def.workspace === 'watermark' && !base.op) base.op = 'watermark';
  for (const [k, v] of Object.entries(secrets)) if (SECRET_KEY.test(k)) base[k] = v;
  return base;
}

function settingsProblem(def: ToolDef, settings: Record<string, unknown>): string | null {
  if (!def.workspace) return null;
  const schemaFor = (toolRunSchemas as Record<string, z.ZodType>)[def.workspace];
  if (!schemaFor) return null;
  // Validate with placeholder passwords: they are asked for when the step runs.
  const filler = Object.fromEntries(secretsNeeded(def).map((k) => [k, 'placeholder-secret']));
  const r = schemaFor.safeParse(runParams(def, settings, filler));
  return r.success ? null : (r.error.issues[0]?.message ?? 'Finish this tool’s settings.');
}

function fingerprint(def: ToolDef, settings: Record<string, unknown>, files: ToolFileRef[]) {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
          )
        : v;
  return createHash('sha256')
    .update(
      JSON.stringify({
        tool: def.slug,
        settings: canon(stripSecrets(settings)),
        files: files.map((f) => f.sha256),
      }),
    )
    .digest('hex');
}

// ---------- Access ----------

const uuid = z.string().uuid();

async function requireCreate(db: Database, actor: ActorContext, workspaceId: string) {
  const m = await getMembership(db, actor, workspaceId);
  if (!m.permissions.includes('documents.create'))
    throw new AppError('forbidden', 'Your role cannot create documents.');
  return m;
}

async function loadWorkflow(db: Database, actor: ActorContext, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError('not_found', 'Workflow not found');
  return withActor(db, actor, async (tx) => {
    const [wf] = await tx
      .select()
      .from(schema.documentWorkflows)
      .where(and(eq(schema.documentWorkflows.id, id), isNull(schema.documentWorkflows.deletedAt)))
      .limit(1);
    if (!wf) throw new AppError('not_found', 'Workflow not found');
    const steps = await tx
      .select()
      .from(schema.documentWorkflowSteps)
      .where(eq(schema.documentWorkflowSteps.workflowId, id))
      .orderBy(asc(schema.documentWorkflowSteps.position));
    const sessionIds = steps.map((s) => s.sessionId).filter((x): x is string => Boolean(x));
    const sessions = sessionIds.length
      ? await tx
          .select()
          .from(schema.documentToolSessions)
          .where(inArray(schema.documentToolSessions.id, sessionIds))
      : [];
    return { wf, steps, sessions: new Map(sessions.map((s) => [s.id, s])) };
  });
}

// ---------- Built-in presets (spec Part 38) ----------

export interface PresetDef {
  id: string;
  name: string;
  description: string;
  steps: { tool: string; settings: Record<string, unknown> }[];
}

export const BUILT_IN_PRESETS: PresetDef[] = [
  {
    id: 'builtin:prepare-for-sharing',
    name: 'Prepare for Sharing',
    description: 'Make the file smaller, then add a password.',
    steps: [
      { tool: 'compress', settings: { level: 'balanced' } },
      { tool: 'protect', settings: { mode: 'protect', allowPrint: true } },
    ],
  },
  {
    id: 'builtin:prepare-for-signing',
    name: 'Prepare for Signing',
    description: 'Convert to PDF, add your text, then send it for signature.',
    steps: [
      { tool: 'convert-to-pdf', settings: {} },
      { tool: 'edit', settings: {} },
      { tool: SEND_FOR_SIGNATURE, settings: {} },
    ],
  },
  {
    id: 'builtin:prepare-scanned-contract',
    name: 'Prepare Scanned Contract',
    description: 'Make it searchable, remove sensitive details, then add a password.',
    steps: [
      { tool: 'ocr', settings: { language: 'en-US' } },
      { tool: 'redact', settings: {} },
      { tool: 'protect', settings: { mode: 'protect', allowPrint: true } },
    ],
  },
  {
    id: 'builtin:combine-documents',
    name: 'Combine Documents',
    description: 'Merge PDFs, put the pages in order, then make the file smaller.',
    steps: [
      { tool: 'merge', settings: {} },
      { tool: 'organize', settings: {} },
      { tool: 'compress', settings: { level: 'balanced' } },
    ],
  },
  {
    id: 'builtin:client-packet',
    name: 'Prepare Client Packet',
    description: 'Merge PDFs, add a watermark, then add a password.',
    steps: [
      { tool: 'merge', settings: {} },
      {
        tool: 'watermark',
        settings: {
          kind: 'text',
          text: 'CONFIDENTIAL',
          position: 'center',
          scope: { mode: 'all' },
        },
      },
      { tool: 'protect', settings: { mode: 'protect', allowPrint: true } },
    ],
  },
];

// ---------- Create, sources ----------

export async function createWorkflow(
  db: Database,
  actor: ActorContext,
  input: { workspaceId: string; title?: string; tools?: string[]; presetId?: string },
): Promise<Workflow> {
  await requireCreate(db, actor, input.workspaceId);
  const limits = await getWorkflowLimits(db);
  let steps: { tool: string; settings: Record<string, unknown> }[] = (input.tools ?? []).map(
    (tool) => ({ tool, settings: {} }),
  );
  if (input.presetId) steps = (await getPreset(db, actor, input.workspaceId, input.presetId)).steps;
  steps = normalizeStepList(steps, limits).map((s) => ({ tool: s.tool, settings: s.settings }));
  const title = (input.title ?? '').trim().slice(0, 200) || 'Untitled';
  return withActor(db, actor, async (tx) => {
    const [wf] = await tx
      .insert(schema.documentWorkflows)
      .values({
        workspaceId: input.workspaceId,
        createdBy: actor.userId,
        title,
        expiresAt: expiry(limits),
        uiState: input.tools?.[0] ? { activeTool: input.tools[0] } : {},
      })
      .returning();
    let prev: string | null = null;
    for (const [i, s] of steps.entries()) {
      const id = randomUUID();
      await tx.insert(schema.documentWorkflowSteps).values({
        id,
        workflowId: wf!.id,
        workspaceId: input.workspaceId,
        createdBy: actor.userId,
        position: i,
        tool: s.tool,
        settings: stripSecrets(s.settings),
        input: prev ? { from: 'step', stepId: prev } : { from: 'source' },
      });
      prev = id;
    }
    return wf!;
  });
}

async function inspectUpload(bytes: Uint8Array, filename: string, limits: UploadLimits) {
  if (bytes.byteLength === 0) throw new AppError('invalid', 'The file is empty.');
  // The format comes from the bytes, never from the browser's label.
  const kind = await detectKind(bytes, filename);
  if (!kind)
    throw new AppError(
      'invalid',
      'This file type is not supported. Use PDF, Word, Excel, PowerPoint, JPG or PNG.',
    );
  if (kind === 'pdf') {
    const info = await inspectPdf(bytes, {
      maxBytes: limits.maxBytes,
      maxPages: limits.maxPagesPerFile,
    });
    return { kind, pageCount: info.pageCount, hash: info.sha256 };
  }
  const max = IMAGE_KINDS.includes(kind) ? IMAGE_MAX_BYTES : limits.maxBytes;
  if (bytes.byteLength > max)
    throw new AppError('invalid', `The file is larger than ${Math.round(max / 1048576)} MB.`);
  return { kind, pageCount: IMAGE_KINDS.includes(kind) ? 1 : 0, hash: sha256(bytes) };
}

/** Adds an original file to the workflow. It is stored as uploaded and never changed. */
export async function addWorkflowSource(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  input: { filename: string; bytes: Uint8Array; sourceDocumentId?: string },
  limits: UploadLimits,
): Promise<Workflow> {
  const { wf } = await loadWorkflow(db, actor, workflowId);
  if (wf.sources.length >= limits.maxFiles)
    throw new AppError('invalid', `Add at most ${limits.maxFiles} files.`);
  const info = await inspectUpload(input.bytes, input.filename, limits);
  const total = wf.sources.reduce((n, f) => n + f.sizeBytes, 0) + input.bytes.byteLength;
  if (total > limits.maxTotalMb * 1048576)
    throw new AppError('invalid', `All files together must be under ${limits.maxTotalMb} MB.`);
  const id = randomUUID();
  const ext = info.kind === 'jpeg' ? 'jpg' : info.kind;
  const key = `ws/${wf.workspaceId}/workflows/${wf.id}/src/${id}.${ext}`;
  await storage.put(key, input.bytes, KIND_MIME[info.kind]);
  const ref: ToolFileRef = {
    id,
    key,
    name: safeName(input.filename),
    sha256: info.hash,
    sizeBytes: input.bytes.byteLength,
    pageCount: info.pageCount,
    ...(info.kind !== 'pdf' ? { contentType: KIND_MIME[info.kind] } : {}),
    ...(input.sourceDocumentId ? { sourceDocumentId: input.sourceDocumentId } : {}),
  };
  try {
    return await withActor(db, actor, async (tx) => {
      const [cur] = await tx
        .select()
        .from(schema.documentWorkflows)
        .where(eq(schema.documentWorkflows.id, wf.id))
        .for('update');
      const sources = [...(cur?.sources ?? []), ref];
      const [row] = await tx
        .update(schema.documentWorkflows)
        .set({
          sources,
          title:
            cur!.title === 'Untitled'
              ? ref.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 200) || 'Untitled'
              : cur!.title,
          sourceDocumentId: cur!.sourceDocumentId ?? input.sourceDocumentId ?? null,
          revision: cur!.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(schema.documentWorkflows.id, wf.id))
        .returning();
      return row!;
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
}

/** Copies a library document's uploaded file in. The document itself is never changed. */
export async function addWorkflowSourceFromDocument(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  documentId: string,
  limits: UploadLimits,
  meta: Meta = {},
) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const file = await readDocumentFile(db, storage, actor, documentId, meta);
  return addWorkflowSource(
    db,
    storage,
    actor,
    workflowId,
    { filename: file.filename, bytes: file.bytes, sourceDocumentId: documentId },
    limits,
  );
}

export async function removeWorkflowSource(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  fileId: string,
): Promise<Workflow> {
  const { wf } = await loadWorkflow(db, actor, workflowId);
  const ref = wf.sources.find((f) => f.id === fileId);
  if (!ref) throw new AppError('not_found', 'File not found');
  const row = await withActor(db, actor, async (tx) => {
    const [r] = await tx
      .update(schema.documentWorkflows)
      .set({
        sources: wf.sources.filter((f) => f.id !== fileId),
        revision: wf.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.documentWorkflows.id, wf.id))
      .returning();
    return r!;
  });
  await storage.delete(ref.key).catch(() => undefined);
  return row;
}

// ---------- Saving the step list (autosave) ----------

const stepInputSchema = z.object({
  from: z.enum(['source', 'step']),
  stepId: z.string().uuid().optional(),
  parts: z.array(z.number().int().min(0).max(999)).max(200).optional(),
});

const saveSchema = z.object({
  revision: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  uiState: z.record(z.string(), z.unknown()).optional(),
  steps: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        tool: z.string().min(1).max(64),
        settings: z.record(z.string(), z.unknown()).default({}),
        input: stepInputSchema.optional(),
        extraInputIds: z.array(z.string().uuid()).max(50).optional(),
      }),
    )
    .optional(),
});
export type SaveWorkflowInput = z.input<typeof saveSchema>;

interface NormalStep {
  id: string;
  tool: string;
  settings: Record<string, unknown>;
  input: WorkflowStepInput;
  extraInputIds?: string[];
}

/**
 * Validates and fills a step list: known tools only, Send for Signature last, and each step's
 * input pointing at the source or an EARLIER step (moved steps fall back to the step before).
 */
function normalizeStepList(
  raw: {
    id?: string;
    tool: string;
    settings: Record<string, unknown>;
    input?: WorkflowStepInput;
    extraInputIds?: string[];
  }[],
  limits: WorkflowLimits,
): NormalStep[] {
  if (raw.length > limits.maxSteps)
    throw new AppError('invalid', `A workflow can have at most ${limits.maxSteps} steps.`);
  const out: NormalStep[] = [];
  for (const [i, s] of raw.entries()) {
    const def = findTool(s.tool);
    if (!isWorkflowTool(def))
      throw new AppError('invalid', `“${s.tool}” cannot be a workflow step.`);
    if (def.slug === SEND_FOR_SIGNATURE && i !== raw.length - 1)
      throw new AppError(
        'invalid',
        'Send for Signature must be the last step. Move it to the end or remove the steps after it.',
      );
    // Edit PDF and image watermarks carry pictures; other tools only small settings.
    const json = JSON.stringify(s.settings ?? {});
    const cap = def.workspace === 'edit' || def.workspace === 'watermark' ? 6_000_000 : 100_000;
    if (json.length > cap) throw new AppError('invalid', 'Too many changes in one tool.');
    const id = s.id ?? randomUUID();
    const prev = out[out.length - 1];
    let input: WorkflowStepInput = prev ? { from: 'step', stepId: prev.id } : { from: 'source' };
    if (s.input?.from === 'source') input = { from: 'source' };
    else if (
      s.input?.from === 'step' &&
      s.input.stepId &&
      out.some((o) => o.id === s.input!.stepId)
    )
      input = {
        from: 'step',
        stepId: s.input.stepId,
        ...(s.input.parts ? { parts: s.input.parts } : {}),
      };
    out.push({
      id,
      tool: def.slug,
      settings: stripSecrets(s.settings ?? {}),
      input,
      ...(s.extraInputIds ? { extraInputIds: s.extraInputIds } : {}),
    });
  }
  if (new Set(out.map((s) => s.id)).size !== out.length)
    throw new AppError('invalid', 'A step appears twice.');
  return out;
}

export class WorkflowRevisionError extends AppError {
  constructor(public readonly currentRevision: number) {
    super(
      'conflict',
      'This workflow was changed in another tab. Reload to see the latest version.',
    );
  }
}

/**
 * Saves the workflow (title, screen state, step order and settings). Steps left out are removed
 * with their working files. Saving never runs or charges anything.
 */
export async function saveWorkflow(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  raw: SaveWorkflowInput,
): Promise<Workflow> {
  const input = saveSchema.parse(raw);
  const limits = await getWorkflowLimits(db);
  const { wf, steps: current } = await loadWorkflow(db, actor, workflowId);
  if (input.revision !== wf.revision) throw new WorkflowRevisionError(wf.revision);
  if (input.uiState && JSON.stringify(input.uiState).length > 20_000)
    throw new AppError('invalid', 'Too much screen state.');
  const next = input.steps ? normalizeStepList(input.steps, limits) : null;
  const removed = next ? current.filter((c) => !next.some((n) => n.id === c.id)) : [];
  if (next) {
    for (const n of next) {
      const c = current.find((x) => x.id === n.id);
      if (c && c.tool !== n.tool) throw new AppError('invalid', 'A step cannot change its tool.');
      if (c?.status === 'running') {
        const moved = c.position !== next.indexOf(n);
        if (moved) throw new AppError('conflict', 'A step is running. Wait for it to finish.');
      }
    }
  }
  const row = await withActor(db, actor, async (tx) => {
    const [cur] = await tx
      .select({ revision: schema.documentWorkflows.revision })
      .from(schema.documentWorkflows)
      .where(eq(schema.documentWorkflows.id, wf.id))
      .for('update');
    if (cur!.revision !== input.revision) throw new WorkflowRevisionError(cur!.revision);
    if (next) {
      if (removed.length)
        await tx.delete(schema.documentWorkflowSteps).where(
          inArray(
            schema.documentWorkflowSteps.id,
            removed.map((r) => r.id),
          ),
        );
      // Two passes so positions never collide mid-update.
      for (const [i, n] of next.entries()) {
        const c = current.find((x) => x.id === n.id);
        if (c)
          await tx
            .update(schema.documentWorkflowSteps)
            .set({
              position: i,
              settings: n.settings,
              input: n.input,
              ...(n.extraInputIds
                ? { extraInputIds: n.extraInputIds.filter((id) => c.extraInputIds.includes(id)) }
                : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.documentWorkflowSteps.id, n.id));
        else
          await tx.insert(schema.documentWorkflowSteps).values({
            id: n.id,
            workflowId: wf.id,
            workspaceId: wf.workspaceId,
            createdBy: actor.userId,
            position: i,
            tool: n.tool,
            settings: n.settings,
            input: n.input,
          });
      }
    }
    const [r] = await tx
      .update(schema.documentWorkflows)
      .set({
        ...(input.title ? { title: input.title } : {}),
        ...(input.uiState ? { uiState: input.uiState } : {}),
        revision: cur!.revision + 1,
        updatedAt: new Date(),
        expiresAt: expiry(limits),
      })
      .where(eq(schema.documentWorkflows.id, wf.id))
      .returning();
    return r!;
  });
  for (const r of removed)
    if (r.sessionId)
      await deleteToolSession(db, storage, actor, r.sessionId).catch(() => undefined);
  return row;
}

// ---------- The derived view ----------

export type StepState =
  | 'completed'
  | 'stale'
  | 'failed'
  | 'running'
  | 'ready'
  | 'waiting'
  | 'needs_selection'
  | 'needs_settings'
  | 'needs_files'
  | 'incompatible'
  | 'unavailable';

export interface WorkflowFileView {
  id: string;
  name: string;
  group: FileGroup;
  sizeBytes: number;
  pageCount: number;
}

export interface StepView {
  id: string;
  position: number;
  tool: string;
  name: string;
  icon: string;
  iconColor: string;
  settings: Record<string, unknown>;
  input: WorkflowStepInput;
  state: StepState;
  /** Why the step cannot run yet, and what to do (shown on the card). */
  message: string | null;
  /** Passwords to ask for when the step runs. */
  secrets: string[];
  inputFiles: WorkflowFileView[] | null;
  extraFiles: WorkflowFileView[];
  outputs: WorkflowFileView[];
  /** Credits this step will cost if it runs now (null when it is current and will not run). */
  credits: number | null;
  /** The quote depends on page counts not known until earlier steps run. */
  estimate: boolean;
  /** Runs against a labelled sample provider (not charged) or needs an unavailable provider. */
  providerMode: 'live' | 'mock' | 'unavailable' | null;
  creditsCharged: number;
  sessionId: string | null;
  lastOperationId: string | null;
  completedAt: Date | null;
  /** Send for Signature: billed by the signing flow, not as a Document Credit charge here. */
  billedBySigning: boolean;
}

export interface ToolCardView {
  slug: string;
  name: string;
  description: string;
  icon: string;
  iconColor: string;
  credits: number | null;
  status:
    | 'available'
    | 'added'
    | 'requires_conversion'
    | 'requires_files'
    | 'unsupported_format'
    | 'unavailable'
    | 'signed_document';
  reason: string | null;
}

export interface WorkflowView {
  id: string;
  workspaceId: string;
  title: string;
  status: Workflow['status'];
  revision: number;
  uiState: Record<string, unknown>;
  sources: WorkflowFileView[];
  sourceDocumentId: string | null;
  savedDocumentId: string | null;
  steps: StepView[];
  /** The latest current file (last completed step, or the source): what the viewer shows. */
  current: { stepId: string | null; files: WorkflowFileView[] };
  tools: ToolCardView[];
  recommended: string[];
  quote: {
    /** Document Credits for steps that still need to run, in order. */
    total: number;
    estimate: boolean;
    /** Send for Signature's listed price (charged by the signing flow). */
    signingCredits: number;
    available: number | null;
    shortfall: number;
    creditsOn: boolean;
    canSpend: boolean;
  };
  /** Steps "Run Entire Workflow" will run next, in order (stops before anything blocked). */
  runPlan: string[];
  expiresAt: Date;
  updatedAt: Date;
}

const fileView = (f: ToolFileRef): WorkflowFileView => ({
  id: f.id,
  name: f.name,
  group: groupOf(f),
  sizeBytes: f.sizeBytes,
  pageCount: f.pageCount,
});

interface ViewContext {
  flags: ToolFlags;
  disabled: string[];
  costs: Awaited<ReturnType<typeof getCreditSettings>>;
  admin: Awaited<ReturnType<typeof getToolsAdmin>>;
  /** The service prices in force and the minimum charge in credits, for step quotes. */
  pricing: ServicePricing;
  minCredits: number;
  providerEnv: ProviderEnv;
  signedSource: boolean;
}

interface Resolved {
  view: StepView;
  /** Files this step's run will use (null until known). */
  files: ToolFileRef[] | null;
  /** Expected page total for estimates. */
  pages: number;
  /** Fresh outputs (null when not current). */
  outputs: ToolFileRef[] | null;
  predicted: { group: FileGroup; multiple: boolean };
  current: boolean;
}

function outputsOf(s: ToolSession | undefined): ToolFileRef[] {
  const o = s?.output;
  if (!o) return [];
  return o.parts?.length ? o.parts : [o];
}

function resolveSteps(
  wf: Workflow,
  rows: WorkflowStepRow[],
  sessions: Map<string, ToolSession>,
  ctx: ViewContext,
): Resolved[] {
  const done: Resolved[] = [];
  for (const row of rows) {
    const def = findTool(row.tool)!;
    const session = row.sessionId ? sessions.get(row.sessionId) : undefined;
    const send = def.slug === SEND_FOR_SIGNATURE;
    const extras = (session?.inputs ?? []).filter((f) => row.extraInputIds.includes(f.id));
    const orderedExtras = row.extraInputIds
      .map((id) => extras.find((f) => f.id === id))
      .filter((f): f is ToolFileRef => Boolean(f));
    let files: ToolFileRef[] | null = null;
    let pages = 0;
    let upstreamGroup: FileGroup = 'pdf';
    let upstreamMany = false;
    let message: string | null = null;
    let state: StepState = 'ready';

    // 1. Where the files come from.
    if (row.input.from === 'source') {
      if (!wf.sources.length) {
        state = 'needs_files';
        message = 'Upload a document first.';
      } else {
        files = wf.sources;
        pages = files.reduce((n, f) => n + f.pageCount, 0);
        upstreamGroup = groupOf(files[0]!);
        upstreamMany = files.length > 1;
      }
    } else {
      const up = done.find((d) => d.view.id === row.input.stepId);
      if (!up) {
        state = 'waiting';
        message = 'The step this one uses was removed.';
      } else {
        pages = up.pages;
        upstreamGroup = up.predicted.group;
        upstreamMany = up.predicted.multiple;
        if (up.current && up.outputs) {
          upstreamGroup = groupOf(up.outputs[0]!);
          upstreamMany = up.outputs.length > 1;
          const picked = row.input.parts;
          if (up.outputs.length > 1 && !picked && !takesMany(def)) {
            state = 'needs_selection';
            message = `Step ${up.view.position + 1} made ${up.outputs.length} files. Choose which one to continue with.`;
          } else {
            const sel = picked ? picked.map((i) => up.outputs![i]).filter(Boolean) : up.outputs;
            if (picked && sel.length !== picked.length) {
              state = 'needs_selection';
              message = 'A chosen file no longer exists. Choose again.';
            } else {
              files = sel as ToolFileRef[];
              pages = files.reduce((n, f) => n + f.pageCount, 0);
            }
          }
        } else {
          state = 'waiting';
          message = `Runs after step ${up.view.position + 1}.`;
        }
      }
    }
    const all = files ? [...files, ...orderedExtras] : null;

    // 2. Is the tool usable on these files?
    const groups = all ? [...new Set(all.map(groupOf))] : [upstreamGroup];
    const ok = accepts(def);
    const bad = groups.find((g) => !ok.includes(g));
    const flagOn = send
      ? Boolean(ctx.flags.document_tools_enabled)
      : toolAvailable(def, ctx.flags, ctx.disabled);
    let mode: StepView['providerMode'] = null;
    if (def.workspace && (ENGINE_TOOLS as string[]).includes(def.workspace)) {
      const p = providerFor(
        def.workspace as EngineTool,
        (all ?? []).map((f) => ({ kind: kindOf(f) })),
        row.settings,
      );
      mode = p ? providerMode(ctx.providerEnv, p) : null;
    }
    if (state === 'ready' || state === 'waiting') {
      if (!flagOn) {
        state = 'unavailable';
        message = 'This tool is switched off right now.';
      } else if (mode === 'unavailable') {
        state = 'unavailable';
        message = 'This tool needs a processing service that is not set up yet.';
      } else if (bad) {
        state = 'incompatible';
        message =
          bad === 'office' || bad === 'image'
            ? `${def.name} needs a PDF. Add “Convert to PDF” before this step.`
            : bad === 'pdf'
              ? `${def.name} does not take PDFs. Use a different tool or reorder the steps.`
              : `${def.name} cannot use this kind of file. Reorder the steps or choose another tool.`;
      } else if ((all?.length ?? 0) > 1 && !takesMany(def)) {
        state = 'needs_selection';
        message = `${def.name} works on one file. Choose which file to use.`;
      } else if (upstreamMany && !files && !takesMany(def) && !row.input.parts) {
        message = 'The step before makes several files. You will choose one after it runs.';
      }
    }
    if (state === 'ready' && def.workspace === 'merge' && (all?.length ?? 0) < 2) {
      state = 'needs_files';
      message = 'Add at least one more PDF to merge with.';
    }
    if (state === 'ready' && send && all && (all.length !== 1 || groupOf(all[0]!) !== 'pdf')) {
      state = 'incompatible';
      message = 'Send for Signature needs one PDF. Choose one file or convert it first.';
    }
    if (state === 'ready' && send && ctx.signedSource && done.length === 0) {
      message = 'This copy is a new, unsigned document. The signed original stays unchanged.';
    }
    const problem =
      state === 'ready' || state === 'waiting' ? settingsProblem(def, row.settings) : null;
    if (problem && state === 'ready') {
      state = 'needs_settings';
      message = problem;
    }

    // 3. Has it already run on exactly these files and settings?
    const outs = outputsOf(session);
    let current = false;
    if (row.status === 'running') state = 'running';
    else if (row.status === 'completed' && all && outs.length && row.completedFingerprint) {
      current = row.completedFingerprint === fingerprint(def, row.settings, all);
      if (current) {
        state = 'completed';
        message = null;
      } else if (state === 'ready' || state === 'needs_settings') {
        state = state === 'ready' ? 'stale' : state;
        message ??= 'An earlier change means this step needs a new run.';
      }
    } else if (row.status === 'completed' && !all) {
      if (state === 'waiting')
        message = 'An earlier step changed. This step will run again after it.';
    } else if (row.status === 'failed' && state === 'ready') {
      state = 'failed';
      message = row.errorMessage ?? 'This step failed. Nothing was charged for it.';
    }

    // 4. Price (only for work that will still happen).
    const willRun = !current && !send;
    const credits = send
      ? (ctx.costs.serviceCosts.find((c) => c.service === SEND_FOR_SIGNATURE)?.credits ?? null)
      : willRun
        ? mode === 'mock'
          ? 0
          : quoteToolFromPricing(
              ctx.pricing,
              ctx.minCredits,
              def,
              { pages, files: Math.max(1, files?.length ?? 1) },
              ctx.costs,
            )
        : null;
    const predicted = current
      ? {
          group: groupOf(outs[0]!),
          multiple: outs.length > 1,
        }
      : predictOutput(def, row.settings);
    done.push({
      view: {
        id: row.id,
        position: row.position,
        tool: def.slug,
        name: def.name,
        icon: def.icon,
        iconColor: def.iconColor,
        settings: row.settings,
        input: row.input,
        state,
        message,
        secrets: secretsNeeded(def),
        inputFiles: all ? all.map(fileView) : null,
        extraFiles: orderedExtras.map(fileView),
        outputs: current ? outs.map(fileView) : [],
        credits,
        estimate: !files && def.provider !== 'built_in',
        providerMode: mode,
        creditsCharged: row.creditsCharged,
        sessionId: row.sessionId,
        lastOperationId: row.lastOperationId,
        completedAt: current ? row.completedAt : null,
        billedBySigning: send,
      },
      files: all,
      pages,
      outputs: current ? outs : null,
      predicted,
      current,
    });
  }
  return done;
}

const SIGNED_STATUSES = new Set(['completed', 'signed']);

async function viewContext(
  db: Database,
  wf: Workflow,
  opts: { env?: AppEnv; providerEnv?: ProviderEnv },
): Promise<ViewContext> {
  const env = opts.env ?? 'development';
  const [flags, admin, costs, pricing, usd] = await Promise.all([
    getToolFlags(db, env),
    getToolsAdmin(db),
    getCreditSettings(db),
    activeServicePricing(db),
    activeUsdRate(db),
  ]);
  const minCredits = usd
    ? minimumCredits(pricing.minChargeMinor.USD ?? 0, creditPriceMinor(usd))
    : 0;
  let signedSource = false;
  if (wf.sourceDocumentId) {
    const [d] = await db
      .select({ status: schema.documents.status })
      .from(schema.documents)
      .where(eq(schema.documents.id, wf.sourceDocumentId))
      .limit(1)
      .catch(() => [] as { status: string }[]);
    signedSource = Boolean(d && SIGNED_STATUSES.has(String(d.status)));
  }
  return {
    flags,
    disabled: admin.disabled,
    costs,
    admin,
    pricing,
    minCredits,
    providerEnv: opts.providerEnv ?? { appEnv: env },
    signedSource,
  };
}

/** Tool gallery for the current file: price, and why a tool can't be used (never hidden). */
function toolCards(current: ToolFileRef[], steps: Resolved[], ctx: ViewContext): ToolCardView[] {
  const groups = [...new Set(current.map(groupOf))];
  return WORKFLOW_TOOLS.map((def): ToolCardView => {
    const send = def.slug === SEND_FOR_SIGNATURE;
    const cost =
      ctx.costs.serviceCosts.find((c) => c.service === def.slug)?.credits ?? def.plannedCredits;
    const base = {
      slug: def.slug,
      name: def.name,
      description: def.description,
      icon: def.icon,
      iconColor: def.iconColor,
      credits: cost ?? null,
    };
    const on = send
      ? ctx.flags.document_tools_enabled
      : toolAvailable(def, ctx.flags, ctx.disabled);
    if (!on) return { ...base, status: 'unavailable', reason: 'Switched off right now.' };
    if (def.workspace && (ENGINE_TOOLS as string[]).includes(def.workspace)) {
      const p = providerFor(
        def.workspace as EngineTool,
        current.map((f) => ({ kind: kindOf(f) })),
        def.workspace === 'from_pdf' ? { format: 'docx' } : {},
      );
      if (p && providerMode(ctx.providerEnv, p) === 'unavailable')
        return {
          ...base,
          status: 'unavailable',
          reason: 'Needs a processing service that is not set up yet.',
        };
    }
    if (steps.some((s) => s.view.tool === def.slug && !s.current))
      return { ...base, status: 'added', reason: 'Already in your workflow.' };
    if (!current.length)
      return { ...base, status: 'requires_files', reason: 'Upload a document first.' };
    const ok = accepts(def);
    const bad = groups.find((g) => !ok.includes(g));
    if (bad === 'office' || bad === 'image')
      return { ...base, status: 'requires_conversion', reason: 'Convert to PDF first.' };
    if (bad) return { ...base, status: 'unsupported_format', reason: 'Not for this kind of file.' };
    if (def.workspace === 'merge' && current.length < 2)
      return { ...base, status: 'available', reason: 'You will add the other PDFs next.' };
    if (ctx.signedSource && !send && steps.every((s) => !s.current))
      return {
        ...base,
        status: 'signed_document',
        reason: 'Works on a copy. The signed original never changes.',
      };
    return { ...base, status: 'available', reason: null };
  });
}

/** Context-aware suggestions from file metadata only (no document content, no AI). */
function recommend(current: ToolFileRef[], steps: Resolved[], ctx: ViewContext): string[] {
  const used = new Set(steps.map((s) => s.view.tool));
  const g = current[0] ? groupOf(current[0]) : null;
  let list: string[];
  if (!g) list = ['merge', 'compress', 'edit'];
  else if (g === 'office' || g === 'image') list = ['convert-to-pdf', 'create-pdf'];
  else if (ctx.signedSource) list = ['compress', 'protect', 'watermark'];
  else {
    const scanned = current.every((f) => f.pageCount > 0 && f.sizeBytes / f.pageCount > 400_000);
    list = scanned
      ? ['ocr', 'edit', 'convert-from-pdf']
      : used.size
        ? ['watermark', 'compress', 'protect', SEND_FOR_SIGNATURE]
        : [SEND_FOR_SIGNATURE, 'protect', 'edit', 'compress'];
    if (current.length > 1) list.unshift('merge');
  }
  return list.filter((t) => !used.has(t)).slice(0, 3);
}

export async function getWorkflowView(
  db: Database,
  actor: ActorContext,
  workflowId: string,
  opts: { env?: AppEnv; providerEnv?: ProviderEnv } = {},
): Promise<WorkflowView> {
  const { wf, steps, sessions } = await loadWorkflow(db, actor, workflowId);
  return buildView(db, actor, wf, steps, sessions, opts);
}

async function buildView(
  db: Database,
  actor: ActorContext,
  wf: Workflow,
  steps: WorkflowStepRow[],
  sessions: Map<string, ToolSession>,
  opts: { env?: AppEnv; providerEnv?: ProviderEnv },
): Promise<WorkflowView> {
  const ctx = await viewContext(db, wf, opts);
  const resolved = resolveSteps(wf, steps, sessions, ctx);
  // The current file is the latest result in an unbroken chain of current steps.
  let current: { stepId: string | null; files: ToolFileRef[] } = {
    stepId: null,
    files: wf.sources,
  };
  for (const r of resolved) {
    if (!r.current || !r.outputs) break;
    current = { stepId: r.view.id, files: r.outputs };
  }
  const runPlan: string[] = [];
  for (const r of resolved) {
    if (r.current) continue;
    if (r.view.billedBySigning) break;
    // A step waiting on an earlier step in the plan can follow it in the same run.
    // (Not after a step that makes several files: the person chooses one first.)
    const up = resolved.find((x) => x.view.id === r.view.input.stepId);
    const waitingOnPlan =
      r.view.state === 'waiting' &&
      r.view.input.from === 'step' &&
      runPlan.includes(r.view.input.stepId!) &&
      !(up?.predicted.multiple && !r.view.input.parts && !takesMany(findTool(r.view.tool)!)) &&
      !settingsProblem(findTool(r.view.tool)!, r.view.settings);
    if (['ready', 'stale', 'failed'].includes(r.view.state) || waitingOnPlan)
      runPlan.push(r.view.id);
    else break;
  }
  const total = resolved
    .filter((r) => !r.current && !r.view.billedBySigning)
    .reduce((n, r) => n + (r.view.credits ?? 0), 0);
  const signing = resolved.find((r) => r.view.billedBySigning)?.view.credits ?? 0;
  const env = opts.env ?? 'development';
  const creditsOn = await isFeatureEnabled(db, 'universal_document_credits_enabled', env);
  let available: number | null = null;
  let canSpend = false;
  if (creditsOn) {
    const access = await withActor(db, actor, (tx) => billingAccess(tx, wf.workspaceId));
    canSpend = access.spend;
    if (access.view || access.spend)
      available = await withBillingSystem(
        db,
        async (tx) => (await docBalances(tx, wf.workspaceId)).totalAvailable,
      );
  }
  return {
    id: wf.id,
    workspaceId: wf.workspaceId,
    title: wf.title,
    status: wf.status,
    revision: wf.revision,
    uiState: wf.uiState,
    sources: wf.sources.map(fileView),
    sourceDocumentId: wf.sourceDocumentId,
    savedDocumentId: wf.savedDocumentId,
    steps: resolved.map((r) => r.view),
    current: { stepId: current.stepId, files: current.files.map(fileView) },
    tools: toolCards(current.files, resolved, ctx),
    recommended: recommend(current.files, resolved, ctx),
    quote: {
      total,
      estimate: resolved.some((r) => !r.current && r.view.estimate),
      signingCredits: signing ?? 0,
      available,
      shortfall: creditsOn && available !== null ? Math.max(0, total - available) : 0,
      creditsOn,
      canSpend,
    },
    runPlan,
    expiresAt: wf.expiresAt,
    updatedAt: wf.updatedAt,
  };
}

// ---------- Running a step ----------

const runSchema = z.object({
  stepId: z.string().uuid(),
  /** Client-generated per click; retries with the same id never process or charge twice. */
  runId: z
    .string()
    .min(8)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** The credits the person saw and approved for this step. */
  maxCredits: z.number().int().min(0).optional(),
  secrets: z.record(z.string(), z.string().max(128)).optional(),
});

export interface StepRunResult {
  view: WorkflowView;
  stepId: string;
  ok: boolean;
  /** Already current: nothing was processed or charged. */
  skipped?: boolean;
  replay?: boolean;
  creditsCharged: number;
  error?: string;
}

async function ensureStepSession(
  db: Database,
  actor: ActorContext,
  wf: Workflow,
  row: WorkflowStepRow,
  sessions: Map<string, ToolSession>,
): Promise<ToolSession> {
  const existing = row.sessionId ? sessions.get(row.sessionId) : undefined;
  if (existing && !existing.deletedAt) return existing;
  const limits = await getWorkflowLimits(db);
  const created = await createToolSession(
    db,
    actor,
    { workspaceId: wf.workspaceId, tool: row.tool, title: wf.title },
    { ...DEFAULT_TOOL_LIMITS, retentionHours: limits.retentionDays * 24 },
  );
  return withActor(db, actor, async (tx) => {
    const [s] = await tx
      .update(schema.documentToolSessions)
      .set({
        draft: { ...created.draft, workflowId: wf.id, stepId: row.id },
        sourceDocumentId: wf.sourceDocumentId,
      })
      .where(eq(schema.documentToolSessions.id, created.id))
      .returning();
    await tx
      .update(schema.documentWorkflowSteps)
      .set({ sessionId: created.id, updatedAt: new Date() })
      .where(eq(schema.documentWorkflowSteps.id, row.id));
    sessions.set(s!.id, s!);
    return s!;
  });
}

/**
 * Puts exactly `carried` (plus this step's own extra files) into the step session, copying bytes
 * so each session owns its files. Unchanged files are kept.
 */
async function syncStepInputs(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  session: ToolSession,
  row: WorkflowStepRow,
  carried: ToolFileRef[],
): Promise<ToolSession> {
  const extras = session.inputs.filter((f) => row.extraInputIds.includes(f.id));
  const oldCarried = session.inputs.filter((f) => !row.extraInputIds.includes(f.id));
  const same =
    oldCarried.length === carried.length &&
    oldCarried.every((f, i) => f.sha256 === carried[i]!.sha256);
  if (same) return session;
  const fresh: ToolFileRef[] = [];
  for (const src of carried) {
    const bytes = await readRef(storage, src);
    const id = randomUUID();
    const ext = src.contentType ? (kindOf(src) === 'jpeg' ? 'jpg' : kindOf(src)) : 'pdf';
    const key = `ws/${session.workspaceId}/tools/${session.id}/in/${id}.${ext}`;
    await storage.put(key, bytes, src.contentType ?? 'application/pdf');
    const {
      operationId: _o,
      parts: _p,
      ...plain
    } = src as ToolFileRef & {
      operationId?: string;
      parts?: unknown;
    };
    fresh.push({ ...plain, id, key });
  }
  const s = await withActor(db, actor, async (tx) => {
    const [r] = await tx
      .update(schema.documentToolSessions)
      .set({ inputs: [...fresh, ...extras], updatedAt: new Date() })
      .where(eq(schema.documentToolSessions.id, session.id))
      .returning();
    return r!;
  });
  for (const f of oldCarried) await storage.delete(f.key).catch(() => undefined);
  return s;
}

/**
 * Runs one step on its current input ("Run Current Tool"; "Run Entire Workflow" calls this for
 * each step of `runPlan` in turn, one request each). A step that is already current is skipped
 * without charge. A failed run records the failure on the step and charges nothing.
 */
export async function runWorkflowStep(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  raw: unknown,
  meta: Meta = {},
  opts: RunOptions = {},
): Promise<StepRunResult> {
  const input = runSchema.parse(raw);
  const { wf, steps, sessions } = await loadWorkflow(db, actor, workflowId);
  const row = steps.find((s) => s.id === input.stepId);
  if (!row) throw new AppError('not_found', 'Step not found');
  const def = findTool(row.tool)!;
  if (def.slug === SEND_FOR_SIGNATURE)
    throw new AppError('invalid', 'Use “Send for Signature” to continue to the signing steps.');
  const ctx = await viewContext(db, wf, opts);
  const resolved = resolveSteps(wf, steps, sessions, ctx);
  const r = resolved.find((x) => x.view.id === row.id)!;
  const view = () => getWorkflowView(db, actor, wf.id, opts);
  if (r.current)
    return { view: await view(), stepId: row.id, ok: true, skipped: true, creditsCharged: 0 };
  if (r.view.state === 'running' && row.startedAt && Date.now() - row.startedAt.getTime() < 120_000)
    throw new AppError('conflict', 'This step is already running.');
  if (!['ready', 'stale', 'failed', 'running'].includes(r.view.state) || !r.files)
    throw new AppError('invalid', r.view.message ?? 'This step cannot run yet.');
  for (const k of secretsNeeded(def))
    if (!input.secrets?.[k] && (row.settings.mode ?? 'protect') !== 'unlock')
      throw new AppError('invalid', 'Enter the password for this step.');

  let session = await ensureStepSession(db, actor, wf, row, sessions);
  const carried = r.files.filter((f) => !row.extraInputIds.includes(f.id));
  session = await syncStepInputs(db, storage, actor, session, row, carried);
  const files = [
    ...session.inputs.filter((f) => !row.extraInputIds.includes(f.id)),
    ...row.extraInputIds
      .map((id) => session.inputs.find((f) => f.id === id))
      .filter((f): f is ToolFileRef => Boolean(f)),
  ];
  const params = runParams(def, row.settings, input.secrets);
  if (def.workspace === 'merge') {
    const main = files.filter((f) => !row.extraInputIds.includes(f.id));
    const extra = files.filter((f) => row.extraInputIds.includes(f.id));
    const at = Math.min(Math.max(0, Number(row.settings.mainPosition ?? 0) | 0), extra.length);
    params.order = [...extra.slice(0, at), ...main, ...extra.slice(at)].map((f) => f.id);
    delete params.mainPosition;
  }
  const fp = fingerprint(def, row.settings, [
    ...carried,
    ...row.extraInputIds.map((id) => session.inputs.find((f) => f.id === id)!).filter(Boolean),
  ]);
  await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentWorkflowSteps)
      .set({ status: 'running', startedAt: new Date(), errorMessage: null, updatedAt: new Date() })
      .where(eq(schema.documentWorkflowSteps.id, row.id)),
  );
  try {
    const res = await runTool(
      db,
      storage,
      actor,
      session.id,
      { params, payment: 'credits', runId: input.runId },
      meta,
      {
        ...opts,
        link: { workflowId: wf.id, stepId: row.id },
        ...(input.maxCredits !== undefined ? { maxCredits: input.maxCredits } : {}),
      },
    );
    const charged = res.creditsCharged ?? 0;
    await withActor(db, actor, async (tx) => {
      await tx
        .update(schema.documentWorkflowSteps)
        .set({
          status: 'completed',
          completedFingerprint: fp,
          lastOperationId: res.operation.id,
          creditsQuoted: res.operation.creditsQuoted,
          creditsCharged: res.replay ? row.creditsCharged : row.creditsCharged + charged,
          inputFiles: res.operation.inputFiles,
          inputPages: res.operation.inputPages,
          outputFiles: res.operation.outputFiles ?? 1,
          errorCategory: null,
          errorMessage: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.documentWorkflowSteps.id, row.id));
      await touchWorkflow(tx, wf.id);
    });
    const v = await view();
    await settleStatus(db, actor, v);
    return {
      view: await view(),
      stepId: row.id,
      ok: true,
      ...(res.replay ? { replay: true } : {}),
      creditsCharged: res.replay ? 0 : charged,
    };
  } catch (err) {
    const msg = err instanceof AppError ? err.message : 'Processing failed. Nothing was charged.';
    // A price change is not a failure of the step: the person reviews the new quote.
    const priceChanged = err instanceof AppError && err.code === 'conflict';
    await withActor(db, actor, async (tx) => {
      await tx
        .update(schema.documentWorkflowSteps)
        .set({
          status: priceChanged ? (row.status === 'running' ? 'pending' : row.status) : 'failed',
          errorCategory: priceChanged
            ? null
            : err instanceof AppError
              ? 'invalid_input'
              : 'processing_error',
          errorMessage: priceChanged ? null : msg.slice(0, 300),
          updatedAt: new Date(),
        })
        .where(eq(schema.documentWorkflowSteps.id, row.id));
    });
    if (priceChanged) throw err;
    const v = await view();
    await settleStatus(db, actor, v);
    return { view: await view(), stepId: row.id, ok: false, creditsCharged: 0, error: msg };
  }
}

async function touchWorkflow(tx: Parameters<Parameters<typeof withActor>[2]>[0], id: string) {
  await tx
    .update(schema.documentWorkflows)
    .set({ updatedAt: new Date() })
    .where(eq(schema.documentWorkflows.id, id));
}

/** Stores the overall status (for history lists) from the derived step states. */
async function settleStatus(db: Database, actor: ActorContext, v: WorkflowView) {
  const work = v.steps.filter((s) => !s.billedBySigning);
  const status: Workflow['status'] = !work.length
    ? 'draft'
    : work.every((s) => s.state === 'completed')
      ? 'completed'
      : work.some((s) => s.state === 'failed')
        ? work.some((s) => s.state === 'completed')
          ? 'partial'
          : 'failed'
        : work.some((s) => s.state === 'completed')
          ? 'partial'
          : 'draft';
  if (status === v.status) return;
  const limits = await getWorkflowLimits(db);
  await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentWorkflows)
      .set({
        status,
        completedAt: status === 'completed' ? new Date() : null,
        expiresAt: expiry(limits),
      })
      .where(eq(schema.documentWorkflows.id, v.id)),
  );
}

// ---------- Extra files for one step (Merge) ----------

export async function addStepFile(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  stepId: string,
  input: { filename: string; bytes: Uint8Array; sourceDocumentId?: string },
  limits: UploadLimits,
): Promise<WorkflowView> {
  const { wf, steps, sessions } = await loadWorkflow(db, actor, workflowId);
  const row = steps.find((s) => s.id === stepId);
  if (!row) throw new AppError('not_found', 'Step not found');
  const def = findTool(row.tool)!;
  if (!takesMany(def)) throw new AppError('invalid', `${def.name} works on one file.`);
  const session = await ensureStepSession(db, actor, wf, row, sessions);
  const before = new Set(session.inputs.map((f) => f.id));
  const after = await addToolInput(db, storage, actor, session.id, input, limits);
  const added = after.inputs.find((f) => !before.has(f.id))!;
  await withActor(db, actor, async (tx) => {
    const [cur] = await tx
      .select({ extra: schema.documentWorkflowSteps.extraInputIds })
      .from(schema.documentWorkflowSteps)
      .where(eq(schema.documentWorkflowSteps.id, row.id))
      .for('update');
    await tx
      .update(schema.documentWorkflowSteps)
      .set({ extraInputIds: [...(cur?.extra ?? []), added.id], updatedAt: new Date() })
      .where(eq(schema.documentWorkflowSteps.id, row.id));
    await touchWorkflow(tx, wf.id);
  });
  return getWorkflowView(db, actor, wf.id);
}

export async function addStepFileFromDocument(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  stepId: string,
  documentId: string,
  limits: UploadLimits,
  meta: Meta = {},
) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const file = await readDocumentFile(db, storage, actor, documentId, meta);
  return addStepFile(
    db,
    storage,
    actor,
    workflowId,
    stepId,
    { filename: file.filename, bytes: file.bytes, sourceDocumentId: documentId },
    limits,
  );
}

export async function removeStepFile(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  stepId: string,
  fileId: string,
): Promise<WorkflowView> {
  const { wf, steps } = await loadWorkflow(db, actor, workflowId);
  const row = steps.find((s) => s.id === stepId);
  if (!row?.sessionId || !row.extraInputIds.includes(fileId))
    throw new AppError('not_found', 'File not found');
  await removeToolInput(db, storage, actor, row.sessionId, fileId);
  await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentWorkflowSteps)
      .set({ extraInputIds: row.extraInputIds.filter((x) => x !== fileId), updatedAt: new Date() })
      .where(eq(schema.documentWorkflowSteps.id, row.id)),
  );
  return getWorkflowView(db, actor, wf.id);
}

// ---------- Files: viewer and downloads ----------

/** Reads a source file, a step input or a step output. Only the workflow's owner can. */
export async function readWorkflowFile(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  fileId: string,
): Promise<{ bytes: Uint8Array; name: string; contentType: string }> {
  const { wf, steps, sessions } = await loadWorkflow(db, actor, workflowId);
  const refs: ToolFileRef[] = [...wf.sources];
  for (const s of steps) {
    const session = s.sessionId ? sessions.get(s.sessionId) : undefined;
    if (session) refs.push(...session.inputs, ...outputsOf(session));
  }
  const ref = refs.find((f) => f.id === fileId);
  if (!ref) throw new AppError('not_found', 'File not found');
  return {
    bytes: await readRef(storage, ref),
    name: ref.name,
    contentType: ref.contentType ?? 'application/pdf',
  };
}

/** All files of the latest result (e.g. every Split part) in one ZIP, for "Download all". */
export async function zipWorkflowResults(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  opts: { env?: AppEnv; providerEnv?: ProviderEnv } = {},
): Promise<{ bytes: Uint8Array; name: string }> {
  const v = await getWorkflowView(db, actor, workflowId, opts);
  if (!v.current.stepId || !v.current.files.length)
    throw new AppError('not_found', 'Nothing has been processed yet.');
  const zip = new JSZip();
  const used = new Set<string>();
  for (const f of v.current.files) {
    const file = await readWorkflowFile(db, storage, actor, workflowId, f.id);
    let name = file.name.replace(/[\\/]/g, '_');
    for (let i = 2; used.has(name.toLowerCase()); i++)
      name = file.name.replace(/(\.[^.]*)?$/, (ext) => ` (${i})${ext}`);
    used.add(name.toLowerCase());
    zip.file(name, file.bytes);
  }
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return { bytes, name: `${(v.title || 'results').slice(0, 100)}.zip` };
}

// ---------- Save to Documents / Send for Signature ----------

/**
 * Saves the latest current result (or a source file when nothing has run) as a new, unsigned
 * document. With `forSigning`, the existing Send for Signature wizard opens on it; the signing
 * request is billed there, once, and only when it is actually sent.
 */
export async function saveWorkflowResult(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  input: { fileId?: string; title?: string; forSigning?: boolean },
  limits: { maxBytes: number; maxPages: number },
  meta: Meta = {},
  opts: { env?: AppEnv; providerEnv?: ProviderEnv } = {},
): Promise<{ documentId: string; created: boolean; href: string }> {
  const v = await getWorkflowView(db, actor, workflowId, opts);
  const { wf, steps, sessions } = await loadWorkflow(db, actor, workflowId);
  const pending = v.steps.filter((s) => !s.billedBySigning && s.state !== 'completed');
  if (input.forSigning && pending.length)
    throw new AppError(
      'invalid',
      `Run the remaining steps first (${pending.map((s) => s.name).join(', ')}).`,
    );
  const files = v.current.files;
  const fileId = input.fileId ?? (files.length === 1 ? files[0]!.id : undefined);
  const chosen = files.find((f) => f.id === fileId);
  if (!chosen) throw new AppError('invalid', 'Choose which file to use.');
  if (input.forSigning && chosen.group !== 'pdf')
    throw new AppError('invalid', 'Send for Signature needs a PDF. Convert the file first.');
  let result: { documentId: string; created: boolean };
  const stepRow = steps.find((s) => s.id === v.current.stepId);
  if (stepRow?.sessionId) {
    const session = sessions.get(stepRow.sessionId)!;
    const outs = outputsOf(session);
    const part = session.output?.parts?.length
      ? outs.findIndex((f) => f.id === chosen.id)
      : undefined;
    result = await saveToolOutputAsDocument(
      db,
      storage,
      actor,
      session.id,
      {
        ...(input.title ? { title: input.title } : {}),
        ...(part !== undefined && part >= 0 ? { part } : {}),
      },
      limits,
      meta,
    );
  } else {
    const ref = wf.sources.find((f) => f.id === chosen.id)!;
    if (groupOf(ref) !== 'pdf')
      throw new AppError('invalid', 'Only PDFs can be saved as documents. Convert the file first.');
    const bytes = await readRef(storage, ref);
    const { id } = await createDocumentFromUpload(
      db,
      storage,
      actor,
      {
        workspaceId: wf.workspaceId,
        title: (input.title?.trim() || ref.name.replace(/\.pdf$/i, '')).slice(0, 200),
        documentType: 'other',
        filename: ref.name,
        bytes,
      },
      limits,
      meta,
    );
    result = { documentId: id, created: true };
  }
  await withActor(db, actor, async (tx) => {
    await tx
      .update(schema.documentWorkflows)
      .set({ savedDocumentId: result.documentId, updatedAt: new Date() })
      .where(eq(schema.documentWorkflows.id, wf.id));
    await recordAudit(tx, {
      workspaceId: wf.workspaceId,
      actorUserId: actor.userId,
      action: input.forSigning ? 'document_workflow.sent_to_signing' : 'document_workflow.saved',
      targetType: 'document',
      targetId: result.documentId,
      metadata: {
        workflow: wf.id,
        step: v.current.stepId,
        file: chosen.id,
        ...(wf.sourceDocumentId ? { sourceDocument: wf.sourceDocumentId } : {}),
      },
      ...meta,
    });
  });
  return {
    ...result,
    href: input.forSigning
      ? `/app/documents/${result.documentId}/prepare/signers`
      : `/app/documents/${result.documentId}`,
  };
}

// ---------- History, delete, cleanup ----------

export interface WorkflowHistoryRow {
  id: string;
  title: string;
  status: Workflow['status'];
  tools: string[];
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  creditsCharged: number;
  outputFiles: number;
  sourceDocumentId: string | null;
}

export async function listWorkflows(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  limit = 50,
): Promise<WorkflowHistoryRow[]> {
  return withActor(db, actor, async (tx) => {
    const rows = await tx
      .select()
      .from(schema.documentWorkflows)
      .where(
        and(
          eq(schema.documentWorkflows.workspaceId, workspaceId),
          eq(schema.documentWorkflows.createdBy, actor.userId),
          isNull(schema.documentWorkflows.deletedAt),
        ),
      )
      .orderBy(desc(schema.documentWorkflows.updatedAt))
      .limit(Math.min(limit, 200));
    if (!rows.length) return [];
    const steps = await tx
      .select()
      .from(schema.documentWorkflowSteps)
      .where(
        inArray(
          schema.documentWorkflowSteps.workflowId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(schema.documentWorkflowSteps.position));
    return rows.map((r) => {
      const own = steps.filter((s) => s.workflowId === r.id);
      return {
        id: r.id,
        title: r.title,
        status: r.status,
        tools: own.map((s) => s.tool),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        completedAt: r.completedAt,
        creditsCharged: own.reduce((n, s) => n + s.creditsCharged, 0),
        outputFiles: own
          .filter((s) => s.status === 'completed')
          .reduce((n, s) => n + s.outputFiles, 0),
        sourceDocumentId: r.sourceDocumentId,
      };
    });
  });
}

/** Removes a workflow and its working files. Saved documents and usage records are kept. */
export async function deleteWorkflow(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
) {
  const { wf, steps } = await loadWorkflow(db, actor, workflowId);
  if (steps.some((s) => s.status === 'running'))
    throw new AppError('conflict', 'A step is running. Wait for it to finish.');
  await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentWorkflows)
      .set({ deletedAt: new Date(), sources: [], updatedAt: new Date() })
      .where(eq(schema.documentWorkflows.id, wf.id)),
  );
  for (const f of wf.sources) await storage.delete(f.key).catch(() => undefined);
  for (const s of steps)
    if (s.sessionId)
      await deleteToolSession(db, storage, actor, s.sessionId).catch(() => undefined);
}

/** Removes this person's expired workflows (runs when they open the workspace). */
export async function purgeExpiredWorkflows(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workspaceId: string,
): Promise<number> {
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select({ id: schema.documentWorkflows.id })
      .from(schema.documentWorkflows)
      .where(
        and(
          eq(schema.documentWorkflows.workspaceId, workspaceId),
          eq(schema.documentWorkflows.createdBy, actor.userId),
          isNull(schema.documentWorkflows.deletedAt),
          lt(schema.documentWorkflows.expiresAt, new Date()),
        ),
      )
      .limit(20),
  );
  for (const r of rows) await deleteWorkflow(db, storage, actor, r.id).catch(() => undefined);
  return rows.length;
}

// ---------- Presets ----------

const presetSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scope: z.enum(['personal', 'workspace']).default('personal'),
});

async function getPreset(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  presetId: string,
): Promise<PresetDef> {
  const builtIn = BUILT_IN_PRESETS.find((p) => p.id === presetId);
  if (builtIn) return builtIn;
  if (!uuid.safeParse(presetId).success) throw new AppError('not_found', 'Preset not found');
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentWorkflowPresets)
      .where(
        and(
          eq(schema.documentWorkflowPresets.id, presetId),
          eq(schema.documentWorkflowPresets.workspaceId, workspaceId),
          isNull(schema.documentWorkflowPresets.deletedAt),
        ),
      )
      .limit(1),
  );
  if (!row) throw new AppError('not_found', 'Preset not found');
  return { id: row.id, name: row.name, description: '', steps: row.steps };
}

export async function listWorkflowPresets(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
): Promise<(PresetDef & { builtIn: boolean; scope: string; mine: boolean })[]> {
  await requireCreate(db, actor, workspaceId);
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentWorkflowPresets)
      .where(
        and(
          eq(schema.documentWorkflowPresets.workspaceId, workspaceId),
          isNull(schema.documentWorkflowPresets.deletedAt),
        ),
      )
      .orderBy(asc(schema.documentWorkflowPresets.name)),
  );
  return [
    ...BUILT_IN_PRESETS.map((p) => ({ ...p, builtIn: true, scope: 'built_in', mine: false })),
    ...rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.steps.map((s) => findTool(s.tool)?.name ?? s.tool).join(' → '),
      steps: r.steps,
      builtIn: false,
      scope: r.scope,
      mine: r.createdBy === actor.userId,
    })),
  ];
}

/** Saves a workflow's tools and settings (never files or passwords) as a reusable preset. */
export async function saveWorkflowPreset(
  db: Database,
  actor: ActorContext,
  workflowId: string,
  raw: unknown,
): Promise<WorkflowPreset> {
  const input = presetSchema.parse(raw);
  const { wf, steps } = await loadWorkflow(db, actor, workflowId);
  if (!steps.length) throw new AppError('invalid', 'Add at least one tool first.');
  try {
    return await withActor(db, actor, async (tx) => {
      const [row] = await tx
        .insert(schema.documentWorkflowPresets)
        .values({
          workspaceId: wf.workspaceId,
          createdBy: actor.userId,
          scope: input.scope,
          name: input.name,
          steps: steps.map((s) => ({ tool: s.tool, settings: stripSecrets(s.settings) })),
        })
        .returning();
      return row!;
    });
  } catch (err) {
    if (
      String(
        (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string }).code,
      ) === '23505'
    )
      throw new AppError('conflict', 'You already have a preset with that name.');
    throw err;
  }
}

export async function deleteWorkflowPreset(db: Database, actor: ActorContext, presetId: string) {
  if (!uuid.safeParse(presetId).success) throw new AppError('not_found', 'Preset not found');
  const rows = await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentWorkflowPresets)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(schema.documentWorkflowPresets.id, presetId),
          eq(schema.documentWorkflowPresets.createdBy, actor.userId),
          isNull(schema.documentWorkflowPresets.deletedAt),
        ),
      )
      .returning({ id: schema.documentWorkflowPresets.id }),
  );
  if (!rows.length) throw new AppError('not_found', 'Preset not found');
}

/** Starts a new workflow from an earlier result ("Restore / branch", spec 34.5). */
export async function branchWorkflow(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workflowId: string,
  fileId: string,
  limits: UploadLimits,
): Promise<Workflow> {
  const { wf } = await loadWorkflow(db, actor, workflowId);
  const file = await readWorkflowFile(db, storage, actor, workflowId, fileId);
  const next = await createWorkflow(db, actor, { workspaceId: wf.workspaceId, title: wf.title });
  return addWorkflowSource(
    db,
    storage,
    actor,
    next.id,
    {
      filename: file.name,
      bytes: file.bytes,
      ...(wf.sourceDocumentId ? { sourceDocumentId: wf.sourceDocumentId } : {}),
    },
    limits,
  );
}

export type { WorkflowStepInput };
