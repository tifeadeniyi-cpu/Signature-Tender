import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import type { ToolFileRef, ToolOutputRef } from '@st/db/schema';
import { recordAudit } from '../audit';
import { getConfigValue, isFeatureEnabled, type AppEnv } from '../config';
import { createDocumentFromUpload, inspectPdf, readDocumentFile } from '../documents';
import { AppError } from '../errors';
import type { ObjectStorage } from '../storage';
import { getMembership } from '../workspaces';
import {
  DEFAULT_TOOLS_ADMIN,
  DOCUMENT_TOOL_FLAGS,
  TOOLS,
  WORKSPACE_TOOLS,
  findTool,
  workspaceFlag,
  type ToolDef,
  type ToolFlags,
  type ToolsAdminSettings,
  type WorkspaceTool,
} from './catalog';
import { withBillingSystem } from '@st/db';
import type { CreditSettings } from '../credits/rates';
import { quoteService, type ServicePricing, type UsageUnits } from '../credits/pricing';
import { pdfToText } from './convert';
import {
  activeServicePricing,
  quoteServiceCredits,
  billingAccess,
  buyRateFor,
  docBalances,
  getCreditSettings,
  redeemDocumentCredits,
  releaseDocumentCredits,
  reserveDocumentCredits,
} from '../credits/service';
import {
  getProviderSettings,
  guardProvider,
  logProviderUsage,
  providerMode,
  type ProviderEnv,
} from '../providers';
import {
  ENGINE_TOOLS,
  engineSchemas,
  providerFor,
  runEngine,
  type EngineTool,
  type ProviderCall,
} from './engine';
import { IMAGE_KINDS, KIND_MIME, detectKind, type FileKind } from './convert';
import { isEncrypted } from './protect';
import { COMPRESSION_LEVELS, compressPdf } from './compress';
import {
  composePages,
  everyNPages,
  everyPage,
  mergePdfs,
  parseRanges,
  splitPdf,
  type PageRange,
} from './pdf-ops';

type Meta = { ipAddress?: string | null; userAgent?: string | null };

export interface ToolLimits {
  maxFiles: number;
  maxTotalMb: number;
  maxPages: number;
  retentionHours: number;
}
export const DEFAULT_TOOL_LIMITS: ToolLimits = {
  maxFiles: 20,
  maxTotalMb: 60,
  maxPages: 500,
  retentionHours: 24,
};

export async function getToolLimits(db: Database): Promise<ToolLimits> {
  const v = await getConfigValue<Partial<ToolLimits>>(db, 'document_tools.limits', {});
  return { ...DEFAULT_TOOL_LIMITS, ...v };
}

/** Every Document Tools flag for this environment. */
export async function getToolFlags(db: Database, env: AppEnv): Promise<ToolFlags> {
  const entries = await Promise.all(
    DOCUMENT_TOOL_FLAGS.map(async (k) => [k, await isFeatureEnabled(db, k, env)] as const),
  );
  return Object.fromEntries(entries);
}

/** Throws not_found (the module looks absent) unless the module and the tool's flag are on. */
export function assertToolEnabled(flags: ToolFlags, tool?: WorkspaceTool) {
  if (!flags.document_tools_enabled) throw new AppError('not_found', 'Not found');
  if (tool && !flags[workspaceFlag(tool)])
    throw new AppError('not_found', 'This tool is not available.');
}

export type ToolSession = typeof schema.documentToolSessions.$inferSelect;
export type ToolOperation = typeof schema.documentToolOperations.$inferSelect;

const uuid = z.string().uuid();

async function requireCreate(db: Database, actor: ActorContext, workspaceId: string) {
  const m = await getMembership(db, actor, workspaceId);
  if (!m.permissions.includes('documents.create'))
    throw new AppError('forbidden', 'Your role cannot create documents.');
  return m;
}

export async function createToolSession(
  db: Database,
  actor: ActorContext,
  input: { workspaceId: string; tool: string; title?: string; inputs?: ToolFileRef[] },
  limits: ToolLimits = DEFAULT_TOOL_LIMITS,
): Promise<ToolSession> {
  // `tool` is a catalog slug (e.g. 'page-numbers') or, for older callers, a workspace name.
  const def =
    findTool(input.tool) ??
    ((WORKSPACE_TOOLS as readonly string[]).includes(input.tool)
      ? TOOLS.find((t) => t.workspace === input.tool)
      : undefined);
  if (!def?.workspace || !def.built) throw new AppError('invalid', 'Unknown tool.');
  await requireCreate(db, actor, input.workspaceId);
  const title = (input.title ?? '').trim().slice(0, 200) || 'Untitled';
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .insert(schema.documentToolSessions)
      .values({
        workspaceId: input.workspaceId,
        createdBy: actor.userId,
        tool: def.workspace!,
        title,
        draft: { slug: def.slug },
        ...(input.inputs ? { inputs: input.inputs } : {}),
        expiresAt: new Date(Date.now() + limits.retentionHours * 3600_000),
      })
      .returning();
    return row!;
  });
}

export async function getToolSession(
  db: Database,
  actor: ActorContext,
  sessionId: string,
): Promise<ToolSession> {
  if (!uuid.safeParse(sessionId).success) throw new AppError('not_found', 'Session not found');
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentToolSessions)
      .where(
        and(
          eq(schema.documentToolSessions.id, sessionId),
          isNull(schema.documentToolSessions.deletedAt),
        ),
      ),
  );
  if (!row) throw new AppError('not_found', 'Session not found');
  if (row.expiresAt.getTime() < Date.now())
    throw new AppError('not_found', 'This session has expired. Start again.');
  return row;
}

export function sha256(b: Uint8Array) {
  return createHash('sha256').update(b).digest('hex');
}

export function safeName(name: string) {
  return name.replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'document.pdf';
}

export const IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Adds a file to a session after validating it (by its bytes, not its name) against what the
 * tool accepts and the session's limits.
 */
