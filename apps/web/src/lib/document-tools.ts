import 'server-only';
import { headers, cookies } from 'next/headers';
import {
  AppError,
  assertToolEnabled,
  getConfigValue,
  getToolFlags,
  getToolLimits,
  getToolSession,
  getToolsAdmin,
  listMyWorkspaces,
  sessionTool,
  toolAvailable,
  type ToolSession,
  type WorkspaceTool,
} from '@st/core';
import { auth } from './auth';
import { db } from './db';
import { env, providerEnv } from './env';
import { storage } from './storage';
import { WORKSPACE_COOKIE } from './session';

/** Document Tools flags for this deployment's environment. Production has them all off. */
export function toolFlags() {
  return getToolFlags(db(), env().APP_ENV);
}

/** Signed-in, verified person with the module switched on. 404 when the module is off. */
export async function toolsApiContext() {
  const flags = await toolFlags();
  assertToolEnabled(flags);
  const session = await auth().api.getSession({ headers: await headers() });
  if (!session || !session.user.emailVerified)
    throw new AppError('unauthenticated', 'Sign in to use Document Tools');
  return { actor: { userId: session.user.id }, user: session.user, flags };
}

/** The workspace chosen in the cookie (membership is checked by the services). */
export async function currentWorkspaceId(userId: string): Promise<string> {
  const workspaces = await listMyWorkspaces(db(), { userId });
  const preferred = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const ws = workspaces.find((w) => w.id === preferred) ?? workspaces[0];
  if (!ws) throw new AppError('forbidden', 'Create a workspace first');
  return ws.id;
}

/** Loads a session and checks its tool is still switched on (flags and Founder Admin). */
export async function toolSessionContext(sessionId: string) {
  const ctx = await toolsApiContext();
  const session = await getToolSession(db(), ctx.actor, sessionId);
  assertToolEnabled(ctx.flags, session.tool as WorkspaceTool);
  const admin = await getToolsAdmin(db());
  if (!toolAvailable(sessionTool(session), ctx.flags, admin.disabled))
    throw new AppError('not_found', 'This tool is not available.');
  return { ...ctx, session };
}

/** Options for runs and quotes: this environment and its own provider credentials only. */
export function toolRunOptions() {
  return { env: env().APP_ENV, providerEnv: providerEnv(), storage: storage() };
}

export async function toolUploadLimits() {
  const [limits, maxMb, maxPages] = await Promise.all([
    getToolLimits(db()),
    getConfigValue(db(), 'limits.max_upload_mb', 25),
    getConfigValue(db(), 'limits.max_pages', 200),
  ]);
  return { ...limits, maxMb, maxBytes: maxMb * 1024 * 1024, maxPagesPerFile: maxPages };
}

/** Public view of a session for the browser: no storage keys. */
export function sessionView(s: ToolSession) {
  const strip = (f: {
    id: string;
    name: string;
    sizeBytes: number;
    pageCount: number;
    sourceDocumentId?: string;
    contentType?: string;
  }) => ({
    id: f.id,
    name: f.name,
    sizeBytes: f.sizeBytes,
    pageCount: f.pageCount,
    sourceDocumentId: f.sourceDocumentId ?? null,
    contentType: f.contentType ?? 'application/pdf',
  });
  return {
    id: s.id,
    tool: s.tool,
    slug: sessionTool(s).slug,
    title: s.title,
    status: s.status,
    inputs: s.inputs.map(strip),
    draft: s.draft,
    output: s.output
      ? {
          ...strip(s.output),
          operationId: s.output.operationId,
          parts: s.output.parts?.map(strip) ?? null,
        }
      : null,
    savedDocumentId: s.savedDocumentId,
    sourceDocumentId: s.sourceDocumentId,
    lastSavedAt: s.lastSavedAt?.toISOString() ?? null,
    expiresAt: s.expiresAt.toISOString(),
  };
}
export type ToolSessionView = ReturnType<typeof sessionView>;

export function pdfResponse(
  bytes: Uint8Array,
  name: string,
  download: boolean,
  type = 'application/pdf',
) {
  const safe = name.replace(/[^\w.\- ()]+/g, '_').slice(0, 150) || 'document.pdf';
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safe}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------- Document Workspace (workflows) ----------

/** Signed in, Document Tools and the Document Workspace switched on. 404 otherwise. */
export async function workflowApiContext() {
  const ctx = await toolsApiContext();
  if (!ctx.flags.document_workspace_enabled) throw new AppError('not_found', 'Not found');
  return ctx;
}

export async function documentSaveLimits() {
  const [maxMb, maxPages] = await Promise.all([
    getConfigValue(db(), 'limits.max_upload_mb', 25),
    getConfigValue(db(), 'limits.max_pages', 200),
  ]);
  return { maxBytes: maxMb * 1024 * 1024, maxPages };
}

/** Errors a workflow run returns as JSON the workspace can act on (buy credits, re-quote). */
export function workflowRunError(err: unknown) {
  if (err instanceof AppError && /Not enough (eligible )?Document Credits/.test(err.message))
    return Response.json(
      { error: err.message, code: 'need_credits', needCredits: true },
      { status: 402 },
    );
  if (err instanceof AppError && /price changed/i.test(err.message))
    return Response.json({ error: err.message, code: 'quote_changed' }, { status: 409 });
  return null;
}
