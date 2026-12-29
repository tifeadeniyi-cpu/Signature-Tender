import { timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';
import { retryFailedFinalizations } from '@st/core';
import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { dispatchNotifications } from '@/lib/notifications';
import { runWebhookDispatch } from '@/lib/webhooks';
import { integrationSecretsReady, runIntegrationJobQueue } from '@/lib/integrations';
import { reconcileRevenue } from '@/lib/revenue-reconcile';
import { documentCreditsOn } from '@/lib/billing';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authorized(req: Request) {
  const secret = env().CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Retries documents that failed to finish. A successful finish queues the completion emails in
 * the same transaction (notifications outbox), so they are sent here and retried by the
 * notifications sweep if the email provider is down.
 */
async function retryFinishing() {
  const runs = await retryFailedFinalizations(db(), storage(), {
    appUrl: env().BETTER_AUTH_URL,
    rewards: await documentCreditsOn(),
  });
  for (const r of runs) {
    if (!r.ok) continue;
    await dispatchNotifications({ requestId: r.requestId }).catch((err) =>
      console.error('[ops-alert] Completion email dispatch failed after retry', err),
    );
  }
  const summary = {
    attempted: runs.length,
    succeeded: runs.filter((r) => r.ok).length,
    failed: runs.filter((r) => !r.ok).map((r) => r.requestId),
  };
  console.log(JSON.stringify({ event: 'finalization.retry', ...summary }));
  return summary;
}

/**
 * Vercel Cron (scheduled maintenance): sends due webhook deliveries, runs due integration jobs and
 * retries documents that failed to finish. Refuses to run without CRON_SECRET.
 */
export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const finishing = await retryFinishing();
  const result = await runWebhookDispatch();
  console.log(
    JSON.stringify({ event: 'webhooks.dispatch', ...(result ?? { skipped: 'public_api off' }) }),
  );
  // Integration jobs (automations such as saving signed copies). Until the shared background queue
  // exists, they also run right after the actions that queue them.
  const integrations = integrationSecretsReady()
    ? await runIntegrationJobQueue().catch((err) => {
        console.error('[integrations] job run failed', err);
        return { error: true };
      })
    : { skipped: 'secrets key missing' };
  console.log(JSON.stringify({ event: 'integrations.jobs', ...integrations }));
  // Daily finance reconciliation (Transactions & Revenue alerts). Read-only towards Stripe.
  const reconciliation = await reconcileRevenue(null).catch((err) => {
    console.error('[revenue] reconciliation failed', err);
    return { error: true };
  });
  console.log(JSON.stringify({ event: 'revenue.reconciliation', ...reconciliation }));
  return Response.json({
    webhooks: result ?? { skipped: true },
    finishing,
    integrations,
    reconciliation,
  });
}
