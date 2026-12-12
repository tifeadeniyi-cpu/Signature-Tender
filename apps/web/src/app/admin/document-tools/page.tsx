import {
  getDocumentToolsReport,
  getProviderDashboard,
  getToolsAdmin,
  getCreditSettings,
  quoteCredits,
  TOOLS,
} from '@st/core';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert, Badge } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { providerEnv } from '@/lib/env';
import { requireAdmin } from '@/lib/session';
import { AdminForm } from '../credits/forms';
import { TestConnectionButton } from './test-button';
import { saveProviderSettingsAction, saveToolsAdminAction, testProviderAction } from './actions';

export const metadata = { title: 'Document Tools' };
export const dynamic = 'force-dynamic';

const usd = (micros: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 4,
  }).format(micros / 1_000_000);
const cents = (c: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(c / 100);
const input = 'h-9 w-full rounded-lg border border-border px-2 text-sm';

export default async function AdminDocumentToolsPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>;
}) {
  const { user } = await requireAdmin('settings.manage', 'document-tools');
  const actor = { userId: user.id };
  const days = Math.min(365, Math.max(1, Number((await searchParams).days) || 30));
  const [report, dash, admin, costs] = await Promise.all([
    getDocumentToolsReport(db(), actor, days).catch(() => null),
    getProviderDashboard(db(), actor, providerEnv()).catch(() => null),
    getToolsAdmin(db()),
    getCreditSettings(db()),
  ]);
  if (!report || !dash)
    return <Alert tone="info">Only platform admins can manage Document Tools.</Alert>;
  const credUsd = 0.01; // reference: 1 credit = $0.01 at the published USD rate
  const tools = TOOLS.filter((t) => t.workspace);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl text-heading">Document Tools</h1>
        <p className="text-sm">
          Tools, prices, external providers, spending limits and profitability. Aggregates only: no
          document content, file names or customer names appear here.
        </p>
      </div>

      <Card>
        <CardHeader title={`Usage and profitability (last ${days} days)`} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-text">
              <tr>
                <th className="py-2">Tool</th>
                <th className="text-right">Runs</th>
                <th className="text-right">Success</th>
                <th className="text-right">Avg time</th>
                <th className="text-right">Credits</th>
                <th className="text-right">Pay Once</th>
                <th className="text-right">Revenue*</th>
                <th className="text-right">Cost (est.)</th>
                <th className="text-right">Gross margin</th>
              </tr>
            </thead>
            <tbody>
              {report.by_tool.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-3 text-slate-text">
                    No runs yet.
                  </td>
                </tr>
              ) : null}
              {report.by_tool.map((r) => {
                const revenue =
                  Number(r.credits) * credUsd * 1_000_000 + Number(r.pay_once_cents) * 10_000;
                const cost = Number(r.cost_micros);
                const margin = revenue > 0 ? Math.round(((revenue - cost) / revenue) * 100) : null;
                return (
                  <tr key={r.tool} className="border-t border-border">
                    <td className="py-2">{TOOLS.find((t) => t.slug === r.tool)?.name ?? r.tool}</td>
                    <td className="text-right">{r.operations}</td>
                    <td className="text-right">
                      {r.operations
                        ? Math.round((Number(r.succeeded) / Number(r.operations)) * 100)
                        : 0}
                      %
                    </td>
                    <td className="text-right">{(r.avg_ms / 1000).toFixed(1)}s</td>
                    <td className="text-right">{Number(r.credits).toLocaleString('en-US')}</td>
                    <td className="text-right">{cents(Number(r.pay_once_cents))}</td>
                    <td className="text-right">{usd(revenue)}</td>
                    <td className="text-right">{usd(cost)}</td>
                    <td className="text-right">{margin === null ? '—' : `${margin}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-text">
          *Revenue values credits at the published USD rate (1 credit = $0.01) plus Pay Once
          payments. Cost is built-in processing estimates plus actual provider costs recorded per
          call.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 text-sm">
          <div>
            <p className="font-semibold text-heading">By country</p>
            <ul>
              {report.by_country.map((c) => (
                <li key={c.country} className="flex justify-between">
                  <span>{c.country}</span>
                  <span>{c.operations}</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="font-semibold text-heading">By account type</p>
            <ul>
              {report.by_account_type.map((c) => (
                <li key={c.account_type} className="flex justify-between">
                  <span className="capitalize">{c.account_type}</span>
                  <span>{c.operations}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Tools and one-time prices" />
        <AdminForm action={saveToolsAdminAction} submit="Save tool settings">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-text">
                <tr>
                  <th className="py-2">Tool</th>
                  <th>Provider</th>
                  <th>Enabled</th>
                  <th>Credits / run</th>
                  <th>Pay Once (USD)</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((t) => (
                  <tr key={t.slug} className="border-t border-border">
                    <td className="py-2">
                      {t.name} {t.beta ? <Badge tone="neutral">Beta</Badge> : null}
                    </td>
                    <td className="text-xs">
                      {t.provider === 'built_in'
                        ? 'In-house'
                        : t.provider === 'mixed'
                          ? 'In-house + Adobe'
                          : t.provider === 'adobe'
                            ? 'Adobe'
                            : 'OpenAI'}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        name={`enabled:${t.slug}`}
                        defaultChecked={!admin.disabled.includes(t.slug)}
                        aria-label={`${t.name} enabled`}
                      />
                    </td>
                    <td>{quoteCredits(t, 0, costs, admin)}</td>
                    <td>
                      <input
                        name={`once:${t.slug}`}
                        defaultValue={
                          admin.oneTimeCents[t.slug]
                            ? (admin.oneTimeCents[t.slug]! / 100).toFixed(2)
                            : ''
                        }
                        placeholder="Not offered"
                        className={`${input} max-w-28`}
                        aria-label={`${t.name} one-time price`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-text">
            Credit costs per tool are set in Document Credits → Service costs. Provider tools add a
            page surcharge:
          </p>
          <div className="mt-2 grid max-w-xl grid-cols-3 gap-2 text-sm">
            <label>
              Included pages
              <input
                name="includedPages"
                defaultValue={admin.pageSurcharge.includedPages}
                className={input}
              />
            </label>
            <label>
              Extra credits per block
              <input
                name="perBlock"
                defaultValue={admin.pageSurcharge.perBlock}
                className={input}
              />
            </label>
            <label>
              Pages per block
              <input
                name="blockPages"
                defaultValue={admin.pageSurcharge.blockPages}
                className={input}
              />
            </label>
          </div>
        </AdminForm>
      </Card>

      {dash.providers.map((p) => {
        const s = p.provider === 'adobe' ? dash.settings.adobe : dash.settings.openai;
        const used = Math.max(p.usage.transactions, p.usage.monthSpend, p.usage.daySpend);
        return (
          <Card key={p.provider}>
            <CardHeader
              title={p.label}
              action={
                <span className="flex items-center gap-2">
                  <Badge
                    tone={p.mode === 'live' ? 'success' : p.mode === 'mock' ? 'warning' : 'neutral'}
                  >
                    {p.mode === 'live'
                      ? 'Connected'
                      : p.mode === 'mock'
                        ? 'Not configured · mock'
                        : 'Not configured'}
                  </Badge>
                  {!p.enabled ? <Badge tone="error">Switched off</Badge> : null}
                </span>
              }
            />
            {used >= 50 ? (
              <Alert tone={used >= 90 ? 'error' : 'warning'}>
                {used >= 100 ? 'Limit reached.' : `${used}% of a limit used this period.`}{' '}
                {used >= 100 && s.hardLimit
                  ? 'Live calls are suspended until the next period or a higher limit.'
                  : null}
              </Alert>
            ) : null}
            <dl className="grid gap-4 text-sm sm:grid-cols-4">
              {p.provider === 'adobe' ? (
                <>
                  <div>
                    <dt className="text-slate-text">Transactions this month</dt>
                    <dd className="font-display text-2xl">{p.totals.monthTransactions}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-text">Free tier remaining</dt>
                    <dd className="font-display text-2xl">{p.remainingFree}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt className="text-slate-text">Input tokens (month)</dt>
                    <dd className="font-display text-2xl">
                      {p.stats.inputTokens.toLocaleString('en-US')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-text">Output tokens (month)</dt>
                    <dd className="font-display text-2xl">
                      {p.stats.outputTokens.toLocaleString('en-US')}
                    </dd>
                  </div>
                </>
              )}
              <div>
                <dt className="text-slate-text">Estimated spend (month / today)</dt>
                <dd className="font-display text-2xl">{usd(p.totals.monthCostMicros)}</dd>
                <dd className="text-xs">{usd(p.totals.dayCostMicros)} today</dd>
              </div>
              <div>
                <dt className="text-slate-text">Calls: ok / failed / blocked / mock</dt>
                <dd className="font-display text-2xl">
                  {p.stats.succeeded} / {p.stats.failed} / {p.stats.blocked} / {p.stats.mock}
                </dd>
                <dd className="text-xs">avg {(p.stats.avgMs / 1000).toFixed(1)}s</dd>
              </div>
            </dl>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <TestConnectionButton action={testProviderAction.bind(null, p.provider)} />
              <span className="text-xs text-slate-text">
                No document transaction is used. Credentials are environment secrets:{' '}
                {p.provider === 'adobe'
                  ? 'PDF_SERVICES_CLIENT_ID and PDF_SERVICES_CLIENT_SECRET'
                  : 'OPENAI_API_KEY and OPENAI_MODEL'}
                .
              </span>
            </div>
            {p.byTool.length ? (
              <table className="mt-4 w-full text-sm">
                <thead className="text-left text-xs text-slate-text">
                  <tr>
                    <th>Tool</th>
                    <th className="text-right">Calls</th>
                    <th className="text-right">Failed</th>
                    <th className="text-right">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {p.byTool.map((r) => (
                    <tr key={r.tool} className="border-t border-border">
                      <td className="py-1">{r.tool}</td>
                      <td className="text-right">{r.calls}</td>
                      <td className="text-right">{r.failed}</td>
                      <td className="text-right">{usd(r.cost_micros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {p.errors.length ? (
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer font-semibold text-heading">
                  Recent errors ({p.errors.length})
                </summary>
                <ul className="mt-2 flex flex-col gap-1 text-xs">
                  {p.errors.map((e, i) => (
                    <li key={i}>
                      {e.at.toISOString().slice(0, 16).replace('T', ' ')} · {e.status} ·{' '}
                      {e.operation} · {e.code ?? '—'} {e.ref ? `· ref ${e.ref}` : ''}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {p.alerts.length ? (
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer font-semibold text-heading">
                  Spending alerts ({p.alerts.length})
                </summary>
                <ul className="mt-2 flex flex-col gap-1 text-xs">
                  {p.alerts.map((a) => (
                    <li key={a.id}>
                      {a.period} · {a.metric} reached {a.threshold}%
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <AdminForm
              action={saveProviderSettingsAction}
              submit={`Save ${p.label} settings`}
              className="mt-4 border-t border-border pt-4"
            >
              {/* Both providers are saved together; carry the other provider's values unchanged. */}
              <ProviderFields
                provider="adobe"
                hidden={p.provider !== 'adobe'}
                s={dash.settings.adobe}
              />
              <ProviderFields
                provider="openai"
                hidden={p.provider !== 'openai'}
                s={dash.settings.openai}
              />
            </AdminForm>
          </Card>
        );
      })}
    </div>
  );
}

function ProviderFields({
  provider,
  hidden,
  s,
}: {
  provider: 'adobe' | 'openai';
  hidden: boolean;
  s: Record<string, number | string | boolean>;
}) {
  const m = (k: string) => (Number(s[k]) / 1_000_000).toString();
  if (hidden)
    return (
      <>
        {Object.entries(s).map(([k, v]) =>
          typeof v === 'boolean' ? (
            v ? (
              <input key={k} type="hidden" name={`${provider}.${k}`} value="on" />
            ) : null
          ) : null,
        )}
        {provider === 'adobe' ? (
          <>
            <input
              type="hidden"
              name="adobe.monthlyTransactionLimit"
              value={String(s.monthlyTransactionLimit)}
            />
            <input
              type="hidden"
              name="adobe.costPerTransaction"
              value={m('costPerTransactionMicros')}
            />
            <input type="hidden" name="adobe.daily" value={m('dailySpendLimitMicros')} />
            <input type="hidden" name="adobe.monthly" value={m('monthlySpendLimitMicros')} />
          </>
        ) : (
          <>
            <input type="hidden" name="openai.model" value={String(s.model)} />
            <input type="hidden" name="openai.inputPerMillion" value={m('inputPerMillionMicros')} />
            <input
              type="hidden"
              name="openai.outputPerMillion"
              value={m('outputPerMillionMicros')}
            />
            <input type="hidden" name="openai.daily" value={m('dailySpendLimitMicros')} />
            <input type="hidden" name="openai.monthly" value={m('monthlySpendLimitMicros')} />
            <input type="hidden" name="openai.maxInputChars" value={String(s.maxInputChars)} />
            <input type="hidden" name="openai.maxOutputTokens" value={String(s.maxOutputTokens)} />
          </>
        )}
      </>
    );
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-3">
      <label className="flex items-center gap-2">
        <input type="checkbox" name={`${provider}.enabled`} defaultChecked={Boolean(s.enabled)} />{' '}
        Enabled
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          name={`${provider}.hardLimit`}
          defaultChecked={Boolean(s.hardLimit)}
        />{' '}
        Suspend at hard limit
      </label>
      <span />
      {provider === 'adobe' ? (
        <>
          <label>
            Monthly transaction limit
            <input
              name="adobe.monthlyTransactionLimit"
              defaultValue={String(s.monthlyTransactionLimit)}
              className={input}
            />
          </label>
          <label>
            Cost per transaction beyond free tier (USD)
            <input
              name="adobe.costPerTransaction"
              defaultValue={m('costPerTransactionMicros')}
              className={input}
            />
          </label>
          <span />
          <label>
            Daily spending limit (USD, 0 = none)
            <input name="adobe.daily" defaultValue={m('dailySpendLimitMicros')} className={input} />
          </label>
          <label>
            Monthly spending limit (USD, 0 = none)
            <input
              name="adobe.monthly"
              defaultValue={m('monthlySpendLimitMicros')}
              className={input}
            />
          </label>
        </>
      ) : (
        <>
          <label>
            Model
            <input name="openai.model" defaultValue={String(s.model)} className={input} />
          </label>
          <label>
            Input price per 1M tokens (USD)
            <input
              name="openai.inputPerMillion"
              defaultValue={m('inputPerMillionMicros')}
              className={input}
            />
          </label>
          <label>
            Output price per 1M tokens (USD)
            <input
              name="openai.outputPerMillion"
              defaultValue={m('outputPerMillionMicros')}
              className={input}
            />
          </label>
          <label>
            Daily spending limit (USD)
            <input
              name="openai.daily"
              defaultValue={m('dailySpendLimitMicros')}
              className={input}
            />
          </label>
          <label>
            Monthly spending limit (USD)
            <input
              name="openai.monthly"
              defaultValue={m('monthlySpendLimitMicros')}
              className={input}
            />
          </label>
          <label>
            Most document characters sent
            <input
              name="openai.maxInputChars"
              defaultValue={String(s.maxInputChars)}
              className={input}
            />
          </label>
          <label>
            Most output tokens
            <input
              name="openai.maxOutputTokens"
              defaultValue={String(s.maxOutputTokens)}
              className={input}
            />
          </label>
        </>
      )}
    </div>
  );
}
