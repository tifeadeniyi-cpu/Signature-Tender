import { and, eq, inArray, sql } from 'drizzle-orm';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from '../errors';
import { getBalances } from '../billing';
import { sendPaidRequest } from '../signing';
import {
  quoteServiceCredits,
  redeemDocumentCredits,
  releaseDocumentCredits,
  reserveDocumentCredits,
} from './service';

/**
 * Send for Signature paid with Document Credits. Used only when the workspace has no plan request
 * or signing credit left: those always go first, so a request is never paid twice, whether it is
 * sent from Documents or from the document workspace. The credits are reserved, the request is
 * sent, then the credits are charged; if sending fails, they are released.
 */
export const SEND_SERVICE = 'send-for-signature';

export async function quoteSendWithCredits(db: Database, actor: ActorContext, requestId: string) {
  const info = await withActor(db, actor, async (tx) => {
    const [req] = await tx
      .select({
        id: schema.signingRequests.id,
        workspaceId: schema.signingRequests.workspaceId,
        documentId: schema.signingRequests.documentId,
        status: schema.signingRequests.status,
      })
      .from(schema.signingRequests)
      .where(eq(schema.signingRequests.id, requestId));
    if (!req) throw new AppError('not_found', 'Request not found');
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.documentRecipients)
      .where(
        and(
          eq(schema.documentRecipients.documentId, req.documentId),
          inArray(schema.documentRecipients.role, ['signer', 'approver']),
        ),
      );
    const balances = await getBalances(tx, req.workspaceId);
    return {
      req,
      recipients: n,
      signingCreditsLeft: balances.available,
      unlimited: balances.unlimited,
    };
  });
  const q = await quoteServiceCredits(db, SEND_SERVICE, { recipients: info.recipients });
  return { ...info, quote: q };
}

export async function payRequestWithDocumentCredits(
  db: Database,
  actor: ActorContext,
  requestId: string,
  opts: { liveSendingEnabled: boolean; creditsEnabled: boolean },
  meta: Record<string, unknown> = {},
) {
  if (!opts.creditsEnabled)
    throw new AppError('forbidden', 'Paying with Document Credits is not available here.');
  const { req, quote, signingCreditsLeft, unlimited } = await quoteSendWithCredits(
    db,
    actor,
    requestId,
  );
  if (unlimited || signingCreditsLeft > 0)
    throw new AppError(
      'conflict',
      'This request is covered by your plan or signing credits. Send it without Document Credits.',
    );
  if (quote.overLimit) throw new AppError('invalid', quote.overLimit);
  if (!quote.credits) throw new AppError('conflict', 'Send for Signature has no credit price.');
  const hold = await reserveDocumentCredits(db, actor, req.workspaceId, {
    service: SEND_SERVICE,
    credits: quote.credits,
    referenceType: 'signing_request',
    referenceId: requestId,
    idempotencyKey: `send:${requestId}`,
    priceVersionId: quote.priceVersionId,
    units: { recipients: quote.units },
  });
  try {
    const sent = await sendPaidRequest(db, actor, requestId, opts, meta);
    await redeemDocumentCredits(db, hold.holdId);
    return { ...sent, credits: quote.credits };
  } catch (err) {
    await releaseDocumentCredits(db, hold.holdId).catch(() => undefined);
    throw err;
  }
}