export async function addToolInput(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  input: { filename: string; bytes: Uint8Array; sourceDocumentId?: string },
  limits: ToolLimits & { maxBytes: number; maxPagesPerFile: number },
): Promise<ToolSession> {
  const session = await getToolSession(db, actor, sessionId);
  const def = sessionTool(session);
  const single = !(def.multiple || session.tool === 'merge');
  const maxFiles = def.aiAction === 'compare' ? 2 : limits.maxFiles;
  if (single && session.inputs.length >= 1)
    throw new AppError('invalid', 'This tool works on one file. Remove the current file first.');
  if (session.inputs.length >= maxFiles)
    throw new AppError('invalid', `Add at most ${maxFiles} files.`);
  if (input.bytes.byteLength === 0) throw new AppError('invalid', 'The file is empty.');
  const kind = await detectKind(input.bytes, input.filename);
  const accepts = def.accepts.length ? def.accepts : ['pdf'];
  const group =
    kind === 'pdf' ? 'pdf' : kind && IMAGE_KINDS.includes(kind) ? 'image' : kind ? 'office' : null;
  // Create PDF also takes PDFs so they can be combined with images and Office files.
  const allowed =
    group && (accepts.includes(group as 'pdf') || (group === 'pdf' && session.tool === 'create'));
  if (!allowed) {
    const what = accepts
      .map((a) =>
        a === 'pdf' ? 'PDF' : a === 'image' ? 'JPG or PNG' : 'Word, Excel or PowerPoint',
      )
      .join(', ');
    throw new AppError('invalid', `This tool accepts ${what} files.`);
  }
  let pageCount = 1;
  let hash: string;
  if (kind === 'pdf') {
    if (session.tool === 'protect' && (await isEncrypted(input.bytes))) {
      // Unlock takes a protected PDF, which cannot be inspected until the password is given.
      if (input.bytes.byteLength > limits.maxBytes)
        throw new AppError(
          'invalid',
          `The file is larger than ${Math.round(limits.maxBytes / 1048576)} MB.`,
        );
      pageCount = 0;
      hash = sha256(input.bytes);
    } else {
      const info = await inspectPdf(input.bytes, {
        maxBytes: limits.maxBytes,
        maxPages: limits.maxPagesPerFile,
      });
      pageCount = info.pageCount;
      hash = info.sha256;
    }
  } else {
    const max = kind === 'png' || kind === 'jpeg' ? IMAGE_MAX_BYTES : limits.maxBytes;
    if (input.bytes.byteLength > max)
      throw new AppError('invalid', `The file is larger than ${Math.round(max / 1048576)} MB.`);
    hash = sha256(input.bytes);
  }
  const totalBytes = session.inputs.reduce((s, f) => s + f.sizeBytes, 0) + input.bytes.byteLength;
  if (totalBytes > limits.maxTotalMb * 1024 * 1024)
    throw new AppError('invalid', `All files together must be under ${limits.maxTotalMb} MB.`);
  const totalPages = session.inputs.reduce((s, f) => s + f.pageCount, 0) + pageCount;
  if (totalPages > limits.maxPages)
    throw new AppError('invalid', `All files together must have at most ${limits.maxPages} pages.`);
  const id = crypto.randomUUID();
  const ext = kind === 'jpeg' ? 'jpg' : kind!;
  const key = `ws/${session.workspaceId}/tools/${session.id}/in/${id}.${ext}`;
  await storage.put(key, input.bytes, KIND_MIME[kind!]);
  const ref: ToolFileRef = {
    id,
    key,
    name: safeName(input.filename),
    sha256: hash,
    sizeBytes: input.bytes.byteLength,
    pageCount,
    ...(kind !== 'pdf' ? { contentType: KIND_MIME[kind!] } : {}),
    ...(input.sourceDocumentId ? { sourceDocumentId: input.sourceDocumentId } : {}),
  };
  try {
    return await withActor(db, actor, async (tx) => {
      // Lock the row so two uploads at once cannot both pass the limits.
      const [cur] = await tx
        .select({ inputs: schema.documentToolSessions.inputs })
        .from(schema.documentToolSessions)
        .where(eq(schema.documentToolSessions.id, session.id))
        .for('update');
      const inputs = [...(cur?.inputs ?? []), ref];
      if (single && inputs.length > 1)
        throw new AppError('conflict', 'This tool works on one file.');
      const [row] = await tx
        .update(schema.documentToolSessions)
        .set({
          inputs,
          title:
            session.inputs.length === 0 && session.title === 'Untitled'
              ? baseName(ref.name).slice(0, 200) || 'Untitled'
              : session.title,
          sourceDocumentId: session.sourceDocumentId ?? input.sourceDocumentId ?? null,
          updatedAt: new Date(),
        })
        .where(eq(schema.documentToolSessions.id, session.id))
        .returning();
      return row!;
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
}

/**
 * Copies an existing document's uploaded PDF into a session. The document itself, its signed
 * copy, certificate and audit trail are never touched; the result of the tool is a new,
 * unsigned document.
 */
export async function addToolInputFromDocument(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  documentId: string,
  limits: ToolLimits & { maxBytes: number; maxPagesPerFile: number },
  meta: Meta = {},
) {
  if (!uuid.safeParse(documentId).success) throw new AppError('not_found', 'Document not found');
  const file = await readDocumentFile(db, storage, actor, documentId, meta);
  return addToolInput(
    db,
    storage,
    actor,
    sessionId,
    { filename: file.filename, bytes: file.bytes, sourceDocumentId: documentId },
    limits,
  );
}

export async function removeToolInput(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  fileId: string,
): Promise<ToolSession> {
  const session = await getToolSession(db, actor, sessionId);
  const ref = session.inputs.find((f) => f.id === fileId);
  if (!ref) throw new AppError('not_found', 'File not found');
  const row = await withActor(db, actor, async (tx) => {
    const [r] = await tx
      .update(schema.documentToolSessions)
      .set({
        inputs: session.inputs.filter((f) => f.id !== fileId),
        updatedAt: new Date(),
      })
      .where(eq(schema.documentToolSessions.id, session.id))
      .returning();
    return r!;
  });
  await storage.delete(ref.key).catch(() => undefined);
  return row;
}

/** Saves tool settings (page order, ranges, level) so work survives a reload. */
export async function saveToolDraft(
  db: Database,
  actor: ActorContext,
  sessionId: string,
  input: { draft?: Record<string, unknown>; title?: string; order?: string[] },
): Promise<ToolSession> {
  const session = await getToolSession(db, actor, sessionId);
  const draftJson = input.draft ? JSON.stringify(input.draft) : null;
  if (draftJson && draftJson.length > 100_000) throw new AppError('invalid', 'Too many changes.');
  let inputs = session.inputs;
  if (input.order) {
    if (
      input.order.length !== inputs.length ||
      !input.order.every((id) => inputs.some((f) => f.id === id))
    )
      throw new AppError('invalid', 'The file order does not match the files.');
    inputs = input.order.map((id) => inputs.find((f) => f.id === id)!);
  }
  const title = input.title?.trim().slice(0, 200);
  return withActor(db, actor, async (tx) => {
    const [r] = await tx
      .update(schema.documentToolSessions)
      .set({
        ...(input.draft ? { draft: input.draft } : {}),
        ...(title ? { title } : {}),
        inputs,
        updatedAt: new Date(),
        lastSavedAt: new Date(),
      })
      .where(eq(schema.documentToolSessions.id, session.id))
      .returning();
    return r!;
  });
}

/** Reads a working file and checks it against its recorded hash. */
export async function readRef(storage: ObjectStorage, ref: ToolFileRef): Promise<Uint8Array> {
  const bytes = await storage.get(ref.key);
  if (sha256(bytes) !== ref.sha256) throw new Error('Integrity check failed for a working file');
  return bytes;
}

export async function readToolInput(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  fileId: string,
) {
  const session = await getToolSession(db, actor, sessionId);
  const ref = session.inputs.find((f) => f.id === fileId);
  if (!ref) throw new AppError('not_found', 'File not found');
  return { bytes: await readRef(storage, ref), name: ref.name };
}

/** The current result: the whole output, one split part, or all parts as a ZIP (`part: 'zip'`). */
export async function readToolOutput(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  part?: number,
): Promise<{ bytes: Uint8Array; name: string }> {
  const session = await getToolSession(db, actor, sessionId);
  const out = session.output;
  if (!out) throw new AppError('not_found', 'There is no result yet.');
  if (part === undefined) return { bytes: await readRef(storage, out), name: out.name };
  const ref = out.parts?.[part];
  if (!ref) throw new AppError('not_found', 'File not found');
  return { bytes: await readRef(storage, ref), name: ref.name };
}

export async function readToolOutputZip(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
): Promise<{ bytes: Uint8Array; name: string }> {
  const { zipFiles } = await import('./zip');
  const session = await getToolSession(db, actor, sessionId);
  const parts = session.output?.parts;
  if (!parts?.length) throw new AppError('not_found', 'There is no result yet.');
  const files = [];
  for (const p of parts) files.push({ name: p.name, bytes: await readRef(storage, p) });
  return { bytes: zipFiles(files), name: `${session.title.slice(0, 80) || 'split'}.zip` };
}

// ---------- Running a tool ----------

const pageSchema = z.object({
  page: z.number().int().min(0),
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
});

export const toolRunSchemas = {
  merge: z.object({ order: z.array(z.string().uuid()).optional() }),
  split: z.object({
    mode: z.enum(['ranges', 'every', 'every_n', 'select']),
    ranges: z.string().max(2000).optional(),
    n: z.number().int().min(1).max(1000).optional(),
    pages: z.array(z.number().int().min(0)).max(5000).optional(),
  }),
  organize: z.object({
    pages: z.array(pageSchema).min(1, 'The result would have no pages.').max(5000),
  }),
  compress: z.object({ level: z.enum(COMPRESSION_LEVELS) }),
  ...engineSchemas,
} satisfies Record<WorkspaceTool, z.ZodType>;

export type ToolRunParams = {
  [K in WorkspaceTool]: z.infer<(typeof toolRunSchemas)[K]>;
};

export interface ToolRunResult {
  session: ToolSession;
  operation: ToolOperation;
  compression?: {
    originalBytes: number;
    outputBytes: number;
    reductionPercent: number;
    noGain: boolean;
    qualityWarning: string | null;
  };
  /** The run was answered by a development mock provider (sample output, not charged). */
  mock?: boolean;
  /** AI tools: the answer to show on screen. */
  text?: string;
  /** Credits charged for this run (0 when free, mock or Pay Once). */
  creditsCharged?: number;
  /** A retry of a run that already succeeded; nothing was processed or charged again. */
  replay?: boolean;
}

function baseName(title: string) {
  return (
    title
      .replace(/\.(pdf|docx?|xlsx?|pptx?|png|jpe?g)$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 100) || 'document'
  );
}

/** Rough processing-cost estimate for margin reporting (labelled as an estimate everywhere). */
export function estimateCostMicros(durationMs: number, bytes: number): number {
  // ~$0.0000166 per GB-second of function time at 1 GB, plus storage writes; built-in tools only.
  return Math.round(durationMs * 0.0166 + (bytes / 1_000_000) * 20 + 5);
}

/** The catalog tool a session runs (several catalog tools share one processing workspace). */
export function sessionTool(session: Pick<ToolSession, 'tool' | 'draft'>): ToolDef {
  const slug = (session.draft as { slug?: string }).slug;
  return (
    (slug ? findTool(slug) : undefined) ??
    TOOLS.find((t) => t.slug === session.tool) ??
    TOOLS.find((t) => t.workspace === session.tool)!
  );
}

export async function getToolsAdmin(db: Database): Promise<ToolsAdminSettings> {
  const v = await getConfigValue<Partial<ToolsAdminSettings>>(db, 'document_tools.admin', {});
  return {
    disabled: Array.isArray(v.disabled) ? v.disabled.filter((x) => typeof x === 'string') : [],
    oneTimeCents:
      v.oneTimeCents && typeof v.oneTimeCents === 'object'
        ? Object.fromEntries(
            Object.entries(v.oneTimeCents).filter(([, c]) => Number.isInteger(c) && c >= 50),
          )
        : {},
    pageSurcharge: { ...DEFAULT_TOOLS_ADMIN.pageSurcharge, ...(v.pageSurcharge ?? {}) },
  };
}

/** Base credits of a tool in a price list (catalog cards). */
export function toolBaseCredits(
  pricing: ServicePricing,
  def: ToolDef,
  costs?: CreditSettings,
): number {
  const p = pricing.prices.find((x) => x.service === def.slug && x.active);
  if (p) return Math.max(p.credits, p.minCredits);
  return (
    costs?.serviceCosts.find((c) => c.service === def.slug)?.credits ?? def.plannedCredits ?? 0
  );
}

/**
 * Usage units for a session's run: pages and files from the working files, and words or
 * characters (read from the PDFs' text) when the tool is priced per word or character.
 */
export async function measureToolUnits(
  db: Database,
  storage: ObjectStorage | undefined,
  def: ToolDef,
  session: Pick<ToolSession, 'inputs'>,
): Promise<UsageUnits> {
  const units: UsageUnits = {
    pages: session.inputs.reduce((n, f) => n + f.pageCount, 0),
    files: session.inputs.length,
  };
  const pricing = await activeServicePricing(db);
  const price = pricing.prices.find((p) => p.service === def.slug);
  if (storage && price && (price.unit === 'word' || price.unit === 'character')) {
    let words = 0;
    let characters = 0;
    for (const f of session.inputs) {
      if ((f.contentType ?? 'application/pdf') !== 'application/pdf' || !f.pageCount) continue;
      const t = await pdfToText(await readRef(storage, f)).catch(() => null);
      if (!t) continue;
      const body = t.text.replace(/--- Page \d+ ---/g, ' ');
      words += (body.match(/\S+/g) ?? []).length;
      characters += body.replace(/\s/g, '').length;
    }
    units.words = words;
    units.characters = characters;
  }
  return units;
}

/** The credits a run costs, from the active service price version. */
export async function quoteToolCredits(
  db: Database,
  def: ToolDef,
  units: UsageUnits,
  costs?: CreditSettings,
) {
  const fallback =
    costs?.serviceCosts.find((c) => c.service === def.slug)?.credits ?? def.plannedCredits ?? 0;
  return quoteServiceCredits(db, def.slug, units, fallback);
}

/**
 * Synchronous quote from an already-loaded price list (for views that price many steps at once).
 * Same result as `quoteToolCredits` for page- and file-priced tools.
 */
export function quoteToolFromPricing(
  pricing: ServicePricing,
  minCredits: number,
  def: ToolDef,
  units: UsageUnits,
  costs?: CreditSettings,
): number {
  const price = pricing.prices.find((p) => p.service === def.slug && p.active);
  if (!price) {
    const fallback =
      costs?.serviceCosts.find((c) => c.service === def.slug)?.credits ?? def.plannedCredits ?? 0;
    return fallback > 0 ? Math.max(fallback, minCredits) : 0;
  }
  return quoteService(price, units, { minCreditsForCharge: minCredits }).credits;
}

export interface ToolQuote {
  tool: string;
  credits: number;
  /** How the amount was worked out, e.g. "3 credits; includes 20 pages; 1 more per 10 pages". */
  explanation: string;
  unit: string;
  units: number;
  /** Set when the job is larger than the tool accepts at this price. */
  overLimit: string | null;
  priceVersionId: string | null;
  /** Credits are charged for this run (Document Credits are on and the output is real). */
  charged: boolean;
  /** USD cents for Pay Once, or null when it is not offered for this tool. */
  oneTimeCents: number | null;
  /** A paid Pay Once purchase is waiting to be used by this session. */
  paidOnce: boolean;
  balance: number | null;
  canSpend: boolean;
  provider: ToolDef['provider'];
  /** External provider mode for this run: live, a labelled mock, or not available. */
  providerMode: 'live' | 'mock' | 'unavailable' | null;
  sendsToThirdParty: boolean;
  /** The account's purchase rate and presets, for "Need More Credits?". */
  buyRate: Awaited<ReturnType<typeof buyRateFor>> | null;
}

export interface RunOptions {
  env?: AppEnv;
  providerEnv?: ProviderEnv;
  fetch?: typeof fetch;
  /** Lets quotes read the files' text when a tool is priced per word (translation). */
  storage?: ObjectStorage;
  /** The run is a Document Workspace step: its usage record points back to the workflow. */
  link?: { workflowId: string; stepId: string };
  /** The most credits the person approved for this run; a higher quote is refused. */
  maxCredits?: number;
}

function providerEnvFor(opts: RunOptions): ProviderEnv {
  return opts.providerEnv ?? { appEnv: opts.env ?? 'development' };
}

async function unusedPayOnce(db: Database, actor: ActorContext, sessionId: string) {
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.toolSessionId, sessionId),
          eq(schema.payments.kind, 'tool_operation'),
          eq(schema.payments.status, 'paid'),
          sql`not exists (select 1 from document_tool_operations o where o.payment_id = ${schema.payments.id} and o.status = 'succeeded')`,
        ),
      )
      .limit(1),
  ).catch(() => [] as { id: string }[]);
  return row?.id ?? null;
}

