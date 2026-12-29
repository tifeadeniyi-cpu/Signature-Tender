import { NextResponse } from 'next/server';
import { saveWorkflowPreset } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { workflowApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** Saves this workflow's tools and settings as a preset: { name, scope: personal|workspace }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor } = await workflowApiContext();
    const p = await saveWorkflowPreset(
      db(),
      actor,
      (await params).id,
      await req.json().catch(() => ({})),
    );
    return NextResponse.json({ id: p.id, name: p.name, scope: p.scope }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
