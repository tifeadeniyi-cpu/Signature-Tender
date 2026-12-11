import { readToolOutput, readToolOutputZip } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { apiError } from '@/lib/api';
import { pdfResponse, toolSessionContext } from '@/lib/document-tools';

export const dynamic = 'force-dynamic';

/** The current result. `?part=N` for one split file, `?zip=1` for all of them, `?download=1` to save. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, session } = await toolSessionContext((await params).id);
    const url = new URL(req.url);
    const download = url.searchParams.get('download') === '1';
    if (url.searchParams.get('zip') === '1') {
      const z = await readToolOutputZip(db(), storage(), actor, session.id);
      return pdfResponse(z.bytes, z.name, true, 'application/zip');
    }
    const partRaw = url.searchParams.get('part');
    const part = partRaw === null ? undefined : Number(partRaw);
    if (part !== undefined && (!Number.isInteger(part) || part < 0))
      return Response.json({ error: 'Invalid part' }, { status: 422 });
    const f = await readToolOutput(db(), storage(), actor, session.id, part);
    return pdfResponse(f.bytes, f.name, download);
  } catch (err) {
    return apiError(err);
  }
}