/** What running this session's tool will cost, shown before processing. */
export async function quoteToolRun(
  db: Database,
  actor: ActorContext,
  sessionId: string,
  rawParams: unknown = {},
  opts: RunOptions = {},
): Promise<ToolQuote> {
  const session = await getToolSession(db, actor, sessionId);
  const def = sessionTool(session);
  const [costs, admin] = await Promise.all([getCreditSettings(db), getToolsAdmin(db)]);
  const units = await measureToolUnits(db, opts.storage, def, session);
  const q = await quoteToolCredits(db, def, units, costs);
  const credits = q.credits;
  const env = providerEnvFor(opts);
  const tool = session.tool as WorkspaceTool;
  const provider = (ENGINE_TOOLS as string[]).includes(tool)
    ? providerFor(tool as EngineTool, session.inputs.map(refKind), rawParams)
    : null;
  const mode = provider ? providerMode(env, provider) : null;
  const creditsOn = opts.env
    ? await isFeatureEnabled(db, 'universal_document_credits_enabled', opts.env)
    : false;
  let balance: number | null = null;
  let canSpend = false;
  if (creditsOn) {
    const r = await withActor(db, actor, async (tx) => {
      const access = await billingAccess(tx, session.workspaceId);
      return { access };
    });
    canSpend = r.access.spend;
    if (r.access.view || canSpend) {
      balance = await withBillingSystem(
        db,
        async (tx) => (await docBalances(tx, session.workspaceId)).totalAvailable,
      );
    }
  }
  return {
    tool: def.slug,
    credits,
    explanation: q.explanation,
    unit: q.unit,
    units: q.units,
    overLimit: q.overLimit,
    priceVersionId: q.priceVersionId,
    charged: creditsOn && mode !== 'mock' && credits > 0,
    oneTimeCents: admin.oneTimeCents[def.slug] ?? null,
    paidOnce: Boolean(await unusedPayOnce(db, actor, session.id)),
    balance,
    canSpend,
    provider: def.provider,
    providerMode: mode,
    sendsToThirdParty: mode === 'live',
    buyRate: creditsOn ? await buyRateFor(db, session.workspaceId).catch(() => null) : null,
  };
}

