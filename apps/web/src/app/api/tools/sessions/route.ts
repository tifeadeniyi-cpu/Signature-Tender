import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  AppError,
  assertToolEnabled,
  createToolSession,
  findTool,
  getToolLimits,
  getToolsAdmin,
  toolAvailable,
  TOOLS,
} from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { currentWorkspaceId, sessionView, toolsApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

const body = z.object({ tool: z.string().min(1).max(64), title: z.string().max(200).optional() });

/** Starts a Document Tools session in the current workspace. `tool` is a catalog slug. */
export async function POST(req: Request) {
  try {
    const ctx = await toolsApiContext();
    const input = body.parse(await req.json().catch(() => ({})));
    const def = findTool(input.tool) ?? TOOLS.find((t) => t.workspace === input.tool);
    if (!def?.workspace) throw new AppError('not_found', 'This tool is not available.');
    assertToolEnabled(ctx.flags, def.workspace);
    const admin = await getToolsAdmin(db());
    if (!toolAvailable(def, ctx.flags, admin.disabled))
      throw new AppError('not_found', 'This tool is not available.');
    const workspaceId = await currentWorkspaceId(ctx.actor.userId);
    const s = await createToolSession(
      db(),
      ctx.actor,
      { workspaceId, tool: def.slug, title: input.title },
      await getToolLimits(db()),
    );
    return NextResponse.json(sessionView(s), { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
