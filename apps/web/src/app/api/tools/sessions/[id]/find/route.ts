import { NextResponse } from 'next/server';
import { z } from 'zod';
import { findTerms, readToolInput } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const body = z.object({ terms: z.array(z.string().trim().min(1).max(200)).min(1).max(20) });

/** Redact PDF: where search terms appear on the working copy (positions only, nothing stored). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const input = body.parse(await req.json().catch(() => ({})));
    const first = session.inputs[0];
    if (!first) return NextResponse.json({ hits: [] });
    const f = await readToolInput(db(), storage(), actor, session.id, first.id);
    return NextResponse.json({ hits: (await findTerms(f.bytes, input.terms)).slice(0, 500) });
  } catch (err) {
    return apiError(err);
  }
}
