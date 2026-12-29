-- Credit upsell at checkout: Founder Admin reporting. Read-only; adds one report function and no
-- tables. Everything is aggregate counts and money totals: no document titles, signer names,
-- emails or signature artwork, and no per-workspace rows.
--
-- Sources (all existing):
--   payments         kind 'request' / 'credits'; a request payment's option is read from its row
--                    (pack code as price_code = pack paid for the request; more than one credit
--                    on a single-request price = request plus extra credits).
--   audit_events     'billing.credit_upsell_shown' (the choice screen was shown for a request) and
--                    'billing.credit_upsell_selected' (codes and amounts of the pack chosen).
--   credit_ledger    redemptions (reserve minus restore).
CREATE OR REPLACE FUNCTION st_upsell_option(p_kind text, p_price_code text, p_credits int)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_kind <> 'request' OR p_price_code = 'self_sign' THEN NULL
    WHEN p_price_code IS NOT NULL AND p_price_code NOT LIKE 'single_request%'
         AND p_price_code NOT LIKE 'overage:%' THEN 'pack'
    WHEN p_credits > 1 THEN 'single_plus_pack'
    ELSE 'single'
  END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_admin_credit_upsell(
  p_from timestamptz, p_to timestamptz, p_cmp_from timestamptz, p_cmp_to timestamptz, p_bucket text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  paid_states text[] := ARRAY['paid', 'partially_refunded', 'refunded', 'disputed'];
  result jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'credit_upsell');
  WITH p AS (
    SELECT pay.*, st_upsell_option(pay.kind::text, pay.price_code, pay.credits) AS opt,
           pay.status::text = ANY(paid_states) AS is_paid
    FROM payments pay
    WHERE pay.created_at >= p_from AND pay.created_at < p_to
      AND pay.stripe_checkout_session_id IS NOT NULL
      AND pay.kind IN ('request', 'credits')
      AND coalesce(pay.price_code, '') <> 'self_sign'
  ),
  pick AS (
    -- The pack chosen with a "request + extra credits" payment, for revenue by package.
    SELECT p.id, p.currency, s.metadata ->> 'packCode' AS pack_code,
           (s.metadata ->> 'packAmountCents')::int AS pack_cents
    FROM p
    CROSS JOIN LATERAL (
      SELECT a.metadata FROM audit_events a
      WHERE a.action = 'billing.credit_upsell_selected' AND a.target_id = p.request_id::text
        AND a.occurred_at <= p.created_at + interval '5 minutes'
      ORDER BY a.occurred_at DESC LIMIT 1
    ) s
    WHERE p.opt = 'single_plus_pack' AND p.is_paid
  ),
  pkg AS (
    SELECT price_code AS code, currency, count(*) AS n,
           sum(amount_cents - amount_refunded_cents) AS cents
    FROM p WHERE is_paid AND (kind = 'credits' OR opt = 'pack')
    GROUP BY 1, 2
    UNION ALL
    SELECT pack_code, currency, count(*), sum(pack_cents) FROM pick GROUP BY 1, 2
  ),
  shown AS (
    SELECT count(DISTINCT target_id) AS n FROM audit_events
    WHERE action = 'billing.credit_upsell_shown' AND occurred_at >= p_from AND occurred_at < p_to
  ),
  redeemed AS (
    SELECT coalesce(-sum(delta) FILTER (WHERE entry_type = 'reserve'), 0)
         - coalesce(sum(delta) FILTER (WHERE entry_type = 'restore'), 0) AS n
    FROM credit_ledger WHERE created_at >= p_from AND created_at < p_to
  ),
  buyers AS (
    SELECT workspace_id FROM payments
    WHERE kind IN ('request', 'credits') AND status::text = ANY(paid_states)
      AND coalesce(price_code, '') <> 'self_sign' AND created_at < p_to
    GROUP BY workspace_id
    HAVING count(*) >= 2 AND max(created_at) >= p_from
  )
  SELECT jsonb_build_object(
    'impressions', (SELECT n FROM shown),
    'ppr_checkouts_started', (SELECT count(*) FROM p WHERE kind = 'request'),
    'ppr_checkouts_paid', (SELECT count(*) FROM p WHERE kind = 'request' AND is_paid),
    'selections', (SELECT coalesce(jsonb_object_agg(opt, n), '{}'::jsonb) FROM (
      SELECT opt, count(*) AS n FROM p WHERE kind = 'request' GROUP BY opt) x),
    'paid_by_option', (SELECT coalesce(jsonb_object_agg(opt, n), '{}'::jsonb) FROM (
      SELECT opt, count(*) AS n FROM p WHERE kind = 'request' AND is_paid GROUP BY opt) x),
    'additional_credit_purchases', (SELECT count(*) FROM p WHERE opt = 'single_plus_pack' AND is_paid),
    'package_request_purchases', (SELECT count(*) FROM p WHERE opt = 'pack' AND is_paid),
    'standalone_credit_purchases', (SELECT count(*) FROM p WHERE kind = 'credits' AND is_paid),
    'credit_checkouts_started', (SELECT count(*) FROM p WHERE kind = 'credits'),
    'aov', (SELECT coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'cents', cents, 'orders', n)), '[]'::jsonb)
      FROM (SELECT currency, round(avg(amount_cents))::int AS cents, count(*) AS n
            FROM p WHERE kind = 'request' AND is_paid GROUP BY currency) x),
    'revenue_by_package', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', code, 'currency', currency,
        'orders', n, 'cents', cents) ORDER BY cents DESC), '[]'::jsonb)
      FROM (SELECT code, currency, sum(n) AS n, sum(cents) AS cents FROM pkg GROUP BY 1, 2) x),
    'credits_redeemed', (SELECT n FROM redeemed),
    'repeat_buyers', (SELECT count(*) FROM buyers)
  ) INTO result;
  RETURN result;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_admin_credit_upsell(timestamptz, timestamptz, timestamptz, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_admin_credit_upsell(timestamptz, timestamptz, timestamptz, timestamptz, text) TO st_app;
