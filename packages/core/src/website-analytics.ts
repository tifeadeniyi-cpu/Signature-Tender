import { sql } from 'drizzle-orm';
import type { Database, ActorContext } from '@st/db';
import { callAdminReport } from './admin-analytics';
import { isSitePage, PAGE_LABEL, SOURCE_LABEL, type TrafficSource } from './measurement';
import {
  clickLabel,
  countryCode,
  countryLabel,
  DEVICE_LABEL,
  isClickPage,
  isClickTarget,
  productFamily,
} from './website-tracking';
import type { Period } from './period';

export * from './website-tracking';

// ---- Recording (server side). Each call goes through a validating database function. ----

/** One visit that arrived from outside the site, with its country and device type. */
export async function recordVisitDetail(
  db: Database,
  v: { page: string; source: TrafficSource; country: string; device: string },
) {
  await db.execute(
    sql`select st_track_visit_detail(${isSitePage(v.page) ? v.page : 'other'}, ${v.source}, ${countryCode(v.country)}, ${v.device})`,
  );
}

/** One page view. `visitorKey` is an unsalted hash made by the server; the database salts it. */
export async function recordPageView(db: Database, page: string, visitorKey: string) {
  await db.execute(
    sql`select st_track_view(${isSitePage(page) ? page : 'other'}, ${visitorKey.slice(0, 64)})`,
  );
}

/** One click on a named button or a link. */
export async function recordClick(db: Database, page: string, target: string) {
  if (!isClickPage(page) || !isClickTarget(target)) return;
  await db.execute(sql`select st_track_click(${page}, ${target})`);
}

// ---- Report ----

type N = number;
export interface WebsiteAnalytics {
  since: { visits: string | null; views: string | null; clicks: string | null };
  kpi: {
    visits: N;
    visits_cmp: N | null;
    views: N;
    views_cmp: N | null;
    visitor_days: N;
    visitor_days_cmp: N | null;
    avg_daily_visitors: N | null;
    clicks: N;
    clicks_cmp: N | null;
    product_clicks: N;
    product_clicks_cmp: N | null;
  };
  series: { start: string; visits: N; views: N; visitors: N; clicks: N }[];
  pages: { page: string; views: N; entries: N }[];
  sources: { source: string; visits: N }[];
  countries: { country: string; visits: N }[];
  devices: { device: string; visits: N }[];
  clicks: { page: string; target: string; clicks: N }[];
  products: { target: string; clicks: N; clicks_cmp: N | null }[];
  funnel: {
    from: string | null;
    visits: N;
    pricing_views: N;
    signup_views: N;
    signups: N;
    buyers: N;
  };
  generated_at: string;
}

export const getWebsiteAnalytics = (db: Database, a: ActorContext, p: Period) =>
  callAdminReport<WebsiteAnalytics>(db, a, 'st_admin_website_analytics', p);

const s = (v: unknown) => (v == null ? '' : String(v));

/** The report as CSV rows. */
export function websiteCsv(w: WebsiteAnalytics): string[][] {
  const out: string[][] = [['Website Analytics'], ['Generated', w.generated_at]];
  out.push(
    ['Visits tracked since', s(w.since.visits)],
    ['Page views tracked since', s(w.since.views)],
    ['Clicks tracked since', s(w.since.clicks)],
    [],
    ['Visits', s(w.kpi.visits)],
    ['Page views', s(w.kpi.views)],
    ['Average daily unique visitors', s(w.kpi.avg_daily_visitors)],
    ['Clicks', s(w.kpi.clicks)],
    ['Product clicks', s(w.kpi.product_clicks)],
    [],
    ['Period start', 'Visits', 'Page views', 'Unique visitors', 'Clicks'],
    ...w.series.map((r) => [r.start, s(r.visits), s(r.views), s(r.visitors), s(r.clicks)]),
    [],
    ['Page', 'Page views', 'Visits starting here'],
    ...w.pages.map((r) => [PAGE_LABEL[r.page] ?? r.page, s(r.views), s(r.entries)]),
    [],
    ['Source', 'Visits'],
    ...w.sources.map((r) => [SOURCE_LABEL[r.source] ?? r.source, s(r.visits)]),
    [],
    ['Country', 'Visits'],
    ...w.countries.map((r) => [countryLabel(r.country), s(r.visits)]),
    [],
    ['Device', 'Visits'],
    ...w.devices.map((r) => [DEVICE_LABEL[r.device] ?? r.device, s(r.visits)]),
    [],
    ['Page', 'Clicked', 'Clicks'],
    ...w.clicks.map((r) => [PAGE_LABEL[r.page] ?? r.page, clickLabel(r.target), s(r.clicks)]),
    [],
    ['Product', 'Group', 'Clicks'],
    ...w.products.map((r) => [clickLabel(r.target), productFamily(r.target), s(r.clicks)]),
    [],
    ['Funnel from', s(w.funnel.from)],
    ['Visits', s(w.funnel.visits)],
    ['Pricing page views', s(w.funnel.pricing_views)],
    ['Create-account page views', s(w.funnel.signup_views)],
    ['New accounts', s(w.funnel.signups)],
    ['Workspaces with a first purchase', s(w.funnel.buyers)],
  );
  return out;
}