const runBody = z.object({
  params: z.unknown(),
  payment: z.enum(['credits', 'pay_once']).optional(),
  /** Client-generated per click; a retry with the same id never processes or charges twice. */
  runId: z
    .string()
    .min(8)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

function refKind(f: ToolFileRef): { kind: FileKind } {
  const ct = f.contentType ?? 'application/pdf';
  const kind = (Object.entries(KIND_MIME).find(([, m]) => m === ct)?.[0] ?? 'pdf') as FileKind;
  return { kind };
}

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/json': 'json',
  'text/plain; charset=utf-8': 'txt',
  'application/zip': 'zip',
};
const extFor = (ct: string) =>
  EXT[ct] ?? Object.entries(KIND_MIME).find(([, m]) => m === ct)?.[0] ?? 'bin';

/**
 * Runs the session's tool on its working files and stores the result. Originals are never
 * changed. Charging: credits are reserved before processing, redeemed only after a stored
 * result, and released on any failure; a Pay Once purchase is used by one successful run.
 * Failed runs are recorded without document content and charge nothing.
 *
 * `rawBody` is `{ params, payment?, runId? }`; a bare params object is accepted too.
 */
export async function runTool(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  rawBody: unknown,
  meta: Meta = {},
  opts: RunOptions = {},
): Promise<ToolRunResult> {
  const session = await getToolSession(db, actor, sessionId);
  const tool = session.tool as WorkspaceTool;
  const def = sessionTool(session);
  const wrapped =
    rawBody && typeof rawBody === 'object' && 'params' in (rawBody as object)
      ? runBody.safeParse(rawBody)
      : runBody.safeParse({ params: rawBody });
  if (!wrapped.success) throw new AppError('invalid', 'Check the settings.');
  const { payment, runId } = wrapped.data;
  const schemaFor = toolRunSchemas[tool];
  if (!schemaFor) throw new AppError('invalid', 'Unknown tool.');
  const parsed = schemaFor.safeParse(wrapped.data.params ?? {});
  if (!parsed.success)
    throw new AppError('invalid', parsed.error.issues[0]?.message ?? 'Check the settings.');
  const params = parsed.data as ToolRunParams[typeof tool];
  const needsInput = !(tool === 'ai' && def.aiAction === 'generate');
  if (needsInput && session.inputs.length === 0) throw new AppError('invalid', 'Add a file first.');

  // A retry of a run that already succeeded returns that result.
  if (runId) {
    const [prev] = await withActor(db, actor, (tx) =>
      tx
        .select()
        .from(schema.documentToolOperations)
        .where(
          and(
            eq(schema.documentToolOperations.sessionId, session.id),
            eq(schema.documentToolOperations.status, 'succeeded'),
            sql`${schema.documentToolOperations.params}->>'runId' = ${runId}`,
          ),
        )
        .limit(1),
    );
    if (prev)
      return { session, operation: prev, replay: true, creditsCharged: prev.creditsCharged };
  }

  const started = Date.now();
  const operationId = crypto.randomUUID();
  const inputBytes = session.inputs.reduce((s, f) => s + f.sizeBytes, 0);
  const inputPages = session.inputs.reduce((s, f) => s + f.pageCount, 0);
  const title = baseName(session.title);
  const written: string[] = [];
  let compression: ToolRunResult['compression'];
  let operation = tool as string;
  let safeParams: Record<string, unknown> = {};
  let mock = false;
  let aiText: string | undefined;
  let calls: ProviderCall[] = [];

  // ----- Charging decision (before any processing) -----
  const penv = providerEnvFor(opts);
  const isEngine = (ENGINE_TOOLS as string[]).includes(tool);
  const provider = isEngine
    ? providerFor(tool as EngineTool, session.inputs.map(refKind), params)
    : null;
  const willMock = provider ? providerMode(penv, provider) === 'mock' : false;
  const creditsOn = opts.env
    ? await isFeatureEnabled(db, 'universal_document_credits_enabled', opts.env)
    : false;
  let chargeMethod: 'credits' | 'pay_once' | 'free' | 'none' = 'none';
  let holdId: string | null = null;
  let paymentId: string | null = null;
  let quoted = 0;
  if (willMock) chargeMethod = 'free';
  else if (payment === 'pay_once') {
    paymentId = await unusedPayOnce(db, actor, session.id);
    if (!paymentId) throw new AppError('conflict', 'Pay Once has not been completed for this run.');
    chargeMethod = 'pay_once';
  } else if (creditsOn) {
    const costs = await getCreditSettings(db);
    const units = await measureToolUnits(db, storage, def, session);
    const q = await quoteToolCredits(db, def, units, costs);
    if (q.overLimit) throw new AppError('invalid', q.overLimit);
    quoted = q.credits;
    if (opts.maxCredits !== undefined && quoted > opts.maxCredits)
      throw new AppError(
        'conflict',
        `The price changed to ${quoted} credits. Review the new total and approve it to continue.`,
      );
    if (quoted > 0) {
      const hold = await reserveDocumentCredits(db, actor, session.workspaceId, {
        service: def.slug,
        credits: quoted,
        referenceType: 'tool_session',
        referenceId: session.id,
        idempotencyKey: `tool:${session.id}:${runId ?? operationId}`,
        priceVersionId: q.priceVersionId,
        units: units as Record<string, number>,
      });
      if (hold.status === 'consumed') {
        // Same run id already charged (e.g. lost response): never charge twice.
        throw new AppError(
          'conflict',
          'This run was already processed. Refresh to see the result.',
        );
      }
      holdId = hold.holdId;
      chargeMethod = 'credits';
    }
  }

  const put = async (
    bytes: Uint8Array,
    name: string,
    pageCount: number,
    n: number,
    contentType = 'application/pdf',
  ) => {
    const key = `ws/${session.workspaceId}/tools/${session.id}/out/${operationId}/${n}.${extFor(contentType)}`;
    await storage.put(key, bytes, contentType);
    written.push(key);
    const ref: ToolFileRef = {
      id: crypto.randomUUID(),
      key,
      name,
      sha256: sha256(bytes),
      sizeBytes: bytes.byteLength,
      pageCount,
      ...(contentType !== 'application/pdf' ? { contentType } : {}),
    };
    return ref;
  };

  const processLegacy = async (): Promise<ToolOutputRef> => {
    let output: ToolOutputRef;
    if (tool === 'merge') {
      const p = params as ToolRunParams['merge'];
      const order = p.order ?? session.inputs.map((f) => f.id);
      if (
        order.length !== session.inputs.length ||
        !order.every((id) => session.inputs.some((f) => f.id === id))
      )
        throw new AppError('invalid', 'The file order does not match the files.');
      const refs = order.map((id) => session.inputs.find((f) => f.id === id)!);
      const files = await Promise.all(refs.map((r) => readRef(storage, r)));
      const res = await mergePdfs(files, { title });
      output = {
        ...(await put(res.bytes, `${title} (merged).pdf`, res.pageCount, 0)),
        operationId,
      };
      safeParams = { files: refs.length };
    } else {
      const ref = session.inputs[0]!;
      const bytes = await readRef(storage, ref);
      if (tool === 'organize') {
        const p = params as ToolRunParams['organize'];
        const res = await composePages(
          [bytes],
          p.pages.map((x) => ({ file: 0, page: x.page, rotate: x.rotate ?? 0 })),
          { title },
        );
        const rotated = p.pages.filter((x) => x.rotate).length;
        const kept = new Set(p.pages.map((x) => x.page)).size;
        const moved = p.pages.some((x, i) => i > 0 && x.page <= p.pages[i - 1]!.page);
        operation =
          kept < ref.pageCount && !rotated && !moved
            ? 'delete_pages'
            : rotated && !moved && kept === ref.pageCount
              ? 'rotate'
              : 'organize';
        output = {
          ...(await put(res.bytes, `${title} (edited).pdf`, res.pageCount, 0)),
          operationId,
        };
        safeParams = { pages: p.pages.length, rotated, removed: ref.pageCount - kept };
      } else if (tool === 'split') {
        const p = params as ToolRunParams['split'];
        let ranges: PageRange[];
        if (p.mode === 'every') ranges = everyPage(ref.pageCount);
        else if (p.mode === 'every_n') ranges = everyNPages(ref.pageCount, p.n ?? 1);
        else if (p.mode === 'select') {
          const pages = [...new Set(p.pages ?? [])].sort((a, b) => a - b);
          if (!pages.length) throw new AppError('invalid', 'Select at least one page.');
          if (pages.some((x) => x >= ref.pageCount))
            throw new AppError('invalid', 'A page number is out of range.');
          const res = await composePages(
            [bytes],
            pages.map((page) => ({ file: 0, page })),
            { title },
          );
          operation = 'extract_pages';
          output = {
            ...(await put(res.bytes, `${title} (pages).pdf`, res.pageCount, 0)),
            operationId,
          };
          safeParams = { mode: 'select', pages: pages.length };
          ranges = [];
        } else ranges = parseRanges(p.ranges ?? '', ref.pageCount);
        if (p.mode !== 'select') {
          if (ranges.length > 200)
            throw new AppError('invalid', 'That makes too many files (over 200).');
          const parts = await splitPdf(bytes, ranges, { title });
          const refs: ToolFileRef[] = [];
          for (let i = 0; i < parts.length; i++) {
            const part = parts[i]!;
            const label =
              part.range.from === part.range.to
                ? `page ${part.range.from}`
                : `pages ${part.range.from}-${part.range.to}`;
            refs.push(await put(part.bytes, `${title} (${label}).pdf`, part.pageCount, i));
          }
          output = { ...refs[0]!, operationId, parts: refs };
          safeParams = { mode: p.mode, files: refs.length };
        }
      } else {
        const p = params as ToolRunParams['compress'];
        const res = await compressPdf(bytes, p.level);
        // When it would not shrink, the "result" is the original bytes, so nothing gets bigger.
        const outBytes = res.noGain ? bytes : res.bytes;
        output = {
          ...(await put(outBytes, `${title} (compressed).pdf`, ref.pageCount, 0)),
          operationId,
        };
        compression = {
          originalBytes: res.originalBytes,
          outputBytes: res.outputBytes,
          reductionPercent: res.reductionPercent,
          noGain: res.noGain,
          qualityWarning: res.noGain ? null : res.qualityWarning,
        };
        safeParams = { level: p.level, images: res.imagesRecompressed, ...compression };
      }
    }

    return output!;
  };

  const processEngine = async (): Promise<ToolOutputRef> => {
    const files = await Promise.all(
      session.inputs.map(async (f) => ({
        name: f.name,
        kind: refKind(f).kind,
        bytes: await readRef(storage, f),
        pageCount: f.pageCount,
      })),
    );
    const settings = await getProviderSettings(db);
    const res = await runEngine(tool as EngineTool, def, files, params, {
      env: penv,
      settings,
      fetch: opts.fetch,
      guard: async (p, op) => {
        await guardProvider(db, actor, p, settings, {
          operation: op,
          toolSlug: def.slug,
          workspaceId: session.workspaceId,
        });
      },
    }).finally(() => undefined);
    calls = res.calls;
    mock = res.mock;
    aiText = res.text;
    operation = res.operation;
    safeParams = res.summary;
    const refs: ToolFileRef[] = [];
    for (let i = 0; i < res.files.length; i++) {
      const f = res.files[i]!;
      refs.push(await put(f.bytes, f.name, f.pageCount, i, f.contentType));
    }
    return { ...refs[0]!, operationId, ...(refs.length > 1 ? { parts: refs } : {}) };
  };

  const logCalls = async () => {
    for (const c of calls)
      await logProviderUsage(db, actor, {
        provider: c.provider,
        mode: c.mode,
        operation: c.operation,
        toolSlug: def.slug,
        workspaceId: session.workspaceId,
        status: c.status,
        inputTokens: c.inputTokens ?? null,
        outputTokens: c.outputTokens ?? null,
        costMicros: c.costMicros,
        durationMs: c.durationMs,
        errorCode: c.errorCode ?? null,
      }).catch(() => undefined);
  };

  try {
    const output = isEngine ? await processEngine() : await processLegacy();
    await logCalls();
    // Charge only after the result is stored.
    let creditsCharged = 0;
    if (holdId) {
      const r = await redeemDocumentCredits(db, holdId);
      creditsCharged = r.credits;
    }
    const durationMs = Date.now() - started;
    const outBytes = (output.parts ?? [output]).reduce((s, f) => s + f.sizeBytes, 0);
    const providerCost = calls.reduce((n, c) => n + c.costMicros, 0);
    const previous = session.output;
    const result = await withActor(db, actor, async (tx) => {
      const [op] = await tx
        .insert(schema.documentToolOperations)
        .values({
          id: operationId,
          sessionId: session.id,
          workspaceId: session.workspaceId,
          createdBy: actor.userId,
          tool,
          slug: def.slug,
          ...(opts.link
            ? { workflowId: opts.link.workflowId, workflowStepId: opts.link.stepId }
            : {}),
          operation,
          params: { ...safeParams, ...(runId ? { runId } : {}), ...(mock ? { mock: true } : {}) },
          status: 'succeeded',
          inputFiles: session.inputs.length,
          inputBytes,
          inputPages,
          outputBytes: outBytes,
          outputPages: output.pageCount,
          outputFiles: output.parts?.length ?? 1,
          durationMs,
          creditsQuoted: quoted,
          creditsCharged,
          chargeMethod,
          holdId,
          paymentId,
          provider: calls[0]?.provider ?? 'built_in',
          providerCostMicros: providerCost || null,
          costEstimateMicros: estimateCostMicros(durationMs, inputBytes + outBytes),
          completedAt: new Date(),
        })
        .returning();
      const [s] = await tx
        .update(schema.documentToolSessions)
        .set({
          output,
          draft: {
            ...session.draft,
            // Passwords are never kept in the draft.
            lastRun:
              tool === 'protect'
                ? { mode: (params as { mode: string }).mode }
                : tool === 'ai'
                  ? {}
                  : (params as Record<string, unknown>),
            ...(mock ? { mock: true } : { mock: false }),
          },
          savedDocumentId: null,
          updatedAt: new Date(),
          lastSavedAt: new Date(),
        })
        .where(eq(schema.documentToolSessions.id, session.id))
        .returning();
      await recordAudit(tx, {
        workspaceId: session.workspaceId,
        actorUserId: actor.userId,
        action: 'document_tools.processed',
        targetType: 'document_tool_session',
        targetId: session.id,
        metadata: {
          tool: def.slug,
          operation,
          files: session.inputs.length,
          pages: output.pageCount,
          charge: chargeMethod,
          credits: creditsCharged,
          ...(calls.length ? { provider: calls[0]!.provider, providerMode: calls[0]!.mode } : {}),
        },
        ...meta,
      });
      return { session: s!, operation: op! };
    });
    // The earlier result is replaced; its files are no longer reachable, so remove them.
    if (previous) {
      for (const f of previous.parts ?? [previous])
        await storage.delete(f.key).catch(() => undefined);
    }
    return {
      ...result,
      ...(compression ? { compression } : {}),
      mock,
      creditsCharged,
      ...(aiText !== undefined ? { text: aiText } : {}),
    };
  } catch (err) {
    for (const k of written) await storage.delete(k).catch(() => undefined);
    if (holdId) await releaseDocumentCredits(db, holdId).catch(() => undefined);
    await logCalls();
    const known = err instanceof AppError;
    const errorRef = randomBytes(5).toString('hex');
    if (!known) console.error(`Document tool failed (ref ${errorRef}, tool ${def.slug})`, err);
    await withActor(db, actor, (tx) =>
      tx.insert(schema.documentToolOperations).values({
        id: operationId,
        sessionId: session.id,
        workspaceId: session.workspaceId,
        createdBy: actor.userId,
        tool,
        slug: def.slug,
        ...(opts.link
          ? { workflowId: opts.link.workflowId, workflowStepId: opts.link.stepId }
          : {}),
        operation,
        params: runId ? { runId } : {},
        status: 'failed',
        inputFiles: session.inputs.length,
        inputBytes,
        inputPages,
        durationMs: Date.now() - started,
        creditsQuoted: quoted,
        chargeMethod,
        provider: calls[0]?.provider ?? 'built_in',
        errorCategory: known ? 'invalid_input' : 'processing_error',
        errorRef,
        completedAt: new Date(),
      }),
    ).catch(() => undefined);
    if (known) throw err;
    throw new AppError('invalid', `Processing failed. Nothing was charged. Reference ${errorRef}.`);
  }
}

/**
 * Saves the current result (or one split part) as a new, unsigned document in Documents, ready
 * for the normal signing workflow. Saving the same result twice returns the same document.
 */
export async function saveToolOutputAsDocument(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  input: { title?: string; documentType?: string; part?: number },
  limits: { maxBytes: number; maxPages: number },
  meta: Meta = {},
): Promise<{ documentId: string; created: boolean }> {
  const session = await getToolSession(db, actor, sessionId);
  const out = session.output;
  if (!out) throw new AppError('invalid', 'Run the tool first.');
  const ref = input.part !== undefined ? out.parts?.[input.part] : out;
  if (!ref) throw new AppError('not_found', 'File not found');
  const savedFor = `${out.operationId}:${input.part ?? 'all'}`;
  const saved = (session.draft.saved ?? {}) as Record<string, string>;
  if (saved[savedFor]) return { documentId: saved[savedFor]!, created: false };
  const bytes = await readRef(storage, ref);
  const title = (input.title ?? '').trim() || ref.name.replace(/\.pdf$/i, '');
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    {
      workspaceId: session.workspaceId,
      title: title.slice(0, 200),
      documentType: input.documentType || 'other',
      filename: ref.name,
      bytes,
    },
    limits,
    meta,
  );
  await withActor(db, actor, async (tx) => {
    await tx
      .update(schema.documentToolSessions)
      .set({
        draft: { ...session.draft, saved: { ...saved, [savedFor]: id } },
        savedDocumentId: id,
        status: 'completed',
        updatedAt: new Date(),
      })
      .where(eq(schema.documentToolSessions.id, session.id));
    await recordAudit(tx, {
      workspaceId: session.workspaceId,
      actorUserId: actor.userId,
      action: 'document_tools.saved',
      targetType: 'document',
      targetId: id,
      metadata: {
        session: session.id,
        tool: session.tool,
        ...(session.sourceDocumentId ? { sourceDocument: session.sourceDocumentId } : {}),
      },
      ...meta,
    });
  });
  return { documentId: id, created: true };
}

