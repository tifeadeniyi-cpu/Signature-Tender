import { formatMoney, getCreditUpsellReport, resolvePeriod, type RequestOption } from '@st/core';
import { Card } from '@/components/ui/card';
import { PeriodFilter } from '@/components/admin/period-filter';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { nf, pct } from '../sections';

export const metadata = { title: 'Credits & Upsell' };
export const dynamic = 'force-dynamic';

const OPTION_LABEL: Record<RequestOption, string> = {
  single: 'Pay for this request only',
  pack: 'Buy a pack & use one now',
  single_plus_pack: 'Request + extra credits',
};
const PACK_LABEL = (code: string) =>
  /^bundle_(\d+)$/.test(code)
    ? `${code.slice(7)} credits`
    : code === 'single_request'
      ? '1 credit'
      : code;
const ratio = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);

/**
 * Founder Admin: credit purchases and the pay-per-request upsell. Aggregate counts and totals only,
 * from payments, the credit ledger and anonymous upsell events; no agreements, names or signatures.
 */
export default async function AdminCreditsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; compare?: string; from?: string; to?: string }>;
}) {
  const { user } = await requireAdmin('revenue.view', 'credit_upsell');
  const sp = await searchParams;
  const p = resolvePeriod(sp);
  const r = await getCreditUpsellReport(db(), { userId: user.id }, p);
  const upsellPaid = r.additional_credit_purchases + r.package_request_purchases;
  const kpis: [string, string, string][] = [
    [
      'Pay-per-request checkouts started',
      nf(r.ppr_checkouts_started),
      `${nf(r.ppr_checkouts_paid)} paid`,
    ],
    ['Upsell impressions', nf(r.impressions), 'Requests shown the credit choice'],
    [
      'Upsell acceptance',
      pct(ratio(upsellPaid, r.ppr_checkouts_paid)),
      `${nf(upsellPaid)} of ${nf(r.ppr_checkouts_paid)} paid requests included credits`,
    ],
    [
      'Checkout conversion',
      pct(ratio(r.ppr_checkouts_paid, r.ppr_checkouts_started)),
      'Paid of pay-per-request checkouts started',
    ],
    ['Additional credit purchases', nf(r.additional_credit_purchases), 'Request + extra credits'],
    [
      'Package-based request purchases',
      nf(r.package_request_purchases),
      'Pack paid for the request',
    ],
    [
      'Credit purchase conversion',
      pct(ratio(r.standalone_credit_purchases, r.credit_checkouts_started)),
      `${nf(r.standalone_credit_purchases)} Buy Credits purchases`,
    ],
    ['Credits redeemed', nf(r.credits_redeemed), 'Used on sent requests'],
    ['Repeat buyers', nf(r.repeat_buyers), 'Workspaces with 2+ paid purchases'],
  ];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl">Credits &amp; Upsell</h1>
          <p className="mt-1 text-sm">
            Credit purchases and the pay-per-request credit upsell. Aggregate counts only: no
            documents, signer names or signatures.
          </p>
        </div>
        <PeriodFilter
          action="/admin/credits"
          range={p.range}
          compare={p.compare}
          from={sp.from}
          to={sp.to}
          keep={{}}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {kpis.map(([label, value, sub]) => (
          <Card key={label} className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-text">{label}</p>
            <p className="mt-1 font-display text-3xl text-heading">{value}</p>
            <p className="mt-1 text-xs">{sub}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="font-display text-lg">Average order value</h2>
          <p className="text-xs">Paid pay-per-request checkouts, including any added credits.</p>
          <ul className="mt-3 flex flex-col gap-1 text-sm">
            {r.aov.length === 0 ? <li>No paid orders in this period.</li> : null}
            {r.aov.map((a) => (
              <li key={a.currency} className="flex justify-between">
                <span>
                  {a.currency.toUpperCase()} ({nf(a.orders)} orders)
                </span>
                <strong className="text-heading">{formatMoney(a.cents, a.currency)}</strong>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-display text-lg">Choices at checkout</h2>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-text">
                <th className="font-semibold">Option</th>
                <th className="pl-3 text-right font-semibold">Selected</th>
                <th className="pl-3 text-right font-semibold">Paid</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(OPTION_LABEL) as RequestOption[]).map((o) => (
                <tr key={o} className="border-t border-border">
                  <td className="py-1.5">{OPTION_LABEL[o]}</td>
                  <td className="text-right">{nf(r.selections[o] ?? 0)}</td>
                  <td className="text-right">{nf(r.paid_by_option[o] ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card className="p-5">
          <h2 className="font-display text-lg">Revenue by package</h2>
          <p className="text-xs">Net of refunds for pack purchases; added packs at their price.</p>
          <ul className="mt-3 flex flex-col gap-1 text-sm">
            {r.revenue_by_package.length === 0 ? <li>No pack revenue in this period.</li> : null}
            {r.revenue_by_package.map((x) => (
              <li key={`${x.code}-${x.currency}`} className="flex justify-between gap-3">
                <span>
                  {PACK_LABEL(x.code)} ({nf(x.orders)})
                </span>
                <strong className="text-heading">{formatMoney(x.cents, x.currency)}</strong>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
