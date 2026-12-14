-- Founder admin: Website Analytics. Page views, daily unique visitors, visits by country and
-- device, and clicks on named buttons and links. Like 0035, nothing here stores an IP address,
-- user agent, URL, referrer, cookie or device identifier. A unique visitor is counted with a hash
-- the server makes from the request, salted in the database with a random value that changes
-- every day; the salted hashes and salts are deleted once the day is over, so nobody can be
-- followed from one day to the next. The app role writes only through the functions below.
CREATE TABLE "site_pageviews_daily" (
	"day" date NOT NULL,
	"page" text NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "site_pageviews_daily_day_page_pk" PRIMARY KEY("day","page")
);
--> statement-breakpoint
CREATE TABLE "site_visitors_daily" (
	"day" date PRIMARY KEY NOT NULL,
	"visitors" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_visitor_seen" (
	"day" date NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "site_visitor_seen_day_hash_pk" PRIMARY KEY("day","hash")
);
--> statement-breakpoint
CREATE TABLE "site_visitor_salt" (
	"day" date PRIMARY KEY NOT NULL,
	"salt" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_visit_details_daily" (
	"day" date NOT NULL,
	"dim" text NOT NULL,
	"value" text NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "site_visit_details_daily_day_dim_value_pk" PRIMARY KEY("day","dim","value"),
	CONSTRAINT "site_visit_details_dim" CHECK ("site_visit_details_daily"."dim" IN ('country', 'device'))
);
--> statement-breakpoint
CREATE TABLE "site_clicks_daily" (
	"day" date NOT NULL,
	"page" text NOT NULL,
	"target" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "site_clicks_daily_day_page_target_pk" PRIMARY KEY("day","page","target")
);
--> statement-breakpoint
ALTER TABLE "site_pageviews_daily" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_pageviews_daily" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitors_daily" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitors_daily" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitor_seen" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitor_seen" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitor_salt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visitor_salt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visit_details_daily" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_visit_details_daily" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_clicks_daily" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_clicks_daily" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON "site_pageviews_daily", "site_visitors_daily", "site_visitor_seen", "site_visitor_salt",
  "site_visit_details_daily", "site_clicks_daily" FROM st_app;
--> statement-breakpoint

