import Link from 'next/link';
import { formatMoney } from '@st/core';
import {
  getStudioAdminReport,
  studioReconciliation,
  STUDIO_FONTS,
  FONT_CATEGORIES,
  SIGNATURE_TEMPLATES,
  TEMPLATE_CATEGORIES,
} from '@st/core/studio/server';
import { cn } from '@/lib/cn';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { studioSettings } from '@/lib/studio';
import { retryAssetsAction, toggleFontAction } from './actions';
import { StudioSettingsForm } from './settings-form';

export const metadata = { title: 'Signature Studio' };

const FUNNEL = [
  ['studio_visited', 'Visited the Studio'],
  ['design_started', 'Started a design'],
  ['auth_started', 'Asked to sign in'],
  ['draft_claimed', 'Signed in with a draft'],
  ['checkout_started', 'Started checkout'],
  ['purchase_completed', 'Paid'],
  ['download_clicked', 'Downloaded'],
] as const;

const when = (d: Date | null) =>
  d
    ? new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(d) + ' UTC'
    : '—';

const TABS = [
  ['overview', 'Overview'],
  ['purchases', 'Designs & Purchases'],
  ['fonts', 'Fonts & Styles'],
  ['downloads', 'Downloads'],
  ['settings', 'Pricing & Settings'],
  ['reconciliation', 'Reconciliation Monitor'],
] as const;
type Tab = (typeof TABS)[number][0];

const ISSUE_LABEL: Record<string, string> = {
  paid_without_entitlement: 'Paid, but no download access',
  refunded_still_active: 'Refunded or disputed, but access still active',
  asset_failed: 'Access issued, but a file failed to generate',
  duplicate_paid_purchase: 'More than one paid purchase for one design',
  download_failed: 'Download failed',
};

