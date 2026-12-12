import { desc, sql } from 'drizzle-orm';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from '../errors';
import { AdobePdfServices, ProviderError } from './adobe';
import { OpenAiClient } from './openai';
import { providerMode, providerSettingsSchema, type ProviderEnv } from './settings';
import {
  getProviderSettings,
  limitUsage,
  providerTotals,
  PROVIDER_SETTINGS_KEY,
  type ProviderName,
} from './usage';

/** Founder Admin: provider status, usage, alerts and recent errors (no document content). */
export async function getProviderDashboard(db: Database, actor: ActorContext, env: ProviderEnv) {
  const settings = await getProviderSettings(db);
  const providers = await Promise.all(
    (['adobe', 'openai'] as ProviderName[]).map(async (p) => {
      const totals = await providerTotals(db, actor, p);
      const [stats] = (await withActor(db, actor, (tx) =>
        tx.execute(sql`
          select
            count(*) filter (where status = 'succeeded')::int as succeeded,
            count(*) filter (where status = 'failed')::int as failed,
            count(*) filter (where status = 'blocked')::int as blocked,
            count(*) filter (where mode = 'mock')::int as mock,
            coalesce(avg(duration_ms) filter (where status = 'succeeded'), 0)::int as avg_ms,
            coalesce(sum(input_tokens), 0)::bigint as input_tokens,
            coalesce(sum(output_tokens), 0)::bigint as output_tokens
          from provider_usage
          where provider = ${p} and created_at >= date_trunc('month', now())`),
      )) as unknown as {
        succeeded: number;
        failed: number;
        blocked: number;
        mock: number;
        avg_ms: number;
        input_tokens: string;
        output_tokens: string;
      }[];
      const byTool = (await withActor(db, actor, (tx) =>
        tx.execute(sql`
          select coalesce(tool_slug, operation) as tool, count(*)::int as calls,
            count(*) filter (where status = 'failed')::int as failed,
            coalesce(sum(cost_micros), 0)::bigint as cost_micros
          from provider_usage
          where provider = ${p} and created_at >= date_trunc('month', now())
          group by 1 order by 2 desc limit 30`),
      )) as unknown as { tool: string; calls: number; failed: number; cost_micros: string }[];
      const errors = await withActor(db, actor, (tx) =>
        tx
          .select({
            at: schema.providerUsage.createdAt,
            operation: schema.providerUsage.operation,
            tool: schema.providerUsage.toolSlug,
            status: schema.providerUsage.status,
            code: schema.providerUsage.errorCode,
            ref: schema.providerUsage.errorRef,
          })
          .from(schema.providerUsage)
          .where(
            sql`${schema.providerUsage.provider} = ${p} and ${schema.providerUsage.status} <> 'succeeded'`,
          )
          .orderBy(desc(schema.providerUsage.createdAt))
          .limit(20),
      );
      const alerts = await withActor(db, actor, (tx) =>
        tx
          .select()
          .from(schema.providerAlerts)
          .where(sql`${schema.providerAlerts.provider} = ${p}`)
          .orderBy(desc(schema.providerAlerts.createdAt))
          .limit(20),
      );
      const mode = providerMode(env, p);
      const free = p === 'adobe' ? settings.adobe.freeMonthlyTransactions : 0;
      return {
        provider: p,
        label: p === 'adobe' ? 'Adobe PDF Services' : 'OpenAI',
        configured: mode === 'live',
        mode,
        enabled: settings[p].enabled,
        totals,
        usage: limitUsage(p, settings, totals),
        remainingFree: p === 'adobe' ? Math.max(0, free - totals.monthTransactions) : null,
        stats: {
          succeeded: stats?.succeeded ?? 0,
          failed: stats?.failed ?? 0,
          blocked: stats?.blocked ?? 0,
          mock: stats?.mock ?? 0,
          avgMs: stats?.avg_ms ?? 0,
          inputTokens: Number(stats?.input_tokens ?? 0),
          outputTokens: Number(stats?.output_tokens ?? 0),
        },
        byTool: byTool.map((r) => ({ ...r, cost_micros: Number(r.cost_micros) })),
        errors,
        alerts,
      };
    }),
  );
  return { settings, providers };
}

export async function saveProviderSettings(db: Database, actor: ActorContext, raw: unknown) {
  const v = providerSettingsSchema.safeParse(raw);
  if (!v.success)
    throw new AppError('invalid', v.error.issues[0]?.message ?? 'Check the settings.');
  await withActor(db, actor, (tx) =>
    tx.execute(
      sql`select st_tools_save_settings(${PROVIDER_SETTINGS_KEY}, ${JSON.stringify(v.data)}::jsonb)`,
    ),
  );
}

/** Checks credentials without processing a document (no transaction is used). */
export async function testProviderConnection(
  provider: ProviderName,
  env: ProviderEnv,
  f: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const mode = providerMode(env, provider);
  if (mode !== 'live')
    return {
      ok: false,
      message:
        mode === 'mock'
          ? 'No credentials are configured. The mock provider is answering in this environment.'
          : 'No credentials are configured.',
    };
  try {
    if (provider === 'adobe') await new AdobePdfServices(env.adobe!, f).testConnection();
    else
      await new OpenAiClient(
        env.openai!.apiKey,
        env.openai!.model || 'gpt-5.4-mini',
        f,
      ).testConnection();
    return { ok: true, message: 'Connected.' };
  } catch (e) {
    const code = e instanceof ProviderError ? `${e.code} (${e.status})` : 'network error';
    return { ok: false, message: `Connection failed: ${code}.` };
  }
}
