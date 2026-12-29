import { getCreditReport, getCreditSettings, listCreditRates, formatCreditMoney } from '@st/core';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert, Badge } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { createRateDraftAction, publishRateAction, saveCreditSettingsAction } from './actions';
import { AdminForm, PublishButton } from './forms';

export const metadata = { title: 'Document Credits' };
const fmt = (n: number) => n.toLocaleString('en-US');
const dfmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const PLAN_CODES = ['starter', 'business', 'team'];

export default async function AdminCreditsPage() {
  const { user } = await requireAdmin('settings.manage', 'credits');
  const actor = { userId: user.id };
  const [rates, report, settings] = await Promise.all([
    listCreditRates(db(), actor).catch(() => null),
    getCreditReport(db(), actor).catch(() => null),
    getCreditSettings(db()),
  ]);
  if (!rates || !report)
    return <Alert tone="info">Only platform admins can manage Document Credits.</Alert>;
  const gross = report.purchases.reduce((s, p) => s + p.gross, 0);
  const refunded = report.purchases.reduce((s, p) => s + p.refunded, 0);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl text-heading">Document Credits</h1>
        <p className="text-sm">
          Sale rate, packages, service costs and plan allowances, with aggregate reporting. No
          customer documents, names or signatures appear here.
        </p>
      </div>

      <Card>
        <CardHeader title="Collections and usage" />
        <dl className="grid gap-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-slate-text">
              Credit purchase collections (USD-equivalent not converted)
            </dt>
            <dd className="font-display text-2xl">{formatCreditMoney(gross, 'USD')}</dd>
          </div>
          <div>
            <dt className="text-slate-text">Refunded</dt>
            <dd className="font-display text-2xl">{formatCreditMoney(refunded, 'USD')}</dd>
          </div>
          <div>
            <dt className="text-slate-text">Credits redeemed (all organizations)</dt>
            <dd className="font-display text-2xl">{fmt(report.orgConsumption.credits)}</dd>
          </div>
          <div>
            <dt className="text-slate-text">Unspent purchased credits at the USD rate</dt>
            <dd className="font-display text-2xl">
              {formatCreditMoney(report.outstandingPurchasedReferenceMinor, 'USD')}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-slate-text">
          Purchases are collections; redemptions are service usage and are never counted as a second
          revenue. Payment fees are not recorded by Signature Tender (see Stripe). The unspent
          figure is a reference value for the credit liability, not an accounting entry; revenue
          recognition follows the company&apos;s approved accounting policy.
        </p>
        <div className="mt-4 grid gap-6 md:grid-cols-2">
          <table className="text-left text-sm">
            <caption className="text-left font-semibold">Credit purchases by market</caption>
            <thead className="text-xs text-slate-text">
              <tr>
                <th>Currency</th>
                <th>Country</th>
                <th className="text-right">Payments</th>
                <th className="text-right">Credits</th>
                <th className="text-right">Gross</th>
              </tr>
            </thead>
            <tbody>
              {report.purchases.length ? (
                report.purchases.map((p) => (
                  <tr key={`${p.currency}-${p.country}`} className="border-t border-border">
                    <td>{p.currency}</td>
                    <td>{p.country || '—'}</td>
                    <td className="text-right">{fmt(p.payments)}</td>
                    <td className="text-right">{fmt(p.credits)}</td>
                    <td className="text-right">{formatCreditMoney(p.gross, p.currency)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="py-2 text-slate-text">
                    No credit purchases yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <table className="text-left text-sm">
            <caption className="text-left font-semibold">Credit usage by service</caption>
            <thead className="text-xs text-slate-text">
              <tr>
                <th>Service</th>
                <th className="text-right">Operations</th>
                <th className="text-right">Credits</th>
              </tr>
            </thead>
            <tbody>
              {report.usageByService.length ? (
                report.usageByService.map((u) => (
                  <tr key={u.service} className="border-t border-border">
                    <td>{u.service}</td>
                    <td className="text-right">{fmt(u.operations)}</td>
                    <td className="text-right">{fmt(u.credits)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="py-2 text-slate-text">
                    No credit usage yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm">
          Balances by pool:{' '}
          {report.balances.map((b) => `${b.pool} ${fmt(b.credits)}`).join(' · ') || 'none'}.
          Subscription collections:{' '}
          {report.subscriptions.map((s) => formatCreditMoney(s.gross, s.currency)).join(', ') ||
            'none'}
          .
        </p>
      </Card>

      <Card>
        <CardHeader title="Sale rate versions" />
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-text">
            <tr>
              <th>Currency</th>
              <th>1 credit</th>
              <th>Min / max</th>
              <th>Packages</th>
              <th>Custom</th>
              <th>Status</th>
              <th>Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="py-2">{r.currency}</td>
                <td>{formatCreditMoney(Math.round(r.per100Minor / 100), r.currency)}</td>
                <td>
                  {fmt(r.minCredits)} / {fmt(r.maxCredits)}
                </td>
                <td className="max-w-48">{r.packages.map(fmt).join(', ')}</td>
                <td>{r.allowCustom ? 'Yes' : 'No'}</td>
                <td>
                  <Badge
                    tone={
                      r.status === 'published'
                        ? 'success'
                        : r.status === 'draft'
                          ? 'info'
                          : 'neutral'
                    }
                  >
                    {r.status}
                  </Badge>
                  {r.publishedAt ? <p className="text-xs">{dfmt.format(r.publishedAt)}</p> : null}
                </td>
                <td className="max-w-64 text-xs">{r.note}</td>
                <td>
                  {r.status === 'draft' ? (
                    <PublishButton action={publishRateAction.bind(null, r.id)} />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3 className="mt-6 font-semibold">New draft rate</h3>
        <p className="text-xs text-slate-text">
          Every package keeps the same unit price (no volume discounts). Set a minimum that keeps
          card fees economical instead of changing the per-credit rate. Local prices for CAD, GBP
          and AUD need your approval: nothing is sold in those currencies until a rate is published.
        </p>
        <AdminForm action={createRateDraftAction} submit="Save draft" className="mt-3">
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              Currency
              <select name="currency" className="rounded border border-border px-2 py-1">
                {['USD', 'CAD', 'GBP', 'AUD'].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Price of 1 credit (major units, e.g. 1.00)
              <input
                name="perCredit"
                defaultValue="1.00"
                className="rounded border border-border px-2 py-1"
              />
            </label>
            <label className="flex flex-col gap-1">
              Packages (credits, comma separated)
              <input
                name="packages"
                defaultValue="100, 250, 500, 1000, 2500, 5000, 10000"
                className="rounded border border-border px-2 py-1"
              />
            </label>
            <label className="flex flex-col gap-1">
              Minimum purchase (credits)
              <input
                name="minCredits"
                defaultValue="100"
                className="rounded border border-border px-2 py-1"
              />
            </label>
            <label className="flex flex-col gap-1">
              Maximum purchase (credits)
              <input
                name="maxCredits"
                defaultValue="100000"
                className="rounded border border-border px-2 py-1"
              />
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="allowCustom" defaultChecked /> Allow custom quantities
            </label>
            <label className="flex flex-col gap-1 sm:col-span-3">
              Reason for the change
              <input name="note" required className="rounded border border-border px-2 py-1" />
            </label>
          </div>
        </AdminForm>
      </Card>

      <Card>
        <CardHeader title="Service costs, plan allowances and redemption order" />
        <AdminForm action={saveCreditSettingsAction} submit="Save settings">
          <p className="text-xs text-slate-text">
            The purchase rate and a service&apos;s credit cost are separate. Costs below are the
            staging baseline; a service charges credits only when it is marked approved and its own
            release switches charging on. Check processing, storage, OCR/AI and support costs first.
          </p>
          <table className="mt-3 text-left text-sm">
            <thead className="text-xs text-slate-text">
              <tr>
                <th>Service</th>
                <th>Credits</th>
                <th>Reference value</th>
                <th>Approved</th>
              </tr>
            </thead>
            <tbody>
              {settings.serviceCosts.map((c) => (
                <tr key={c.service} className="border-t border-border">
                  <td className="py-1.5 pr-3">{c.label}</td>
                  <td className="pr-3">
                    <input
                      name={`cost_${c.service}`}
                      defaultValue={c.credits}
                      aria-label={`${c.label} credits`}
                      className="w-20 rounded border border-border px-2 py-0.5"
                    />
                  </td>
                  <td className="pr-3">{formatCreditMoney(c.credits, 'USD')}</td>
                  <td>
                    <input
                      type="checkbox"
                      name={`approved_${c.service}`}
                      defaultChecked={c.status === 'approved'}
                      aria-label={`${c.label} approved`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="mt-4 font-semibold">Monthly Document Credits per plan</h3>
          <p className="text-xs text-slate-text">
            Empty means none. Model formula: monthly USD price × 100, rounded up (e.g. $9.99 →
            1,000). Existing subscribers receive a changed allowance from their next paid invoice.
          </p>
          <div className="mt-2 flex flex-wrap gap-3 text-sm">
            {PLAN_CODES.map((p) => (
              <label key={p} className="flex flex-col gap-1">
                {p}
                <input
                  name={`allow_${p}`}
                  defaultValue={settings.planAllowances[p] ?? ''}
                  className="w-28 rounded border border-border px-2 py-1"
                />
              </label>
            ))}
          </div>
          <label className="mt-4 flex flex-col gap-1 text-sm">
            Redemption order (first pool pays first)
            <input
              name="order"
              defaultValue={settings.redemptionOrder.join(', ')}
              className="max-w-md rounded border border-border px-2 py-1"
            />
          </label>
        </AdminForm>
      </Card>
    </div>
  );
}
