import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { getConfigValue } from '../config';
import { AppError } from '../errors';
import { ALERT_THRESHOLDS, resolveProviderSettings, type ProviderSettings } from './settings';

export const PROVIDER_SETTINGS_KEY = 'providers.settings';
export type ProviderName = 'adobe' | 'openai';

export async function getProviderSettings(db: Database): Promise<ProviderSettings> {
  return resolveProviderSettings(await getConfigValue(db, PROVIDER_SETTINGS_KEY, {}));
}

export interface ProviderTotals {
  monthTransactions: number;
  monthCostMicros: number;
  dayCostMicros: number;
}

export async function providerTotals(
  db: Database,
  actor: ActorContext,
  provider: ProviderName,
): Promise<ProviderTotals> {
  const [row] = (await withActor(db, actor, (tx) =>
    tx.execute(sql`select * from st_provider_totals(${provider})`),
  )) as unknown as { month_transactions: string; month_cost: string; day_cost: string }[];
  return {
    monthTransactions: Number(row?.month_transactions ?? 0),
    monthCostMicros: Number(row?.month_cost ?? 0),
    dayCostMicros: Number(row?.day_cost ?? 0),
  };
}

/** Percent used of each configured limit (0 when a limit is not set). */
export function limitUsage(provider: ProviderName, s: ProviderSettings, t: ProviderTotals) {
  const pct = (v: number, limit: number) => (limit > 0 ? Math.floor((v / limit) * 100) : 0);
  if (provider === 'adobe')
    return {
      transactions: pct(t.monthTransactions, s.adobe.monthlyTransactionLimit),
      monthSpend: pct(t.monthCostMicros, s.adobe.monthlySpendLimitMicros),
      daySpend: pct(t.dayCostMicros, s.adobe.dailySpendLimitMicros),
    };
  return {
    transactions: 0,
    monthSpend: pct(t.monthCostMicros, s.openai.monthlySpendLimitMicros),
    daySpend: pct(t.dayCostMicros, s.openai.dailySpendLimitMicros),
  };
}

/**
 * Checks a provider may be called now (live calls only). Blocks, records the block and refuses
 * when the provider is switched off or a hard limit is reached, so a run never incurs a charge the
 * founder did not allow. Nothing is charged to the customer for a blocked run.
 */
export async function guardProvider(
  db: Database,
  actor: ActorContext,
  provider: ProviderName,
  settings: ProviderSettings,
  ctx: { toolSlug?: string | null; workspaceId?: string | null; operation: string },
) {
  const cfg = settings[provider];
  const block = async (code: string, message: string) => {
    await logProviderUsage(db, actor, {
      provider,
      mode: 'live',
      operation: ctx.operation,
      toolSlug: ctx.toolSlug ?? null,
      workspaceId: ctx.workspaceId ?? null,
      status: 'blocked',
      transactions: 0,
      errorCode: code,
    });
    throw new AppError('conflict', message);
  };
  if (!cfg.enabled)
    await block('disabled', 'This tool is temporarily unavailable. Nothing was charged.');
  const totals = await providerTotals(db, actor, provider);
  const use = limitUsage(provider, settings, totals);
  if (cfg.hardLimit && Math.max(use.transactions, use.monthSpend, use.daySpend) >= 100)
    await block(
      'limit_reached',
      'This tool has reached its usage limit for now. Try again later. Nothing was charged.',
    );
  return totals;
}

export interface UsageEntry {
  provider: ProviderName;
  mode: 'live' | 'mock';
  operation: string;
  toolSlug?: string | null;
  workspaceId?: string | null;
  status: 'succeeded' | 'failed' | 'blocked';
  transactions?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costMicros?: number;
  durationMs?: number | null;
  errorCode?: string | null;
}

/** Records one provider call (metadata only) and raises spending alerts at 50/75/90/100%. */
export async function logProviderUsage(db: Database, actor: ActorContext, e: UsageEntry) {
  const errorRef = e.status === 'failed' ? randomBytes(5).toString('hex') : null;
  await withActor(db, actor, (tx) =>
    tx.insert(schema.providerUsage).values({
      provider: e.provider,
      mode: e.mode,
      operation: e.operation,
      toolSlug: e.toolSlug ?? null,
      workspaceId: e.workspaceId ?? null,
      userId: actor.userId,
      status: e.status,
      transactions: e.transactions ?? (e.status === 'succeeded' ? 1 : 0),
      inputTokens: e.inputTokens ?? null,
      outputTokens: e.outputTokens ?? null,
      costMicros: e.costMicros ?? 0,
      durationMs: e.durationMs ?? null,
      errorCode: e.errorCode ?? null,
      errorRef,
    }),
  );
  if (e.mode === 'live' && e.status === 'succeeded') await raiseAlerts(db, actor, e.provider);
  return errorRef;
}

async function raiseAlerts(db: Database, actor: ActorContext, provider: ProviderName) {
  const settings = await getProviderSettings(db);
  const t = await providerTotals(db, actor, provider);
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const day = now.toISOString().slice(0, 10);
  const checks: { metric: string; period: string; value: number; limit: number }[] =
    provider === 'adobe'
      ? [
          {
            metric: 'transactions',
            period: month,
            value: t.monthTransactions,
            limit: settings.adobe.monthlyTransactionLimit,
          },
          {
            metric: 'month_spend',
            period: month,
            value: t.monthCostMicros,
            limit: settings.adobe.monthlySpendLimitMicros,
          },
          {
            metric: 'day_spend',
            period: day,
            value: t.dayCostMicros,
            limit: settings.adobe.dailySpendLimitMicros,
          },
        ]
      : [
          {
            metric: 'month_spend',
            period: month,
            value: t.monthCostMicros,
            limit: settings.openai.monthlySpendLimitMicros,
          },
          {
            metric: 'day_spend',
            period: day,
            value: t.dayCostMicros,
            limit: settings.openai.dailySpendLimitMicros,
          },
        ];
  for (const c of checks) {
    if (c.limit <= 0) continue;
    for (const th of ALERT_THRESHOLDS) {
      if ((c.value / c.limit) * 100 < th) continue;
      await withActor(db, actor, (tx) =>
        tx
          .insert(schema.providerAlerts)
          .values({
            provider,
            period: c.period,
            metric: c.metric,
            threshold: th,
            value: c.value,
            limitValue: c.limit,
          })
          .onConflictDoNothing(),
      ).catch(() => undefined);
    }
  }
}
