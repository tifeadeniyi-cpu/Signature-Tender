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
    const ref = part === undefined ? session.output : session.output?.parts?.[part];
    const type = ref?.contentType ?? 'application/pdf';
    // Only PDFs and images are shown inline; other formats always download.
    const inline = type === 'application/pdf' || type.startsWith('image/');
    return pdfResponse(f.bytes, f.name, download || !inline, type);
  } catch (err) {
    return apiError(err);
  }
}
