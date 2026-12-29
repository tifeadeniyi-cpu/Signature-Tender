import { NextResponse } from 'next/server';
import { z } from 'zod';
import { listToolFavorites, setToolFavorite } from '@st/core';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';
import { toolsApiContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { actor } = await toolsApiContext();
    return NextResponse.json({ favorites: await listToolFavorites(db(), actor) });
  } catch (err) {
    return apiError(err);
  }
}

const body = z.object({ slug: z.string().min(1).max(64), favorite: z.boolean() });

/** Stars or unstars a tool for the signed-in person only. */
export async function POST(req: Request) {
  try {
    const { actor } = await toolsApiContext();
    const input = body.parse(await req.json().catch(() => ({})));
    return NextResponse.json({
      favorites: await setToolFavorite(db(), actor, input.slug, input.favorite),
    });
  } catch (err) {
    return apiError(err);
  }
}