/** Soft-deletes a session and removes its working files. Saved documents are kept. */
export async function deleteToolSession(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
) {
  if (!uuid.safeParse(sessionId).success) throw new AppError('not_found', 'Session not found');
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .update(schema.documentToolSessions)
      .set({ deletedAt: new Date(), status: 'abandoned', updatedAt: new Date() })
      .where(
        and(
          eq(schema.documentToolSessions.id, sessionId),
          isNull(schema.documentToolSessions.deletedAt),
        ),
      )
      .returning(),
  );
  if (!row) throw new AppError('not_found', 'Session not found');
  await removeSessionFiles(storage, row);
}

async function removeSessionFiles(storage: ObjectStorage, s: ToolSession) {
  const refs = [...s.inputs, ...(s.output ? (s.output.parts ?? [s.output]) : [])];
  for (const r of refs) await storage.delete(r.key).catch(() => undefined);
}

/**
 * Removes this person's expired working files in a workspace (runs when they open Document
 * Tools). Sessions stay as activity history without their files.
 */
export async function purgeExpiredToolSessions(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workspaceId: string,
): Promise<number> {
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentToolSessions)
      .where(
        and(
          eq(schema.documentToolSessions.workspaceId, workspaceId),
          eq(schema.documentToolSessions.createdBy, actor.userId),
          isNull(schema.documentToolSessions.deletedAt),
          lt(schema.documentToolSessions.expiresAt, new Date()),
        ),
      )
      .limit(50),
  );
  for (const r of rows) await removeSessionFiles(storage, r);
  if (rows.length)
    await withActor(db, actor, (tx) =>
      tx
        .update(schema.documentToolSessions)
        .set({
          deletedAt: new Date(),
          status: sql`case when ${schema.documentToolSessions.status} = 'active' then 'abandoned' else ${schema.documentToolSessions.status} end`,
          inputs: [],
          output: null,
        })
        .where(
          inArray(
            schema.documentToolSessions.id,
            rows.map((r) => r.id),
          ),
        ),
    );
  return rows.length;
}