export default async function AdminStudioPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { user: staff } = await requireAdmin('settings.manage', 'signature_studio');
  const want = (await searchParams).tab;
  const tab: Tab = TABS.map((t) => t[0]).find((t) => t === want) ?? 'overview';
  const [report, settings, recon] = await Promise.all([
    getStudioAdminReport(db(), staff.id),
    studioSettings(),
    studioReconciliation(db(), staff.id).catch(() => null),
  ]);
  const ev = Object.fromEntries(report.funnel.map((f) => [f.event, f]));
  const paid = report.totals.find((t) => t.status === 'paid');
  const refunded = report.totals.filter((t) =>
    ['refunded', 'disputed', 'duplicate'].includes(t.status),
  );
  const visits = ev['studio_visited']?.people ?? 0;
  const conversion = visits ? `${(((paid?.n ?? 0) / visits) * 100).toFixed(1)}%` : '—';
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl text-heading">Signature Studio</h1>
        <p className="text-sm">
          Sales, conversion and settings. Names, artwork and emails are never shown here.
        </p>
      </div>
      <nav aria-label="Signature Studio admin" className="overflow-x-auto border-b border-border">
        <ul className="flex min-w-max gap-1">
          {TABS.map(([id, label]) => (
            <li key={id}>
              <Link
                href={`/admin/signature-studio?tab=${id}`}
                aria-current={tab === id ? 'page' : undefined}
                className={cn(
                  'inline-block border-b-2 px-3 py-2 text-sm font-semibold',
                  tab === id ? 'border-gold text-heading' : 'border-transparent text-slate-text',
                )}
              >
                {label}
                {id === 'reconciliation' && recon?.length ? (
                  <span className="ml-1 rounded-full bg-warning-bg px-1.5 text-xs text-warning">
                    {recon.length}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {tab === 'overview' ? (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            {[
              ['Paid designs', String(paid?.n ?? 0)],
              ['Revenue', formatMoney(paid?.cents ?? 0, 'USD')],
              ['Refunded or disputed', String(refunded.reduce((a, t) => a + t.n, 0))],
              [
                'Buyers who later sent a document',
                `${report.conversion?.buyers_sent ?? 0} of ${report.conversion?.buyers ?? 0}`,
              ],
            ].map(([k, v]) => (
              <Card key={k}>
                <p className="text-xs uppercase tracking-wide text-slate-500">{k}</p>
                <p className="mt-1 font-display text-2xl text-heading">{v}</p>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {[
              ['Studio sessions (30 days)', String(visits)],
              ['Designs created (30 days)', String(ev['design_started']?.people ?? 0)],
              ['Conversion (visit to purchase)', conversion],
            ].map(([k, v]) => (
              <Card key={k}>
                <p className="text-xs uppercase tracking-wide text-slate-500">{k}</p>
                <p className="mt-1 font-display text-2xl text-heading">{v}</p>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader title="Funnel (last 30 days)" />
            <ol className="grid gap-2 sm:grid-cols-7">
              {FUNNEL.map(([k, label]) => (
                <li key={k} className="rounded-lg bg-ivory p-3">
                  <p className="text-xs text-slate-text">{label}</p>
                  <p className="font-display text-xl text-heading">{ev[k]?.people ?? 0}</p>
                </li>
              ))}
            </ol>
            <p className="mt-2 text-xs text-slate-text">
              People counted once per account or browser. Buyers who paid for a signing request
              afterwards: {report.conversion?.buyers_paid_request ?? 0}.
            </p>
          </Card>
        </>
      ) : null}
      {tab === 'purchases' ? (
        <>
          <Card>
            <CardHeader title="Recent transactions" />
            {report.recent.length === 0 ? (
              <p className="text-sm">None yet.</p>
            ) : (
              <div
                className="overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Recent transactions"
              >
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2">Purchase</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th>Refunded</th>
                      <th>Created</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {report.recent.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2 font-mono text-xs">{r.id.slice(0, 8)}</td>
                        <td>{r.status}</td>
                        <td>{formatMoney(r.amountCents, r.currency)}</td>
                        <td>{r.refunded ? formatMoney(r.refunded, r.currency) : '—'}</td>
                        <td>{when(r.createdAt)}</td>
                        <td className="max-w-xs truncate text-xs">{r.failureReason ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}
      {tab === 'downloads' ? (
        <>
          <Card>
            <CardHeader title="Downloads (last 30 days)" />
            <p className="font-display text-2xl text-heading">
              {ev['download_clicked']?.people ?? 0}
            </p>
            <p className="text-xs text-slate-text">
              People who downloaded a purchased design. Repeat downloads are never charged.
            </p>
          </Card>
          <Card>
            <CardHeader title="Failed file generation" />
            {report.failedAssets.length === 0 ? (
              <p className="text-sm">None. Customers are never charged again for a retry.</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {report.failedAssets.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                    <span>
                      <span className="font-mono text-xs">{a.purchaseId.slice(0, 8)}</span> ·{' '}
                      {a.format.toUpperCase()} · {a.attempts} attempts · {a.error}
                    </span>
                    <form action={retryAssetsAction.bind(null, a.purchaseId)}>
                      <Button type="submit" size="sm" variant="secondary">
                        Retry
                      </Button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      ) : null}
      {tab === 'fonts' ? (
        <>
          <Card>
            <CardHeader
              title="Font library"
              description="The 48 listed fonts customers can pick, by category. Every font is SIL Open Font License or Apache 2.0, both of which allow commercial use and exporting signature artwork. Switching a font off hides it from new designs; designs that already use it keep rendering."
            />
            {FONT_CATEGORIES.map((c) => (
              <div key={c.id} className="mt-4">
                <h3 className="text-sm font-semibold text-heading">{c.label}</h3>
                <div
                  className="overflow-x-auto"
                  tabIndex={0}
                  role="region"
                  aria-label={`${c.label} fonts`}
                >
                  <table className="mt-2 w-full min-w-[640px] text-left text-sm">
                    <thead className="text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-1.5">Font</th>
                        <th>Licence</th>
                        <th>Export</th>
                        <th>Status</th>
                        <th>Featured</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {STUDIO_FONTS.filter((f) => f.listed && f.category === c.id).map((f) => {
                        const on = !settings.disabledFonts.includes(f.id);
                        const featured =
                          settings.featuredFonts.includes(f.id) ||
                          (settings.featuredFonts.length === 0 && f.featured);
                        return (
                          <tr key={f.id}>
                            <td className="py-1.5">{f.name}</td>
                            <td>
                              <a
                                href={`/studio-fonts/licenses/${f.id}.txt`}
                                className="text-primary underline"
                              >
                                {f.license}
                              </a>
                            </td>
                            <td>Approved</td>
                            <td>
                              <form action={toggleFontAction.bind(null, f.id, 'enabled')}>
                                <Button
                                  type="submit"
                                  size="sm"
                                  variant={on ? 'secondary' : 'ghost'}
                                  aria-label={`${on ? 'Disable' : 'Enable'} ${f.name}`}
                                >
                                  {on ? 'Enabled' : 'Disabled'}
                                </Button>
                              </form>
                            </td>
                            <td>
                              <form action={toggleFontAction.bind(null, f.id, 'featured')}>
                                <Button
                                  type="submit"
                                  size="sm"
                                  variant={featured ? 'secondary' : 'ghost'}
                                  aria-label={`${featured ? 'Unfeature' : 'Feature'} ${f.name}`}
                                >
                                  {featured ? 'Featured' : 'Not featured'}
                                </Button>
                              </form>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            <p className="mt-4 text-xs text-slate-text">
              {STUDIO_FONTS.filter((f) => !f.listed).length} earlier fonts stay installed only so
              existing designs keep rendering; they are not offered for new designs.
            </p>
          </Card>
          <Card>
            <CardHeader
              title="Signature templates"
              description="Curated starting styles shown in the Signature Templates tab."
            />
            <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {SIGNATURE_TEMPLATES.map((t) => (
                <li key={t.id} className="rounded-lg bg-ivory p-2">
                  <span className="font-semibold text-heading">{t.name}</span>{' '}
                  <span className="text-xs text-slate-text">
                    {TEMPLATE_CATEGORIES.find((c) => c.id === t.category)?.label} ·{' '}
                    {STUDIO_FONTS.find((f) => f.id === t.font)?.name}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : null}
      {tab === 'settings' ? (
        <>
          <Card>
            <CardHeader title="Prices by country" />
            <p className="text-sm">
              The Studio price is {formatMoney(settings.priceCents, settings.currency)} in the
              United States. Approved prices for Canada, the United Kingdom, Australia and other
              markets are the &quot;Studio design&quot; column of the{' '}
              <Link href="/admin/pricing" className="font-semibold text-primary underline">
                price workbook
              </Link>
              . Customers are charged those local prices only while local checkout is switched on
              there.
            </p>
          </Card>
          <Card>
            <CardHeader title="Settings" />
            <StudioSettingsForm settings={settings} />
          </Card>
        </>
      ) : null}
      {tab === 'reconciliation' ? (
        <Card>
          <CardHeader
            title="Reconciliation monitor"
            description="Purchases where payment, download access and files disagree. Ids, amounts and states only."
          />
          {recon === null ? (
            <p className="text-sm">Only platform admins can run the reconciliation check.</p>
          ) : recon.length === 0 ? (
            <p className="text-sm">
              Everything matches: every paid design has access and its files.
            </p>
          ) : (
            <div
              className="overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Reconciliation issues"
            >
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2">Issue</th>
                    <th>Purchase</th>
                    <th>Payment</th>
                    <th>Amount</th>
                    <th>Detail</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {recon.map((r, i) => (
                    <tr key={`${r.issue}-${r.purchase_id}-${i}`}>
                      <td className="py-2">{ISSUE_LABEL[r.issue] ?? r.issue}</td>
                      <td className="font-mono text-xs">{r.purchase_id?.slice(0, 8)}</td>
                      <td>{r.payment_status}</td>
                      <td>{formatMoney(r.amount_cents, r.currency)}</td>
                      <td className="max-w-xs truncate text-xs">{r.detail ?? ''}</td>
                      <td>{when(r.at ? new Date(r.at) : null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