-- The page groups the site reports on (0035's list plus comparison and solution pages).
CREATE OR REPLACE FUNCTION st_track_page(p_page text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_page IN ('home', 'product', 'pricing', 'signature_studio', 'verify', 'legal',
    'sign_up', 'sign_in', 'compare', 'solutions') THEN p_page ELSE 'other' END
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION st_track_visit(p_page text, p_source text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO site_visits_daily (day, page, source, visits)
  VALUES ((now() AT TIME ZONE 'UTC')::date, st_track_page(p_page), st_track_source(p_source), 1)
  ON CONFLICT (day, page, source) DO UPDATE SET visits = site_visits_daily.visits + 1;
$$;
--> statement-breakpoint

-- A visit with its country (two-letter code) and device type.
CREATE OR REPLACE FUNCTION st_track_visit_detail(p_page text, p_source text, p_country text, p_device text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM st_track_visit(p_page, p_source);
  INSERT INTO site_visit_details_daily (day, dim, value, visits) VALUES
    (d, 'country', CASE WHEN p_country ~ '^[A-Z]{2}$' THEN p_country ELSE 'unknown' END, 1),
    (d, 'device', CASE WHEN p_device IN ('desktop', 'mobile', 'tablet') THEN p_device ELSE 'unknown' END, 1)
  ON CONFLICT (day, dim, value) DO UPDATE SET visits = site_visit_details_daily.visits + 1;
END $$;
--> statement-breakpoint

-- One page view, and the visitor counted once for the day.
CREATE OR REPLACE FUNCTION st_track_view(p_page text, p_key text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d date := (now() AT TIME ZONE 'UTC')::date;
  s text;
  n int;
BEGIN
  INSERT INTO site_pageviews_daily (day, page, views) VALUES (d, st_track_page(p_page), 1)
  ON CONFLICT (day, page) DO UPDATE SET views = site_pageviews_daily.views + 1;
  IF p_key IS NULL OR length(p_key) < 8 THEN RETURN; END IF;

  SELECT salt INTO s FROM site_visitor_salt WHERE day = d;
  IF s IS NULL THEN
    INSERT INTO site_visitor_salt (day, salt)
    VALUES (d, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'))
    ON CONFLICT (day) DO NOTHING;
    SELECT salt INTO s FROM site_visitor_salt WHERE day = d;
    -- A new day: yesterday's salt and hashes are no longer needed.
    DELETE FROM site_visitor_salt WHERE day < d;
    DELETE FROM site_visitor_seen WHERE day < d;
  END IF;

  INSERT INTO site_visitor_seen (day, hash)
  VALUES (d, encode(sha256(convert_to(s || ':' || left(p_key, 64), 'UTF8')), 'hex'))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    INSERT INTO site_visitors_daily (day, visitors) VALUES (d, 1)
    ON CONFLICT (day) DO UPDATE SET visitors = site_visitors_daily.visitors + 1;
  END IF;
END $$;
--> statement-breakpoint

-- One click: a page group and a short click code (checked against the allowed shapes).
CREATE OR REPLACE FUNCTION st_track_click(p_page text, p_target text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_target IS NULL OR p_target !~ '^((cta|nav|product):[a-z0-9_]{1,40}|link:[a-z_]{1,24}|outbound|email)$' THEN
    RETURN;
  END IF;
  INSERT INTO site_clicks_daily (day, page, target, clicks)
  VALUES ((now() AT TIME ZONE 'UTC')::date,
    CASE WHEN p_page IN ('app', 'app_billing') THEN p_page ELSE st_track_page(p_page) END, p_target, 1)
  ON CONFLICT (day, page, target) DO UPDATE SET clicks = site_clicks_daily.clicks + 1;
END $$;
--> statement-breakpoint

-- Staff report. Countries with fewer visits than st_admin_min_group() are merged into 'other'.
CREATE OR REPLACE FUNCTION st_admin_website_analytics(
  p_from timestamptz, p_to timestamptz, p_cmp_from timestamptz, p_cmp_to timestamptz, p_bucket text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  has_cmp boolean := p_cmp_from IS NOT NULL AND p_cmp_to IS NOT NULL;
  k int := st_admin_min_group();
  d_from date := (p_from AT TIME ZONE 'UTC')::date;
  d_to date := (p_to AT TIME ZONE 'UTC')::date;
  c_from date := (p_cmp_from AT TIME ZONE 'UTC')::date;
  c_to date := (p_cmp_to AT TIME ZONE 'UTC')::date;
  visits_since date := (SELECT min(day) FROM site_visits_daily);
  views_since date := (SELECT min(day) FROM site_pageviews_daily);
  clicks_since date := (SELECT min(day) FROM site_clicks_daily);
  -- Comparisons only where tracking already covered the whole earlier period.
  cmp_views boolean := has_cmp AND views_since IS NOT NULL AND views_since <= c_from;
  cmp_visits boolean := has_cmp AND visits_since IS NOT NULL AND visits_since <= c_from;
  cmp_clicks boolean := has_cmp AND clicks_since IS NOT NULL AND clicks_since <= c_from;
  f_from timestamptz := greatest(p_from, coalesce(views_since::timestamptz, p_to));
  f_day date := (f_from AT TIME ZONE 'UTC')::date;
  v_days int;
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('analytics.view', 'website_analytics');
  SELECT count(*) INTO v_days FROM site_visitors_daily WHERE day >= d_from AND day < d_to;

  SELECT jsonb_build_object(
    'since', jsonb_build_object('visits', visits_since, 'views', views_since, 'clicks', clicks_since),
    'kpi', jsonb_build_object(
      'visits', (SELECT coalesce(sum(visits), 0) FROM site_visits_daily WHERE day >= d_from AND day < d_to),
      'visits_cmp', CASE WHEN cmp_visits THEN
        (SELECT coalesce(sum(visits), 0) FROM site_visits_daily WHERE day >= c_from AND day < c_to) END,
      'views', (SELECT coalesce(sum(views), 0) FROM site_pageviews_daily WHERE day >= d_from AND day < d_to),
      'views_cmp', CASE WHEN cmp_views THEN
        (SELECT coalesce(sum(views), 0) FROM site_pageviews_daily WHERE day >= c_from AND day < c_to) END,
      'visitor_days', (SELECT coalesce(sum(visitors), 0) FROM site_visitors_daily WHERE day >= d_from AND day < d_to),
      'visitor_days_cmp', CASE WHEN cmp_views THEN
        (SELECT coalesce(sum(visitors), 0) FROM site_visitors_daily WHERE day >= c_from AND day < c_to) END,
      'avg_daily_visitors', CASE WHEN v_days > 0 THEN
        round((SELECT sum(visitors) FROM site_visitors_daily WHERE day >= d_from AND day < d_to)::numeric / v_days, 1) END,
      'clicks', (SELECT coalesce(sum(clicks), 0) FROM site_clicks_daily WHERE day >= d_from AND day < d_to),
      'clicks_cmp', CASE WHEN cmp_clicks THEN
        (SELECT coalesce(sum(clicks), 0) FROM site_clicks_daily WHERE day >= c_from AND day < c_to) END,
      'product_clicks', (SELECT coalesce(sum(clicks), 0) FROM site_clicks_daily
        WHERE day >= d_from AND day < d_to AND target LIKE 'product:%'),
      'product_clicks_cmp', CASE WHEN cmp_clicks THEN (SELECT coalesce(sum(clicks), 0) FROM site_clicks_daily
        WHERE day >= c_from AND day < c_to AND target LIKE 'product:%') END
    ),
    'series', (SELECT coalesce(jsonb_agg(jsonb_build_object('start', b.start,
        'visits', (SELECT coalesce(sum(v.visits), 0) FROM site_visits_daily v
          WHERE v.day >= (b.start AT TIME ZONE 'UTC')::date AND v.day < (b.stop AT TIME ZONE 'UTC')::date),
        'views', (SELECT coalesce(sum(v.views), 0) FROM site_pageviews_daily v
          WHERE v.day >= (b.start AT TIME ZONE 'UTC')::date AND v.day < (b.stop AT TIME ZONE 'UTC')::date),
        'visitors', (SELECT coalesce(sum(v.visitors), 0) FROM site_visitors_daily v
          WHERE v.day >= (b.start AT TIME ZONE 'UTC')::date AND v.day < (b.stop AT TIME ZONE 'UTC')::date),
        'clicks', (SELECT coalesce(sum(v.clicks), 0) FROM site_clicks_daily v
          WHERE v.day >= (b.start AT TIME ZONE 'UTC')::date AND v.day < (b.stop AT TIME ZONE 'UTC')::date))
      ORDER BY b.start), '[]') FROM st_admin_buckets(p_from, p_to, p_bucket) b),
    'pages', (SELECT coalesce(jsonb_agg(jsonb_build_object('page', page, 'views', views, 'entries', entries)
        ORDER BY views DESC, entries DESC), '[]')
      FROM (
        SELECT page, sum(views) AS views, sum(entries) AS entries FROM (
          SELECT page, views, 0 AS entries FROM site_pageviews_daily WHERE day >= d_from AND day < d_to
          UNION ALL
          SELECT page, 0, visits FROM site_visits_daily WHERE day >= d_from AND day < d_to
        ) u GROUP BY page
      ) g),
    'sources', (SELECT coalesce(jsonb_agg(jsonb_build_object('source', source, 'visits', n) ORDER BY n DESC), '[]')
      FROM (SELECT source, sum(visits) AS n FROM site_visits_daily WHERE day >= d_from AND day < d_to GROUP BY source) s),
    'countries', (SELECT coalesce(jsonb_agg(jsonb_build_object('country', country, 'visits', n)
        ORDER BY (country IN ('other', 'unknown')), n DESC), '[]')
      FROM (
        SELECT country, sum(n) AS n FROM (
          SELECT CASE WHEN value = 'unknown' OR sum(visits) >= k THEN value ELSE 'other' END AS country, sum(visits) AS n
          FROM site_visit_details_daily WHERE dim = 'country' AND day >= d_from AND day < d_to GROUP BY value
        ) c GROUP BY country
      ) g),
    'devices', (SELECT coalesce(jsonb_agg(jsonb_build_object('device', value, 'visits', n) ORDER BY n DESC), '[]')
      FROM (SELECT value, sum(visits) AS n FROM site_visit_details_daily
        WHERE dim = 'device' AND day >= d_from AND day < d_to GROUP BY value) d),
    'clicks', (SELECT coalesce(jsonb_agg(jsonb_build_object('page', page, 'target', target, 'clicks', n)
        ORDER BY n DESC, target), '[]')
      FROM (SELECT page, target, sum(clicks) AS n FROM site_clicks_daily
        WHERE day >= d_from AND day < d_to GROUP BY page, target ORDER BY n DESC LIMIT 50) c),
    'products', (SELECT coalesce(jsonb_agg(jsonb_build_object('target', target, 'clicks', n,
        'clicks_cmp', CASE WHEN cmp_clicks THEN (SELECT coalesce(sum(x.clicks), 0) FROM site_clicks_daily x
          WHERE x.target = c.target AND x.day >= c_from AND x.day < c_to) END) ORDER BY n DESC, target), '[]')
      FROM (SELECT target, sum(clicks) AS n FROM site_clicks_daily
        WHERE day >= d_from AND day < d_to AND target LIKE 'product:%' GROUP BY target) c),
    'funnel', jsonb_build_object(
      'from', CASE WHEN views_since IS NULL THEN NULL ELSE f_from END,
      'visits', (SELECT coalesce(sum(visits), 0) FROM site_visits_daily WHERE day >= f_day AND day < d_to),
      'pricing_views', (SELECT coalesce(sum(views), 0) FROM site_pageviews_daily
        WHERE page = 'pricing' AND day >= f_day AND day < d_to),
      'signup_views', (SELECT coalesce(sum(views), 0) FROM site_pageviews_daily
        WHERE page = 'sign_up' AND day >= f_day AND day < d_to),
      'signups', (SELECT count(*) FROM "user" WHERE created_at >= f_from AND created_at < p_to),
      -- Workspaces whose first paid purchase falls in the window (complimentary unlocks excluded).
      'buyers', (SELECT count(*) FROM (
        SELECT workspace_id, min(coalesce(paid_at, created_at)) AS first_paid FROM payments
        WHERE status = 'paid' AND amount_cents > 0 GROUP BY workspace_id
      ) f WHERE first_paid >= f_from AND first_paid < p_to)
    ),
    'generated_at', now()
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION st_track_page(text), st_track_visit_detail(text, text, text, text), st_track_view(text, text),
  st_track_click(text, text),
  st_admin_website_analytics(timestamptz, timestamptz, timestamptz, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_track_page(text), st_track_visit_detail(text, text, text, text), st_track_view(text, text),
  st_track_click(text, text),
  st_admin_website_analytics(timestamptz, timestamptz, timestamptz, timestamptz, text) TO st_app;