/** Unfinished sessions with files, newest first ("Continue working"). */
export async function listActiveToolSessions(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  limit = 6,
) {
  return withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.documentToolSessions)
      .where(
        and(
          eq(schema.documentToolSessions.workspaceId, workspaceId),
          eq(schema.documentToolSessions.createdBy, actor.userId),
          isNull(schema.documentToolSessions.deletedAt),
          sql`${schema.documentToolSessions.expiresAt} > now()`,
          sql`jsonb_array_length(${schema.documentToolSessions.inputs}) > 0`,
          // Document Workspace steps are listed with their workflow, not here.
          sql`${schema.documentToolSessions.draft}->>'workflowId' is null`,
        ),
      )
      .orderBy(desc(schema.documentToolSessions.updatedAt))
      .limit(limit),
  );
}

export interface ToolActivityRow {
  operationId: string;
  sessionId: string;
  tool: string;
  /** Catalog tool (for links); falls back to the workspace for older runs. */
  slug: string;
  operation: string;
  status: string;
  title: string;
  createdAt: Date;
  outputPages: number | null;
  outputFiles: number | null;
  creditsCharged: number;
  errorCategory: string | null;
  errorRef: string | null;
  /** Session files still available (not expired or deleted). */
  available: boolean;
  isLatest: boolean;
  savedDocumentId: string | null;
}

