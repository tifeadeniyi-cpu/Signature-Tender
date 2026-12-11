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
  DOCUMENT_TOOL_FLAGS,
  WORKSPACE_TOOLS,
  workspaceFlag,
  type ToolFlags,
  type WorkspaceTool,
} from './catalog';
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
  input: { workspaceId: string; tool: string; title?: string },
  limits: ToolLimits = DEFAULT_TOOL_LIMITS,
): Promise<ToolSession> {
  if (!(WORKSPACE_TOOLS as readonly string[]).includes(input.tool))
    throw new AppError('invalid', 'Unknown tool.');
  await requireCreate(db, actor, input.workspaceId);
  const title = (input.title ?? '').trim().slice(0, 200) || 'Untitled';
  return withActor(db, actor, async (tx) => {
    const [row] = await tx
      .insert(schema.documentToolSessions)
      .values({
        workspaceId: input.workspaceId,
        createdBy: actor.userId,
        tool: input.tool,
        title,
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

function sha256(b: Uint8Array) {
  return createHash('sha256').update(b).digest('hex');
}

function safeName(name: string) {
  return name.replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'document.pdf';
}

/** Adds a PDF to a session after validating it and the session's limits. */
export async function addToolInput(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  input: { filename: string; bytes: Uint8Array; sourceDocumentId?: string },
  limits: ToolLimits & { maxBytes: number; maxPagesPerFile: number },
): Promise<ToolSession> {
  const session = await getToolSession(db, actor, sessionId);
  const single = session.tool !== 'merge';
  if (single && session.inputs.length >= 1)
    throw new AppError('invalid', 'This tool works on one PDF. Remove the current file first.');
  if (session.inputs.length >= limits.maxFiles)
    throw new AppError('invalid', `Add at most ${limits.maxFiles} files.`);
  const info = await inspectPdf(input.bytes, {
    maxBytes: limits.maxBytes,
    maxPages: limits.maxPagesPerFile,
  });
  const totalBytes = session.inputs.reduce((s, f) => s + f.sizeBytes, 0) + input.bytes.byteLength;
  if (totalBytes > limits.maxTotalMb * 1024 * 1024)
    throw new AppError('invalid', `All files together must be under ${limits.maxTotalMb} MB.`);
  const totalPages = session.inputs.reduce((s, f) => s + f.pageCount, 0) + info.pageCount;
  if (totalPages > limits.maxPages)
    throw new AppError('invalid', `All files together must have at most ${limits.maxPages} pages.`);
  const id = crypto.randomUUID();
  const key = `ws/${session.workspaceId}/tools/${session.id}/in/${id}.pdf`;
  await storage.put(key, input.bytes, 'application/pdf');
  const ref: ToolFileRef = {
    id,
    key,
    name: safeName(input.filename),
    sha256: info.sha256,
    sizeBytes: input.bytes.byteLength,
    pageCount: info.pageCount,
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
        throw new AppError('conflict', 'This tool works on one PDF.');
      const [row] = await tx
        .update(schema.documentToolSessions)
        .set({
          inputs,
          title:
            session.inputs.length === 0 && session.title === 'Untitled'
              ? ref.name.replace(/\.pdf$/i, '').slice(0, 200) || 'Untitled'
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

async function readRef(storage: ObjectStorage, ref: ToolFileRef): Promise<Uint8Array> {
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
}

function baseName(title: string) {
  return (
    title
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 100) || 'document'
  );
}

/** Rough processing-cost estimate for margin reporting (labelled as an estimate everywhere). */
export function estimateCostMicros(durationMs: number, bytes: number): number {
  // ~$0.0000166 per GB-second of function time at 1 GB, plus storage writes; built-in tools only.
  return Math.round(durationMs * 0.0166 + (bytes / 1_000_000) * 20 + 5);
}

/**
 * Runs the session's tool on its working files and stores the result. Originals are never
 * changed. Failed runs are recorded without document content and charge nothing.
 */
export async function runTool(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  sessionId: string,
  rawParams: unknown,
  meta: Meta = {},
): Promise<ToolRunResult> {
  const session = await getToolSession(db, actor, sessionId);
  const tool = session.tool as WorkspaceTool;
  const schemaFor = toolRunSchemas[tool];
  if (!schemaFor) throw new AppError('invalid', 'Unknown tool.');
  const parsed = schemaFor.safeParse(rawParams);
  if (!parsed.success)
    throw new AppError('invalid', parsed.error.issues[0]?.message ?? 'Check the settings.');
  const params = parsed.data as ToolRunParams[typeof tool];
  if (session.inputs.length === 0) throw new AppError('invalid', 'Add a PDF first.');

  const started = Date.now();
  const operationId = crypto.randomUUID();
  const inputBytes = session.inputs.reduce((s, f) => s + f.sizeBytes, 0);
  const inputPages = session.inputs.reduce((s, f) => s + f.pageCount, 0);
  const title = baseName(session.title);
  const written: string[] = [];
  let compression: ToolRunResult['compression'];
  let operation = tool as string;
  let safeParams: Record<string, unknown> = {};

  const put = async (bytes: Uint8Array, name: string, pageCount: number, n: number) => {
    const key = `ws/${session.workspaceId}/tools/${session.id}/out/${operationId}/${n}.pdf`;
    await storage.put(key, bytes, 'application/pdf');
    written.push(key);
    const ref: ToolFileRef = {
      id: crypto.randomUUID(),
      key,
      name,
      sha256: sha256(bytes),
      sizeBytes: bytes.byteLength,
      pageCount,
    };
    return ref;
  };

  try {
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

    const durationMs = Date.now() - started;
    const outBytes = (output!.parts ?? [output!]).reduce((s, f) => s + f.sizeBytes, 0);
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
          operation,
          params: safeParams,
          status: 'succeeded',
          inputFiles: session.inputs.length,
          inputBytes,
          inputPages,
          outputBytes: outBytes,
          outputPages: output!.pageCount,
          outputFiles: output!.parts?.length ?? 1,
          durationMs,
          costEstimateMicros: estimateCostMicros(durationMs, inputBytes + outBytes),
          completedAt: new Date(),
        })
        .returning();
      const [s] = await tx
        .update(schema.documentToolSessions)
        .set({
          output: output!,
          draft: { ...session.draft, lastRun: params as Record<string, unknown> },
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
        metadata: { tool, operation, files: session.inputs.length, pages: output!.pageCount },
        ...meta,
      });
      return { session: s!, operation: op! };
    });
    // The earlier result is replaced; its files are no longer reachable, so remove them.
    if (previous) {
      for (const f of previous.parts ?? [previous])
        await storage.delete(f.key).catch(() => undefined);
    }
    return { ...result, ...(compression ? { compression } : {}) };
  } catch (err) {
    for (const k of written) await storage.delete(k).catch(() => undefined);
    const known = err instanceof AppError;
    const errorRef = randomBytes(5).toString('hex');
    if (!known) console.error(`Document tool failed (ref ${errorRef}, tool ${tool})`, err);
    await withActor(db, actor, (tx) =>
      tx.insert(schema.documentToolOperations).values({
        id: operationId,
        sessionId: session.id,
        workspaceId: session.workspaceId,
        createdBy: actor.userId,
        tool,
        operation,
        params: {},
        status: 'failed',
        inputFiles: session.inputs.length,
        inputBytes,
        inputPages,
        durationMs: Date.now() - started,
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
