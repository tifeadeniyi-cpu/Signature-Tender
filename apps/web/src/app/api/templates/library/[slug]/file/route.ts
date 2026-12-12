import { headers } from 'next/headers';
import { readLibraryFile, AppError } from '@st/core';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { apiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** A Signature Tender Library template PDF (published entries only), for previews. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    const session = await auth().api.getSession({ headers: await headers() });
    if (!session || !session.user.emailVerified)
      throw new AppError('unauthenticated', 'Sign in to view templates');
    const { slug } = await params;
    if (!/^[a-z0-9-]{2,80}$/.test(slug)) throw new AppError('not_found', 'Template not found');
    const { bytes, filename } = await readLibraryFile(db(), { userId: session.user.id }, slug);
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        // The same for everyone who can see it; safe to cache privately in the browser.
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