/** Processing history for the signed-in person in a workspace. Metadata only. */
export async function listToolActivity(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  limit = 50,
): Promise<ToolActivityRow[]> {
  const o = schema.documentToolOperations;
  const s = schema.documentToolSessions;
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select({
        operationId: o.id,
        sessionId: o.sessionId,
        tool: o.tool,
        slug: o.slug,
        operation: o.operation,
        status: o.status,
        title: s.title,
        createdAt: o.createdAt,
        outputPages: o.outputPages,
        outputFiles: o.outputFiles,
        creditsCharged: o.creditsCharged,
        errorCategory: o.errorCategory,
        errorRef: o.errorRef,
        deletedAt: s.deletedAt,
        expiresAt: s.expiresAt,
        output: s.output,
        savedDocumentId: s.savedDocumentId,
      })
      .from(o)
      .innerJoin(s, eq(s.id, o.sessionId))
      .where(and(eq(o.workspaceId, workspaceId), eq(o.createdBy, actor.userId)))
      .orderBy(desc(o.createdAt))
      .limit(limit),
  );
  return rows.map((r) => ({
    operationId: r.operationId,
    sessionId: r.sessionId,
    tool: r.tool,
    slug: r.slug ?? TOOLS.find((t) => t.workspace === r.tool)?.slug ?? r.tool,
    operation: r.operation,
    status: r.status,
    title: r.title,
    createdAt: r.createdAt,
    outputPages: r.outputPages,
    outputFiles: r.outputFiles,
    creditsCharged: r.creditsCharged,
    errorCategory: r.errorCategory,
    errorRef: r.errorRef,
    available: !r.deletedAt && r.expiresAt.getTime() > Date.now(),
    isLatest: r.output?.operationId === r.operationId,
    savedDocumentId: r.savedDocumentId,
  }));
}

