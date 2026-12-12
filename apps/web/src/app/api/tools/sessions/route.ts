import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createToolSession, getToolLimits, assertToolEnabled, WORKSPACE_TOOLS } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { currentWorkspaceId, sessionView, toolsApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

const body = z.object({ tool: z.enum(WORKSPACE_TOOLS), title: z.string().max(200).optional() });

/** Starts a Document Tools session in the current workspace. */
export async function POST(req: Request) {
  try {
    const ctx = await toolsApiContext();
    const input = body.parse(await req.json().catch(() => ({})));
    assertToolEnabled(ctx.flags, input.tool);
    const workspaceId = await currentWorkspaceId(ctx.actor.userId);
    const s = await createToolSession(
      db(),
      ctx.actor,
      { workspaceId, tool: input.tool, title: input.title },
      await getToolLimits(db()),
    );
    return NextResponse.json(sessionView(s), { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
