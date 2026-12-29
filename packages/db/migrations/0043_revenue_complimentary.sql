-- Complimentary Studio unlocks (payment_provider 'complimentary', no money moved) are left out of
-- sales, orders, conversion and paying-customer counts.
CREATE OR REPLACE FUNCTION st_rev_sales()
RETURNS TABLE (
  id uuid, source text, category text, product text, workspace_id uuid, owner_user_id text,
  plan_code text, credits int, amount_cents int, refunded_cents int, currency text, status text,
  paid boolean, occurred_at timestamptz, created_at timestamptz, updated_at timestamptz,
  stripe_payment_intent_id text, stripe_invoice_id text, stripe_checkout_session_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, 'payment',
    CASE p.kind
      WHEN 'subscription' THEN 'subscriptions'
      WHEN 'credits' THEN CASE WHEN p.price_code LIKE 'api%' THEN 'api_usage' ELSE 'credit_packs' END
      ELSE CASE WHEN p.price_code LIKE 'api%' THEN 'api_usage' ELSE 'pay_per_document' END
    END,
    CASE p.kind
      WHEN 'subscription' THEN coalesce(sp.name, initcap(coalesce(p.plan_code, 'Plan'))) || ' subscription (monthly)'
      WHEN 'credits' THEN p.credits || ' credit pack'
      -- A send can be bought together with a credit pack in one checkout (credits > 1).
      ELSE CASE WHEN p.price_code = 'self_sign' THEN 'Sign it yourself'
                WHEN p.credits > 1 THEN 'Pay-per-document send with credit pack (' || p.credits || ' credits)'
                ELSE 'Pay-per-document send' END
    END,
    p.workspace_id, p.created_by, p.plan_code, p.credits, p.amount_cents, p.amount_refunded_cents,
    upper(p.currency), p.status::text,
    p.status IN ('paid', 'partially_refunded', 'refunded', 'disputed'),
    coalesce(p.paid_at, p.created_at), p.created_at, p.updated_at,
    p.stripe_payment_intent_id, p.stripe_invoice_id, p.stripe_checkout_session_id
  FROM payments p
  LEFT JOIN subscription_plans sp ON sp.code = p.plan_code
  UNION ALL
  SELECT s.id, 'studio', 'signature_studio', 'Signature Studio design', NULL, s.owner_user_id, NULL,
    0, s.amount_cents, s.amount_refunded_cents, upper(s.currency),
    CASE WHEN s.payment_status = 'paid' AND s.amount_refunded_cents > 0 THEN 'partially_refunded'
         ELSE s.payment_status::text END,
    s.payment_status IN ('paid', 'refunded', 'disputed', 'duplicate'),
    coalesce(s.purchased_at, s.created_at), s.created_at, s.updated_at,
    s.stripe_payment_intent_id, NULL, s.stripe_checkout_session_id
  FROM signature_purchases s
  -- Free (complimentary) unlocks move no money: not a sale, order or paying customer.
  WHERE s.payment_provider <> 'complimentary'
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_admin_revenue_analytics(
  p_from timestamptz, p_to timestamptz, p_cmp_from timestamptz, p_cmp_to timestamptz,
  p_bucket text, p_currency text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  has_cmp boolean := p_cmp_from IS NOT NULL AND p_cmp_to IS NOT NULL;
  cur text := upper(coalesce(nullif(p_currency, ''), 'USD'));
  b text := CASE WHEN p_bucket IN ('day', 'week', 'month') THEN p_bucket ELSE 'day' END;
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.aggregates', 'revenue_analytics');
  WITH
  s AS MATERIALIZED (
    SELECT x.*, coalesce(x.workspace_id::text, 'u:' || x.owner_user_id) AS acct,
      CASE WHEN x.source = 'studio' THEN 'individual'
           WHEN x.category = 'subscriptions' THEN 'subscriber'
           -- A backfilled 'started' row means the subscription existed before history was kept,
           -- so its true start is unknown; count the workspace as a subscriber throughout.
           WHEN EXISTS (SELECT 1 FROM subscription_history e WHERE e.workspace_id = x.workspace_id AND e.event = 'started'
                        AND (e.backfilled OR e.occurred_at <= x.occurred_at)) THEN 'subscriber'
           ELSE 'pay_as_you_go' END AS account_type
    FROM st_rev_sales() x),
  rr AS MATERIALIZED (SELECT r.*, s.category, s.account_type FROM st_rev_refunds() r JOIN s ON s.id = r.sale_id WHERE r.status = 'succeeded'),
  rd AS MATERIALIZED (SELECT d.*, s.category FROM st_rev_disputes() d JOIN s ON s.id = d.sale_id),
  win AS (SELECT 'cur' AS w, p_from AS f, p_to AS t UNION ALL SELECT 'cmp', p_cmp_from, p_cmp_to WHERE has_cmp),
  m AS (
    SELECT win.w,
      (SELECT coalesce(sum(amount_cents), 0) FROM s WHERE paid AND currency = cur AND occurred_at >= win.f AND occurred_at < win.t) AS gross,
      (SELECT coalesce(sum(amount_cents), 0) FROM rr WHERE currency = cur AND at >= win.f AND at < win.t) AS refunds,
      (SELECT coalesce(sum(amount_cents), 0) FROM rd WHERE outcome = 'lost' AND currency = cur AND closed_at >= win.f AND closed_at < win.t) AS chargebacks,
      (SELECT count(*) FROM s WHERE paid AND occurred_at >= win.f AND occurred_at < win.t) AS paid_count,
      (SELECT count(*) FROM s WHERE paid AND currency = cur AND occurred_at >= win.f AND occurred_at < win.t) AS paid_count_cur,
      (SELECT count(*) FROM s WHERE status = 'failed' AND created_at >= win.f AND created_at < win.t) AS failed,
      (SELECT count(DISTINCT acct) FROM s WHERE paid AND occurred_at >= win.f AND occurred_at < win.t) AS paying_accounts,
      (SELECT count(DISTINCT workspace_id) FROM s WHERE paid AND workspace_id IS NOT NULL AND occurred_at >= win.f AND occurred_at < win.t) AS paying_orgs,
      (SELECT coalesce(sum(amount_cents), 0) FROM s WHERE paid AND workspace_id IS NOT NULL AND currency = cur AND occurred_at >= win.f AND occurred_at < win.t) AS org_gross,
      (SELECT count(*) FROM (SELECT acct FROM s WHERE paid AND occurred_at >= win.f AND occurred_at < win.t GROUP BY acct HAVING count(*) >= 2) q) AS repeat_accounts,
      (SELECT coalesce(sum(c.fee_cents), 0) FROM payment_charges c WHERE c.status = 'succeeded' AND upper(coalesce(c.settlement_currency, c.currency)) = cur AND c.charged_at >= win.f AND c.charged_at < win.t) AS fees,
      (SELECT count(*) FROM payment_charges c WHERE c.status = 'succeeded' AND c.fee_cents IS NOT NULL AND c.charged_at >= win.f AND c.charged_at < win.t) AS fee_count,
      (SELECT count(*) FROM s WHERE paid AND category = 'credit_packs' AND occurred_at >= win.f AND occurred_at < win.t) AS pack_purchases,
      (SELECT count(DISTINCT acct) FROM s WHERE paid AND category = 'credit_packs' AND occurred_at >= win.f AND occurred_at < win.t) AS pack_buyers
    FROM win
  ),
  buckets AS (SELECT row_number() OVER (ORDER BY start) - 1 AS i, start, stop FROM st_admin_buckets(p_from, p_to, b)),
  series AS (
    SELECT bk.i, bk.start,
      (SELECT coalesce(sum(amount_cents), 0) FROM s WHERE paid AND currency = cur AND occurred_at >= bk.start AND occurred_at < bk.stop) AS gross,
      (SELECT coalesce(sum(amount_cents), 0) FROM s WHERE paid AND currency = cur AND category = 'subscriptions' AND occurred_at >= bk.start AND occurred_at < bk.stop) AS recurring,
      (SELECT coalesce(sum(amount_cents), 0) FROM rr WHERE currency = cur AND at >= bk.start AND at < bk.stop) AS refunds,
      (SELECT coalesce(sum(amount_cents), 0) FROM rd WHERE outcome = 'lost' AND currency = cur AND closed_at >= bk.start AND closed_at < bk.stop) AS chargebacks,
      (SELECT count(*) FROM rr WHERE at >= bk.start AND at < bk.stop) AS refund_count,
      (SELECT count(*) FROM rd WHERE opened_at >= bk.start AND opened_at < bk.stop) AS disputes_opened,
      (SELECT count(*) FROM s WHERE paid AND created_at >= bk.start AND created_at < bk.stop) AS ok,
      (SELECT count(*) FROM s WHERE status = 'failed' AND created_at >= bk.start AND created_at < bk.stop) AS failed
    FROM buckets bk
  ),
  types AS (
    SELECT t.account_type,
      coalesce((SELECT sum(amount_cents) FROM s WHERE paid AND currency = cur AND account_type = t.account_type AND occurred_at >= p_from AND occurred_at < p_to), 0) AS gross,
      coalesce((SELECT sum(amount_cents) FROM rr WHERE currency = cur AND account_type = t.account_type AND at >= p_from AND at < p_to), 0) AS refunds,
      (SELECT count(DISTINCT acct) FROM s WHERE paid AND account_type = t.account_type AND occurred_at >= p_from AND occurred_at < p_to) AS accounts
    FROM (VALUES ('subscriber'), ('pay_as_you_go'), ('individual')) t(account_type)
  ),
  act AS (SELECT ba.plan_code FROM billing_accounts ba WHERE ba.stripe_subscription_id IS NOT NULL AND ba.subscription_status IN ('active', 'past_due', 'trialing')),
  start_set AS (SELECT workspace_id FROM st_rev_active_subs_at(p_from)),
  end_set AS (SELECT workspace_id FROM st_rev_active_subs_at(p_to)),
  studio AS (SELECT owner_user_id, count(*) AS n FROM signature_purchases WHERE payment_status IN ('paid', 'refunded', 'disputed') AND payment_provider <> 'complimentary' GROUP BY 1)
  SELECT jsonb_build_object(
    'currency', cur,
    'm', (SELECT jsonb_object_agg(m.w, to_jsonb(m) - 'w') FROM m),
    'mrr', (SELECT coalesce(sum(sp.monthly_price_cents), 0) FROM act JOIN subscription_plans sp ON sp.code = act.plan_code AND upper(sp.currency) = cur),
    'subs_start', (SELECT count(*) FROM start_set),
    'subs_retained', (SELECT count(*) FROM start_set WHERE workspace_id IN (SELECT workspace_id FROM end_set)),
    'studio_buyers', (SELECT count(*) FROM studio),
    'studio_repeat_buyers', (SELECT count(*) FROM studio WHERE n >= 2),
    'series', coalesce((SELECT jsonb_agg(jsonb_build_object('start', start, 'gross', gross, 'recurring', recurring,
        'one_time', gross - recurring, 'refunds', refunds, 'chargebacks', chargebacks, 'net', gross - refunds - chargebacks,
        'refund_count', refund_count, 'disputes_opened', disputes_opened, 'ok', ok, 'failed', failed) ORDER BY i)
      FROM series), '[]'::jsonb),
    'services', (SELECT jsonb_agg(jsonb_build_object('category', c.category,
        'gross', coalesce((SELECT sum(amount_cents) FROM s WHERE paid AND currency = cur AND category = c.category AND occurred_at >= p_from AND occurred_at < p_to), 0),
        'net', coalesce((SELECT sum(amount_cents) FROM s WHERE paid AND currency = cur AND category = c.category AND occurred_at >= p_from AND occurred_at < p_to), 0)
             - coalesce((SELECT sum(amount_cents) FROM rr WHERE currency = cur AND category = c.category AND at >= p_from AND at < p_to), 0)
             - coalesce((SELECT sum(amount_cents) FROM rd WHERE outcome = 'lost' AND currency = cur AND category = c.category AND closed_at >= p_from AND closed_at < p_to), 0)))
      FROM (VALUES ('subscriptions'), ('pay_per_document'), ('credit_packs'), ('signature_studio'), ('api_usage'), ('add_ons')) c(category)),
    'plans', coalesce((SELECT jsonb_agg(jsonb_build_object('code', sp.code, 'name', sp.name,
        'subscribers', (SELECT count(*) FROM act WHERE act.plan_code = sp.code),
        'net', coalesce((SELECT sum(amount_cents) FROM s WHERE paid AND currency = cur AND category = 'subscriptions' AND plan_code = sp.code AND occurred_at >= p_from AND occurred_at < p_to), 0)
             - coalesce((SELECT sum(r.amount_cents) FROM rr r JOIN s x ON x.id = r.sale_id WHERE r.currency = cur AND x.plan_code = sp.code AND r.category = 'subscriptions' AND r.at >= p_from AND r.at < p_to), 0))
        ORDER BY sp.sort_order) FROM subscription_plans sp WHERE sp.code <> 'payg'), '[]'::jsonb),
    'account_types', (SELECT jsonb_agg(jsonb_build_object('type', account_type, 'gross', gross, 'net', gross - refunds, 'accounts', accounts)) FROM types)
  ) INTO out;
  RETURN out;
END $$;