/** For documents saved from a tool, which tool made them (this person's sessions only). */
export async function toolOriginsForDocuments(
  db: Database,
  actor: ActorContext,
  documentIds: string[],
): Promise<Record<string, string>> {
  if (documentIds.length === 0) return {};
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select({
        doc: schema.documentToolSessions.savedDocumentId,
        tool: schema.documentToolSessions.tool,
      })
      .from(schema.documentToolSessions)
      .where(inArray(schema.documentToolSessions.savedDocumentId, documentIds)),
  );
  return Object.fromEntries(rows.filter((r) => r.doc).map((r) => [r.doc!, r.tool]));
}

/** Whether this person has completed at least one tool run in the workspace. */
export async function hasUsedDocumentTool(db: Database, actor: ActorContext, workspaceId: string) {
  const [row] = await withActor(db, actor, (tx) =>
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.documentToolOperations)
      .where(
        and(
          eq(schema.documentToolOperations.workspaceId, workspaceId),
          eq(schema.documentToolOperations.createdBy, actor.userId),
          eq(schema.documentToolOperations.status, 'succeeded'),
        ),
      ),
  );
  return (row?.n ?? 0) > 0;
}

// ---------- Favorites ----------

/** This person's starred tools (per person, never per organization). */
export async function listToolFavorites(db: Database, actor: ActorContext): Promise<string[]> {
  const rows = await withActor(db, actor, (tx) =>
    tx
      .select({ slug: schema.toolFavorites.toolSlug })
      .from(schema.toolFavorites)
      .where(eq(schema.toolFavorites.userId, actor.userId))
      .orderBy(schema.toolFavorites.createdAt),
  );
  return rows.map((r) => r.slug).filter((s) => findTool(s));
}

export async function setToolFavorite(
  db: Database,
  actor: ActorContext,
  slug: string,
  favorite: boolean,
): Promise<string[]> {
  if (!findTool(slug)) throw new AppError('not_found', 'Unknown tool.');
  await withActor(db, actor, async (tx) => {
    if (favorite)
      await tx
        .insert(schema.toolFavorites)
        .values({ userId: actor.userId, toolSlug: slug })
        .onConflictDoNothing();
    else
      await tx
        .delete(schema.toolFavorites)
        .where(
          and(
            eq(schema.toolFavorites.userId, actor.userId),
            eq(schema.toolFavorites.toolSlug, slug),
          ),
        );
  });
  return listToolFavorites(db, actor);
}

// ---------- Continue with another tool ----------

/**
 * Starts another tool on this session's result without uploading again. The result is copied
 * into the new session's working files (the earlier session keeps its own).
 */
export async function continueWithTool(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  input: { tool: string; part?: number },
  limits: ToolLimits & { maxBytes: number; maxPagesPerFile: number } = {
    ...DEFAULT_TOOL_LIMITS,
    maxBytes: 50 * 1024 * 1024,
    maxPagesPerFile: 500,
  },
): Promise<ToolSession> {
  const session = await getToolSession(db, actor, sessionId);
  const out = session.output;
  if (!out) throw new AppError('invalid', 'Run the tool first.');
  const ref = input.part !== undefined ? out.parts?.[input.part] : out;
  if (!ref) throw new AppError('not_found', 'File not found');
  const bytes = await readRef(storage, ref);
  const next = await createToolSession(
    db,
    actor,
    { workspaceId: session.workspaceId, tool: input.tool, title: session.title },
    limits,
  );
  try {
    const added = await addToolInput(
      db,
      storage,
      actor,
      next.id,
      {
        filename: ref.name,
        bytes,
        ...(session.sourceDocumentId ? { sourceDocumentId: session.sourceDocumentId } : {}),
      },
      limits,
    );
    return await withActor(db, actor, async (tx) => {
      const [r] = await tx
        .update(schema.documentToolSessions)
        .set({ draft: { ...added.draft, continuedFrom: session.id } })
        .where(eq(schema.documentToolSessions.id, added.id))
        .returning();
      return r!;
    });
  } catch (err) {
    await deleteToolSession(db, storage, actor, next.id).catch(() => undefined);
    throw err;
  }
}

// ---------- Founder Admin ----------

export async function saveToolsAdmin(db: Database, actor: ActorContext, raw: unknown) {
  const v = z
    .object({
      disabled: z.array(z.string().max(64)).max(200),
      oneTimeCents: z.record(z.string().max(64), z.number().int().min(50).max(100_000)),
      pageSurcharge: z.object({
        includedPages: z.number().int().min(0).max(10_000),
        perBlock: z.number().int().min(0).max(10_000),
        blockPages: z.number().int().min(1).max(10_000),
      }),
    })
    .safeParse(raw);
  if (!v.success)
    throw new AppError('invalid', v.error.issues[0]?.message ?? 'Check the settings.');
  const unknown = [...v.data.disabled, ...Object.keys(v.data.oneTimeCents)].find(
    (s) => !findTool(s),
  );
  if (unknown) throw new AppError('invalid', `Unknown tool: ${unknown}`);
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_tools_save_settings('document_tools.admin', ${JSON.stringify(v.data)}::jsonb)`,
    ),
  );
}

export async function getDocumentToolsReport(db: Database, actor: ActorContext, days = 30) {
  const [row] = (await withActor(db, actor, (tx) =>
    tx.execute(sql`select st_document_tools_report(${Math.max(1, Math.min(365, days))}) as r`),
  )) as unknown as { r: DocumentToolsReport }[];
  return row!.r;
}

export interface DocumentToolsReport {
  by_tool: {
    tool: string;
    operations: number;
    succeeded: number;
    failed: number;
    avg_ms: number;
    credits: number;
    cost_micros: number;
    pay_once_cents: number;
    workspaces: number;
  }[];
  by_country: { country: string; operations: number }[];
  by_account_type: { account_type: string; operations: number }[];
}

/** Document Credits summary for the Document Tools page (balance only for people who may see it). */
export async function getToolsCreditCard(db: Database, actor: ActorContext, workspaceId: string) {
  const { publicUsdRate } = await import('../credits/service');
  const { rateHeadline } = await import('../credits/rates');
  const access = await withActor(db, actor, (tx) => billingAccess(tx, workspaceId)).catch(
    () => null,
  );
  const balance =
    access && (access.view || access.spend)
      ? await withBillingSystem(
          db,
          async (tx) => (await docBalances(tx, workspaceId)).totalAvailable,
        )
      : null;
  const rate = await publicUsdRate(db).catch(() => null);
  return {
    balance,
    canBuy: Boolean(access?.manage),
    headline: rate ? rateHeadline(rate) : null,
  };
}
