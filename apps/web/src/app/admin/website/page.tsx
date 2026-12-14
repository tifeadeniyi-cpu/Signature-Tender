import { Download, Eye, Globe2, MousePointerClick, ShoppingBag, Users } from 'lucide-react';
import {
  COMPARE_LABEL,
  DEVICE_LABEL,
  PAGE_LABEL,
  SOURCE_LABEL,
  clickLabel,
  countryLabel,
  getWebsiteAnalytics,
  pctChange,
  productFamily,
  resolvePeriod,
  type Period,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { Kpi } from '@/components/admin/kpi';
import { PeriodFilter } from '@/components/admin/period-filter';
import { PrintButton } from '@/components/admin/print-button';
import {
  ColumnChart,
  Donut,
  Funnel,
  Legend,
  Panel,
  ProgressBars,
  SERIES,
} from '@/components/admin/charts';
import { DataTable } from '@/components/admin/data-table';
import { Toggle, TrackedSince, bucketLabel, filterParams, fmtTime, nf } from '../sections';

export const metadata = { title: 'Website Analytics' };

type Search = {
  range?: string;
  compare?: string;
  from?: string;
  to?: string;
  bucket?: string;
  trend?: string;
};

function withBucket(p: Period, b: string | undefined): Period {
  if (b === 'week' || b === 'month') return { ...p, bucket: b };
  if (b === 'day' && p.to.getTime() - p.from.getTime() <= 92 * 86_400_000)
    return { ...p, bucket: 'day' };
  return p;
}

const DEVICE_COLORS: Record<string, string> = {
  desktop: SERIES.navy,
  mobile: SERIES.gold,
  tablet: SERIES.blue,
  unknown: SERIES.gray,
};
const FAMILY_COLORS: Record<string, string> = {
  'Pay per request': SERIES.navy,
  'Credit packs': SERIES.gold,
  'Monthly plans': SERIES.blue,
  'Signature Studio': SERIES.burgundy,
  'Developer API': SERIES.green,
  Other: SERIES.gray,
};

/**
 * Website Analytics: visits, page views, daily unique visitors, where visitors come from, and
 * what they click, with product clicks broken out. Counts only, collected without cookies or
 * device storage; see docs/legal/measurement-disclosure.md.
 */
export default async function WebsiteAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { user } = await requireAdmin('analytics.view', 'website_analytics');
  const p = withBucket(resolvePeriod(sp), sp.bucket);
  const w = await getWebsiteAnalytics(db(), { userId: user.id }, p);
  const cmp = p.compare === 'none' ? null : COMPARE_LABEL[p.compare];
  const filters = filterParams(p, sp);
  const params = new URLSearchParams(filters);
  if (sp.bucket) params.set('bucket', p.bucket);
  const labels = w.series.map((s) => bucketLabel(s.start, p.bucket));
  const trend = sp.trend === 'clicks' ? 'clicks' : 'traffic';
  const k = w.kpi;
  const viewsPerVisit = k.visits ? (k.views / k.visits).toFixed(1) : '—';
  const totalVisits = (rows: { visits: number }[]) => rows.reduce((s, r) => s + r.visits, 0);
  const sourceTotal = totalVisits(w.sources);
  const countryTotal = totalVisits(w.countries);
  const maxViews = Math.max(1, ...w.pages.map((r) => r.views));
  const families = Object.entries(
    w.products.reduce<Record<string, number>>((acc, r) => {
      const f = productFamily(r.target);
      acc[f] = (acc[f] ?? 0) + r.clicks;
      return acc;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);
  const exportQ = new URLSearchParams(filters);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl">Website Analytics</h1>
          <p className="mt-1 text-sm">
            Visits, page views, visitors and clicks on signaturetender.com, including which products
            people click on.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2 print:hidden">
          <PeriodFilter
            action="/admin/website"
            range={p.range}
            compare={p.compare}
            from={sp.from}
            to={sp.to}
            keep={{}}
          />
          <a
            href={`/admin/website/export?${exportQ}`}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-gold px-4 text-sm font-semibold text-heading hover:bg-soft-gold"
          >
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
          <PrintButton className="inline-flex h-10 items-center rounded-lg border border-border bg-white px-4 text-sm font-semibold text-heading hover:bg-cream">
            Print / PDF
          </PrintButton>
        </div>
      </div>

      <p className="-mt-3 text-xs text-slate-text">
        Live from the database at {fmtTime(w.generated_at)} UTC. Counted without cookies or device
        storage; browsers that ask not to be tracked (Global Privacy Control or Do Not Track) and
        known bots are left out, so these are lower bounds.
      </p>

      <section
        aria-label="Website numbers"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5"
      >
        <Kpi
          label="Visits"
          value={nf(k.visits)}
          icon={<Globe2 className="size-5" />}
          change={pctChange(k.visits, k.visits_cmp)}
          compareLabel={k.visits_cmp == null ? null : cmp}
          sub={`${viewsPerVisit} pages per visit`}
          info="Arrivals on the site from outside it (search, links, typed address). Moving between pages or reloading doesn't add a visit."
        />
        <Kpi
          label="Page Views"
          value={nf(k.views)}
          icon={<Eye className="size-5" />}
          change={pctChange(k.views, k.views_cmp)}
          compareLabel={k.views_cmp == null ? null : cmp}
          info="Every public page shown, including moves between pages and reloads."
        />
        <Kpi
          label="Unique Visitors (daily avg)"
          value={k.avg_daily_visitors == null ? '—' : nf(k.avg_daily_visitors)}
          icon={<Users className="size-5" />}
          change={pctChange(k.visitor_days, k.visitor_days_cmp)}
          compareLabel={k.visitor_days_cmp == null ? null : cmp}
          sub={`${nf(k.visitor_days)} visitor-days in the period`}
          info="Different visitors per day, averaged over days with data. Visitors are recognised only within one day (a salted hash that is deleted at the end of the day), so the same person on two days counts twice in visitor-days."
        />
        <Kpi
          label="Clicks"
          value={nf(k.clicks)}
          icon={<MousePointerClick className="size-5" />}
          change={pctChange(k.clicks, k.clicks_cmp)}
          compareLabel={k.clicks_cmp == null ? null : cmp}
          info="Clicks on links and named buttons on the public site, plus named product buttons on the signed-in Billing page."
        />
        <Kpi
          label="Product Clicks"
          value={nf(k.product_clicks)}
          icon={<ShoppingBag className="size-5" />}
          change={pctChange(k.product_clicks, k.product_clicks_cmp)}
          compareLabel={k.product_clicks_cmp == null ? null : cmp}
          info="Clicks on pay-per-request, credit packs, monthly plans, Signature Studio and its purchase button."
        />
      </section>

      <Panel
        title="Traffic Over Time"
        info="Visits, page views and unique visitors (summed per day) in each interval, or clicks."
        action={
          <div className="flex flex-wrap gap-2">
            <Toggle
              label="Measure"
              base="/admin/website"
              params={params}
              name="trend"
              value={trend}
              options={[
                ['traffic', 'Traffic'],
                ['clicks', 'Clicks'],
              ]}
            />
            <Toggle
              label="Interval"
              base="/admin/website"
              params={params}
              name="bucket"
              value={p.bucket}
              options={[
                ['day', 'Day'],
                ['week', 'Week'],
                ['month', 'Month'],
              ]}
            />
          </div>
        }
      >
        <TrackedSince since={w.since.views} what="Page views and visitors" />
        {trend === 'traffic' ? (
          <>
            <Legend
              items={[
                { label: 'Page views', color: SERIES.navy },
                { label: 'Visits', color: SERIES.gold },
                { label: 'Unique visitors', color: SERIES.blue },
              ]}
            />
            <ColumnChart
              caption="Page views, visits and unique visitors per interval"
              labels={labels}
              series={[
                { name: 'Page views', color: SERIES.navy, values: w.series.map((s) => s.views) },
                { name: 'Visits', color: SERIES.gold, values: w.series.map((s) => s.visits) },
                {
                  name: 'Unique visitors',
                  color: SERIES.blue,
                  values: w.series.map((s) => s.visitors),
                },
              ]}
            />
          </>
        ) : (
          <ColumnChart
            caption="Clicks per interval"
            labels={labels}
            series={[{ name: 'Clicks', color: SERIES.gold, values: w.series.map((s) => s.clicks) }]}
          />
        )}
      </Panel>

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel
          title="Top Pages"
          info="Page views per page group, and how many visits started there. Pages are grouped (for example every comparison page is one row); addresses with ids or tokens are never recorded."
        >
          <ProgressBars
            unit="count"
            rows={w.pages.map((r) => ({
              label: PAGE_LABEL[r.page] ?? r.page,
              value: r.views,
              max: maxViews,
              detail: `${nf(r.views)} page views, ${nf(r.entries)} visits started here`,
            }))}
          />
        </Panel>
        <Panel
          title="Product Clicks"
          info="Clicks on product cards and buy buttons, grouped by product. Pricing-page cards count as a click on that product."
        >
          <TrackedSince since={w.since.clicks} what="Clicks" />
          {families.length ? (
            <Donut
              caption="Product clicks by product"
              centerLabel={`${nf(k.product_clicks)} clicks`}
              segments={families.map(([label, value]) => ({
                label,
                value,
                color: FAMILY_COLORS[label] ?? SERIES.gray,
              }))}
            />
          ) : (
            <p className="rounded-lg bg-ivory px-3 py-8 text-center text-sm">
              No product clicks were recorded for the selected period.
            </p>
          )}
          {w.products.length ? (
            <DataTable
              caption="Product clicks"
              columns={[
                { key: 'product', label: 'Product' },
                { key: 'clicks', label: 'Clicks', numeric: true },
                ...(w.products.some((r) => r.clicks_cmp != null)
                  ? [{ key: 'cmp', label: cmp ?? 'Before', numeric: true }]
                  : []),
              ]}
              rows={w.products.map((r) => ({
                product: clickLabel(r.target),
                clicks: r.clicks,
                cmp: r.clicks_cmp,
              }))}
              pageSize={8}
            />
          ) : null}
        </Panel>
        <Panel
          title="Traffic Sources"
          info="Where visits came from, as a category only. The referring address and campaign values are never stored."
        >
          <TrackedSince since={w.since.visits} what="Visits" />
          <ProgressBars
            rows={w.sources.map((r) => ({
              label: SOURCE_LABEL[r.source] ?? r.source,
              value: sourceTotal ? (r.visits / sourceTotal) * 100 : 0,
              detail: `${nf(r.visits)} visits`,
            }))}
          />
        </Panel>
        <Panel
          title="Devices"
          info="Desktop, mobile or tablet, worked out from the browser when a visit starts. The browser details themselves are not stored."
        >
          <Donut
            caption="Visits by device"
            centerLabel={`${nf(totalVisits(w.devices))} visits`}
            segments={w.devices.map((r) => ({
              label: DEVICE_LABEL[r.device] ?? r.device,
              value: r.visits,
              color: DEVICE_COLORS[r.device] ?? SERIES.gray,
            }))}
          />
        </Panel>
        <Panel
          title="Countries"
          info="The country of each visit from the hosting provider's two-letter code. Countries with fewer than 5 visits in the period are merged into Other (small groups)."
        >
          <ProgressBars
            rows={w.countries.slice(0, 12).map((r) => ({
              label: countryLabel(r.country),
              value: countryTotal ? (r.visits / countryTotal) * 100 : 0,
              detail: `${nf(r.visits)} visits`,
            }))}
          />
        </Panel>
        <Panel
          title="Sign-up and Purchase Funnel"
          info="Visits, then pricing and create-account page views, then new accounts and workspaces making their first purchase, all since page views were first counted in this period. Steps are counted separately, not as one visitor's path."
        >
          {w.funnel.from ? (
            <p className="text-xs text-slate-text">
              From {fmtTime(w.funnel.from)} UTC to the end of the period.
            </p>
          ) : null}
          <Funnel
            caption="Website funnel"
            unit="(count)"
            steps={[
              { label: 'Visits', value: w.funnel.from ? w.funnel.visits : null },
              { label: 'Pricing page views', value: w.funnel.from ? w.funnel.pricing_views : null },
              {
                label: 'Create-account views',
                value: w.funnel.from ? w.funnel.signup_views : null,
              },
              { label: 'New accounts', value: w.funnel.from ? w.funnel.signups : null },
              { label: 'First purchases', value: w.funnel.from ? w.funnel.buyers : null },
            ]}
          />
        </Panel>
      </div>

      <Panel
        title="Clicks by Page"
        info="What was clicked on each page: named buttons by name, other links by the page they lead to. Top 50 in the period."
      >
        <DataTable
          caption="Clicks by page"
          searchable
          columns={[
            { key: 'page', label: 'Page' },
            { key: 'target', label: 'Clicked' },
            { key: 'clicks', label: 'Clicks', numeric: true },
          ]}
          rows={w.clicks.map((r) => ({
            page: PAGE_LABEL[r.page] ?? r.page,
            target: clickLabel(r.target),
            clicks: r.clicks,
          }))}
        />
      </Panel>
    </div>
  );
}
