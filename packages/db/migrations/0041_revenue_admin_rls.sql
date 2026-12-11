-- Founder Admin, Transactions & Revenue: access rules, subscription history, and the reporting
-- functions. Staff never read these tables directly: every report is a permission-checked
-- SECURITY DEFINER function that returns amounts, counts and opaque references only. Document
-- titles, payment descriptions (which can quote a document title), card numbers, emails and
-- signature artwork are never returned.

-- ---------------------------------------------------------------------------------------------
-- Permissions. revenue.aggregates = totals and charts; revenue.view = transaction-level records;
-- revenue.manage = money actions (refunds, plan changes, credit adjustments; later migration).
CREATE OR REPLACE FUNCTION st_admin_role_permissions(p_role text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_role
    WHEN 'founder' THEN ARRAY['analytics.view','revenue.view','revenue.aggregates','revenue.manage',
      'audit.view','security.view','system.view','support.view','access.view','settings.manage',
      'operations.manage']
    WHEN 'finance' THEN ARRAY['analytics.view','revenue.view','revenue.aggregates','revenue.manage']
    WHEN 'support' THEN ARRAY['support.view']
    WHEN 'security' THEN ARRAY['analytics.view','audit.view','security.view','system.view','access.view']
    WHEN 'technical' THEN ARRAY['analytics.view','system.view','settings.manage','operations.manage']
    WHEN 'analyst' THEN ARRAY['analytics.view','revenue.aggregates']
    ELSE ARRAY[]::text[]
  END
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Table access: only the billing system (Stripe webhook, reconciliation) writes; nobody signed in
-- reads these rows directly. RLS is not forced, so the reporting functions (owned by the
-- migration role) can read them. Refunds, disputes and subscription events are never deleted.
GRANT SELECT, INSERT, UPDATE ON "payment_charges", "payment_refunds", "payment_disputes" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "subscription_history" TO st_app;
--> statement-breakpoint
ALTER TABLE "payment_charges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_charges_system ON "payment_charges" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "payment_refunds" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_refunds_system ON "payment_refunds" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "payment_disputes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_disputes_system ON "payment_disputes" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "subscription_history" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY subscription_history_system ON "subscription_history" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
-- The billing system (no signed-in user) records account-level billing events, such as a
-- dispute won, in the audit log.
CREATE POLICY audit_insert_billing_system ON "audit_events" FOR INSERT TO st_app
  WITH CHECK (workspace_id IS NULL AND actor_user_id IS NULL AND action LIKE 'billing.%' AND st_is_billing_system());
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
--> statement-breakpoint
CREATE TRIGGER subscription_history_no_change BEFORE UPDATE OR DELETE ON subscription_history
  FOR EACH ROW EXECUTE FUNCTION st_append_only();
--> statement-breakpoint
CREATE TRIGGER payment_refunds_no_delete BEFORE DELETE ON payment_refunds
  FOR EACH ROW EXECUTE FUNCTION st_append_only();
--> statement-breakpoint
CREATE TRIGGER payment_disputes_no_delete BEFORE DELETE ON payment_disputes
  FOR EACH ROW EXECUTE FUNCTION st_append_only();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Subscription history. Every change to a workspace's subscription fields is logged by this
-- trigger, whichever code path made it, so churn and plan changes can be measured over time.
CREATE OR REPLACE FUNCTION st_log_subscription_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  was_active boolean := TG_OP = 'UPDATE' AND OLD.stripe_subscription_id IS NOT NULL;
  is_active boolean := NEW.stripe_subscription_id IS NOT NULL;
  sub text := coalesce(NEW.stripe_subscription_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.stripe_subscription_id END);
BEGIN
  IF NOT was_active AND is_active THEN
    INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
      from_status, to_status, cancel_at_period_end, period_end)
    VALUES (NEW.workspace_id, sub, 'started', CASE WHEN TG_OP = 'UPDATE' THEN OLD.plan_code END,
      NEW.plan_code, CASE WHEN TG_OP = 'UPDATE' THEN OLD.subscription_status END,
      NEW.subscription_status, NEW.cancel_at_period_end, NEW.current_period_end);
  ELSIF was_active AND NOT is_active THEN
    INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
      from_status, to_status, cancel_at_period_end, period_end)
    VALUES (NEW.workspace_id, OLD.stripe_subscription_id, 'ended', OLD.plan_code, NEW.plan_code,
      OLD.subscription_status, NEW.subscription_status, false, OLD.current_period_end);
  ELSIF was_active AND is_active THEN
    IF NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN
      INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, OLD.stripe_subscription_id, 'ended', OLD.plan_code, OLD.plan_code,
        OLD.subscription_status, 'replaced', OLD.current_period_end),
             (NEW.workspace_id, NEW.stripe_subscription_id, 'started', OLD.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
      RETURN NEW;
    END IF;
    IF NEW.plan_code IS DISTINCT FROM OLD.plan_code THEN
      INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, sub, 'plan_changed', OLD.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
    END IF;
    IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status THEN
      INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, sub, 'status_changed', NEW.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
    END IF;
    IF NEW.cancel_at_period_end IS DISTINCT FROM OLD.cancel_at_period_end THEN
      INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, cancel_at_period_end, period_end)
      VALUES (NEW.workspace_id, sub, CASE WHEN NEW.cancel_at_period_end THEN 'cancel_scheduled' ELSE 'cancel_withdrawn' END,
        NEW.plan_code, NEW.plan_code, NEW.subscription_status, NEW.subscription_status,
        NEW.cancel_at_period_end, NEW.current_period_end);
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER billing_accounts_subscription_log AFTER INSERT OR UPDATE ON billing_accounts
  FOR EACH ROW EXECUTE FUNCTION st_log_subscription_change();
--> statement-breakpoint
-- Subscriptions that already exist get one "started" row, marked as backfilled, dated from the
-- start of their current period (the earliest date our records hold for them).
INSERT INTO subscription_history (workspace_id, stripe_subscription_id, event, to_plan, to_status,
  cancel_at_period_end, period_end, backfilled, occurred_at)
SELECT workspace_id, stripe_subscription_id, 'started', plan_code, subscription_status,
  cancel_at_period_end, current_period_end, true,
  coalesce(least(current_period_start, created_at), created_at)
FROM billing_accounts WHERE stripe_subscription_id IS NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Opaque references. A transaction reference is the first 12 hex digits of the record id; an
-- account reference is a hash, so staff can match records without seeing names or emails.
CREATE OR REPLACE FUNCTION st_rev_txn_ref(p_id uuid) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT 'TRX-' || upper(left(replace(p_id::text, '-', ''), 12)) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_rev_org_ref(p_id uuid) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN p_id IS NULL THEN NULL ELSE 'ORG-' || upper(left(md5(p_id::text), 8)) END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_rev_user_ref(p_id text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN p_id IS NULL THEN NULL ELSE 'USR-' || upper(left(md5(p_id), 8)) END $$;
--> statement-breakpoint

-- Every customer payment attempt in one shape: workspace payments (credit packs, pay-per-send,
-- subscription invoices) and Signature Studio purchases (owned by a user). The category is the
-- product the money paid for, so a credit bought and later spent is one sale, never two.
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

-- Refunds with the date the money went back. Stripe-confirmed refund rows where we have them;
-- for older refunds (before refund rows existed) the refunded total on the purchase, dated by
-- the purchase's last update.
CREATE OR REPLACE FUNCTION st_rev_refunds()
RETURNS TABLE (sale_id uuid, amount_cents int, currency text, at timestamptz, status text,
  refund_id uuid, recorded boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(r.payment_id, r.studio_purchase_id), r.amount_cents, upper(r.currency),
    coalesce(r.processed_at, r.requested_at), r.status, r.id, true
  FROM payment_refunds r
  UNION ALL
  SELECT s.id, s.refunded_cents, s.currency,
    CASE WHEN s.source = 'studio' THEN coalesce((SELECT refunded_at FROM signature_purchases WHERE id = s.id), s.updated_at) ELSE s.updated_at END,
    'succeeded', NULL, false
  FROM st_rev_sales() s
  WHERE s.refunded_cents > 0
    AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.payment_id = s.id OR r.studio_purchase_id = s.id)
$$;
--> statement-breakpoint

-- Disputes. Recorded dispute rows where we have them; a purchase marked disputed without one
-- (from before dispute rows existed) counts as an open dispute.
CREATE OR REPLACE FUNCTION st_rev_disputes()
RETURNS TABLE (sale_id uuid, dispute_id text, amount_cents int, currency text, status text,
  opened_at timestamptz, closed_at timestamptz, outcome text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(d.payment_id, d.studio_purchase_id), d.id, d.amount_cents, upper(d.currency), d.status,
    d.opened_at, d.closed_at,
    CASE WHEN d.status = 'lost' THEN 'lost' WHEN d.status IN ('won', 'warning_closed', 'prevented') THEN 'won' ELSE 'open' END
  FROM payment_disputes d
  UNION ALL
  SELECT s.id, NULL, s.amount_cents - s.refunded_cents, s.currency, 'needs_response', s.updated_at, NULL, 'open'
  FROM st_rev_sales() s
  WHERE s.status = 'disputed'
    AND NOT EXISTS (SELECT 1 FROM payment_disputes d WHERE d.payment_id = s.id OR d.studio_purchase_id = s.id)
$$;
--> statement-breakpoint

-- Subscriptions active at a moment, from the subscription history.
CREATE OR REPLACE FUNCTION st_rev_active_subs_at(p_at timestamptz)
RETURNS TABLE (workspace_id uuid, plan_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.workspace_id, e.to_plan FROM (
    SELECT DISTINCT ON (workspace_id) workspace_id, to_plan, to_status, event
    FROM subscription_history WHERE occurred_at < p_at
    ORDER BY workspace_id, occurred_at DESC, event = 'started'
  ) e
  WHERE e.event <> 'ended' AND e.to_status IN ('active', 'past_due', 'trialing')
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Overview tab. Amounts in minor units of p_currency; counts include every currency.
CREATE OR REPLACE FUNCTION st_admin_revenue_overview(
  p_from timestamptz, p_to timestamptz, p_cmp_from timestamptz, p_cmp_to timestamptz,
  p_bucket text, p_currency text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  has_cmp boolean := p_cmp_from IS NOT NULL AND p_cmp_to IS NOT NULL;
  can_detail boolean;
  cur text := upper(coalesce(nullif(p_currency, ''), 'USD'));
  b text := CASE WHEN p_bucket IN ('day', 'week', 'month') THEN p_bucket ELSE 'day' END;
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.aggregates', 'revenue_overview');
  can_detail := st_admin_has('revenue.view');
  WITH
  _rs AS MATERIALIZED (SELECT * FROM st_rev_sales()),
  _rr AS MATERIALIZED (SELECT * FROM st_rev_refunds() WHERE status = 'succeeded'),
  _rd AS MATERIALIZED (SELECT * FROM st_rev_disputes()),
  win AS (
    SELECT 'cur' AS w, p_from AS f, p_to AS t
    UNION ALL SELECT 'cmp', p_cmp_from, p_cmp_to WHERE has_cmp
  ),
  k AS (
    SELECT win.w,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rs WHERE paid AND currency = cur AND occurred_at >= win.f AND occurred_at < win.t) AS gross,
      (SELECT count(*) FROM _rs WHERE paid AND occurred_at >= win.f AND occurred_at < win.t) AS txn,
      (SELECT count(*) FROM _rs WHERE status = 'failed' AND created_at >= win.f AND created_at < win.t) AS failed,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rr WHERE currency = cur AND at >= win.f AND at < win.t) AS refunds,
      (SELECT count(*) FROM _rr WHERE at >= win.f AND at < win.t) AS refund_count,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rd WHERE outcome = 'lost' AND currency = cur AND closed_at >= win.f AND closed_at < win.t) AS chargebacks,
      (SELECT count(*) FROM _rd WHERE outcome = 'lost' AND closed_at >= win.f AND closed_at < win.t) AS chargeback_count,
      (SELECT count(*) FROM _rd WHERE opened_at >= win.f AND opened_at < win.t) AS disputes_opened,
      (SELECT count(*) FROM _rs WHERE paid AND category = 'signature_studio' AND occurred_at >= win.f AND occurred_at < win.t) AS studio_count,
      (SELECT count(*) FROM _rs WHERE paid AND category = 'credit_packs' AND occurred_at >= win.f AND occurred_at < win.t) AS pack_count,
      (SELECT coalesce(sum(delta), 0) FROM credit_ledger WHERE entry_type = 'purchase' AND created_at >= win.f AND created_at < win.t) AS credits_sold,
      (SELECT count(*) FROM subscription_history WHERE event = 'started' AND NOT backfilled AND occurred_at >= win.f AND occurred_at < win.t) AS subs_started,
      (SELECT count(*) FROM subscription_history WHERE event = 'ended' AND occurred_at >= win.f AND occurred_at < win.t) AS subs_ended
    FROM win
  ),
  buckets AS (
    SELECT row_number() OVER (ORDER BY start) - 1 AS i, start, stop FROM st_admin_buckets(p_from, p_to, b)
  ),
  cmp_buckets AS (
    SELECT row_number() OVER (ORDER BY start) - 1 AS i, start, stop
    FROM st_admin_buckets(p_cmp_from, p_cmp_to, b) WHERE has_cmp
  ),
  series AS (
    SELECT bk.i, bk.start,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rs WHERE paid AND currency = cur AND occurred_at >= bk.start AND occurred_at < bk.stop) AS gross,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rr WHERE currency = cur AND at >= bk.start AND at < bk.stop) AS refunds,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rd WHERE outcome = 'lost' AND currency = cur AND closed_at >= bk.start AND closed_at < bk.stop) AS chargebacks,
      (SELECT count(*) FROM _rs WHERE paid AND occurred_at >= bk.start AND occurred_at < bk.stop) AS txn,
      (SELECT count(*) FROM _rr WHERE at >= bk.start AND at < bk.stop) AS refunded_txn,
      (SELECT count(*) FROM _rs WHERE status = 'failed' AND created_at >= bk.start AND created_at < bk.stop) AS failed_txn
    FROM buckets bk
  ),
  cmp_series AS (
    SELECT bk.i,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rs WHERE paid AND currency = cur AND occurred_at >= bk.start AND occurred_at < bk.stop) AS gross,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rr WHERE currency = cur AND at >= bk.start AND at < bk.stop) AS refunds,
      (SELECT coalesce(sum(amount_cents), 0) FROM _rd WHERE outcome = 'lost' AND currency = cur AND closed_at >= bk.start AND closed_at < bk.stop) AS chargebacks,
      (SELECT count(*) FROM _rs WHERE paid AND occurred_at >= bk.start AND occurred_at < bk.stop) AS txn
    FROM cmp_buckets bk
  ),
  svc AS (
    SELECT c.category,
      coalesce((SELECT sum(amount_cents) FROM _rs WHERE paid AND currency = cur AND category = c.category AND occurred_at >= p_from AND occurred_at < p_to), 0) AS gross,
      coalesce((SELECT sum(r.amount_cents) FROM _rr r JOIN _rs s ON s.id = r.sale_id WHERE r.currency = cur AND s.category = c.category AND r.at >= p_from AND r.at < p_to), 0) AS refunds,
      coalesce((SELECT sum(d.amount_cents) FROM _rd d JOIN _rs s ON s.id = d.sale_id WHERE d.outcome = 'lost' AND d.currency = cur AND s.category = c.category AND d.closed_at >= p_from AND d.closed_at < p_to), 0) AS chargebacks,
      (SELECT count(*) FROM _rs WHERE paid AND category = c.category AND occurred_at >= p_from AND occurred_at < p_to) AS count
    FROM (VALUES ('subscriptions'), ('pay_per_document'), ('credit_packs'), ('signature_studio'), ('api_usage'), ('add_ons')) c(category)
  ),
  active AS (
    SELECT ba.workspace_id, ba.plan_code FROM billing_accounts ba
    WHERE ba.stripe_subscription_id IS NOT NULL AND ba.subscription_status IN ('active', 'past_due', 'trialing')
  ),
  plan_rows AS (
    SELECT sp.code, sp.name, sp.sort_order, sp.monthly_price_cents, upper(sp.currency) AS currency,
      (SELECT count(*) FROM active a WHERE a.plan_code = sp.code) AS subscribers,
      coalesce((SELECT sum(s.amount_cents) FROM _rs s WHERE s.paid AND s.category = 'subscriptions' AND s.plan_code = sp.code AND s.currency = cur AND s.occurred_at >= p_from AND s.occurred_at < p_to), 0) AS gross,
      coalesce((SELECT sum(r.amount_cents) FROM _rr r JOIN _rs s ON s.id = r.sale_id WHERE s.category = 'subscriptions' AND s.plan_code = sp.code AND r.currency = cur AND r.at >= p_from AND r.at < p_to), 0) AS refunds
    FROM subscription_plans sp
    WHERE sp.code <> 'payg'
  ),
  ledger_cur AS (
    SELECT entry_type::text AS t, sum(delta) AS n FROM credit_ledger
    WHERE created_at >= p_from AND created_at < p_to GROUP BY 1
  ),
  balances AS (
    SELECT bucket::text AS bucket, coalesce(sum(delta), 0) AS n FROM credit_ledger GROUP BY 1
  )
  SELECT jsonb_build_object(
    'currency', cur,
    'currencies', coalesce((SELECT jsonb_agg(DISTINCT currency) FROM _rs WHERE paid), '[]'::jsonb),
    'kpi', (SELECT jsonb_object_agg(k.w, to_jsonb(k) - 'w') FROM k),
    'active_subs', (SELECT count(*) FROM active),
    'active_subs_start', (SELECT count(*) FROM st_rev_active_subs_at(p_from)),
    'active_subs_cmp_start', CASE WHEN has_cmp THEN (SELECT count(*) FROM st_rev_active_subs_at(p_cmp_from)) END,
    'open_disputes', jsonb_build_object(
      'count', (SELECT count(*) FROM _rd WHERE outcome = 'open'),
      'amount', (SELECT coalesce(sum(amount_cents), 0) FROM _rd WHERE outcome = 'open' AND currency = cur)),
    'series', coalesce((SELECT jsonb_agg(jsonb_build_object('start', s.start, 'gross', s.gross,
        'refunds', s.refunds, 'chargebacks', s.chargebacks, 'net', s.gross - s.refunds - s.chargebacks,
        'txn', s.txn, 'refunded_txn', s.refunded_txn, 'failed_txn', s.failed_txn,
        'cmp_net', c.gross - c.refunds - c.chargebacks, 'cmp_gross', c.gross, 'cmp_txn', c.txn) ORDER BY s.i)
      FROM series s LEFT JOIN cmp_series c ON c.i = s.i), '[]'::jsonb),
    'services', (SELECT jsonb_agg(jsonb_build_object('category', category, 'gross', gross,
        'refunds', refunds, 'chargebacks', chargebacks, 'net', gross - refunds - chargebacks, 'count', count))
      FROM svc),
    'plans', coalesce((SELECT jsonb_agg(jsonb_build_object('code', code, 'name', name,
        'subscribers', subscribers, 'gross', gross, 'refunds', refunds, 'net', gross - refunds,
        'monthly_price_cents', monthly_price_cents, 'currency', currency) ORDER BY sort_order)
      FROM plan_rows), '[]'::jsonb),
    'credits', jsonb_build_object(
      'purchased', coalesce((SELECT n FROM ledger_cur WHERE t = 'purchase'), 0),
      'allowance', coalesce((SELECT n FROM ledger_cur WHERE t = 'subscription_allowance'), 0),
      'promotional', coalesce((SELECT n FROM ledger_cur WHERE t = 'promotional'), 0),
      'referral', coalesce((SELECT sum(n) FROM ledger_cur WHERE t IN ('referral_welcome', 'referral_reward')), 0),
      'admin_granted', coalesce((SELECT sum(delta) FROM credit_ledger WHERE entry_type IN ('admin_adjustment', 'referral_adjustment') AND delta > 0 AND created_at >= p_from AND created_at < p_to), 0),
      'admin_deducted', coalesce((SELECT -sum(delta) FROM credit_ledger WHERE entry_type IN ('admin_adjustment', 'referral_adjustment') AND delta < 0 AND created_at >= p_from AND created_at < p_to), 0),
      'redeemed', coalesce((SELECT -sum(n) FROM ledger_cur WHERE t IN ('reserve', 'restore')), 0),
      'expired', coalesce((SELECT -n FROM ledger_cur WHERE t = 'expire'), 0),
      'reversed', coalesce((SELECT -sum(n) FROM ledger_cur WHERE t IN ('reversal', 'referral_reversal')), 0),
      'outstanding', coalesce((SELECT jsonb_object_agg(bucket, n) FROM balances), '{}'::jsonb)),
    'fees', jsonb_build_object(
      'fees', (SELECT coalesce(sum(fee_cents), 0) FROM payment_charges WHERE status = 'succeeded' AND upper(coalesce(settlement_currency, currency)) = cur AND charged_at >= p_from AND charged_at < p_to),
      'charges_with_fee', (SELECT count(*) FROM payment_charges WHERE status = 'succeeded' AND fee_cents IS NOT NULL AND charged_at >= p_from AND charged_at < p_to)),
    'recent', CASE WHEN can_detail THEN coalesce((SELECT jsonb_agg(x ORDER BY x->>'at' DESC) FROM (
        SELECT jsonb_build_object('id', s.id, 'ref', st_rev_txn_ref(s.id), 'at', s.occurred_at,
          'account', coalesce(st_rev_org_ref(s.workspace_id), st_rev_user_ref(s.owner_user_id)),
          'product', s.product, 'category', s.category, 'amount', s.amount_cents,
          'refunded', s.refunded_cents, 'currency', s.currency, 'status', s.status, 'provider', 'Stripe') AS x
        FROM _rs s WHERE s.status NOT IN ('pending', 'expired') AND s.occurred_at < p_to
        ORDER BY s.occurred_at DESC LIMIT 8) q), '[]'::jsonb) END,
    'freshness', jsonb_build_object(
      'generated_at', now(),
      'last_stripe_event', (SELECT max(received_at) FROM stripe_events),
      'unprocessed_events', (SELECT count(*) FROM stripe_events WHERE processed_at IS NULL AND received_at < now() - interval '15 minutes'))
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION st_rev_sales(), st_rev_refunds(), st_rev_disputes(),
  st_rev_active_subs_at(timestamptz), st_log_subscription_change() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_admin_revenue_overview(timestamptz, timestamptz, timestamptz, timestamptz, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_admin_revenue_overview(timestamptz, timestamptz, timestamptz, timestamptz, text, text) TO st_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Search helper: does a search term match this record's references? Terms may be a transaction
-- reference (TRX-…), an account reference (ORG-… / USR-…), or a Stripe id (pi_, ch_, in_, cs_).
CREATE OR REPLACE FUNCTION st_rev_matches(p_q text, p_id uuid, p_ws uuid, p_user text,
  p_pi text, p_invoice text, p_session text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN coalesce(p_q, '') = '' THEN true
    WHEN upper(p_q) LIKE 'TRX-%' THEN replace(p_id::text, '-', '') LIKE lower(substr(p_q, 5)) || '%'
    WHEN upper(p_q) LIKE 'ORG-%' THEN p_ws IS NOT NULL AND md5(p_ws::text) LIKE lower(substr(p_q, 5)) || '%'
    WHEN upper(p_q) LIKE 'USR-%' THEN p_user IS NOT NULL AND md5(p_user) LIKE lower(substr(p_q, 5)) || '%'
    ELSE p_q IN (coalesce(p_pi, ''), coalesce(p_invoice, ''), coalesce(p_session, ''))
      OR replace(p_id::text, '-', '') LIKE lower(replace(p_q, '-', '')) || '%'
  END
$$;
--> statement-breakpoint

-- Transactions tab: KPIs for the period and one page of transactions, newest first (or by amount).
CREATE OR REPLACE FUNCTION st_admin_revenue_transactions(
  p_from timestamptz, p_to timestamptz, p_q text, p_status text, p_category text, p_currency text,
  p_method text, p_min int, p_max int, p_sort text, p_limit int, p_offset int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_transactions');
  WITH
  s AS MATERIALIZED (SELECT * FROM st_rev_sales() WHERE status NOT IN ('expired')),
  ch AS (
    SELECT coalesce(payment_id, studio_purchase_id) AS sale_id, sum(fee_cents) AS fees,
      bool_or(fee_cents IS NOT NULL) AS has_fee,
      (array_agg(card_brand ORDER BY charged_at DESC))[1] AS brand,
      (array_agg(payment_method_type ORDER BY charged_at DESC))[1] AS method
    FROM payment_charges WHERE status = 'succeeded' GROUP BY 1
  ),
  rf AS (SELECT sale_id, sum(amount_cents) AS refunds FROM st_rev_refunds() WHERE status = 'succeeded' GROUP BY 1),
  period AS (
    SELECT s.*, ch.fees, ch.has_fee, ch.brand, ch.method, coalesce(rf.refunds, 0) AS refunds
    FROM s LEFT JOIN ch ON ch.sale_id = s.id LEFT JOIN rf ON rf.sale_id = s.id
    WHERE s.occurred_at >= p_from AND s.occurred_at < p_to
  ),
  f AS (
    SELECT * FROM period
    WHERE st_rev_matches(p_q, id, workspace_id, owner_user_id, stripe_payment_intent_id, stripe_invoice_id, stripe_checkout_session_id)
      AND (coalesce(p_status, '') = '' OR status = p_status
           OR (p_status = 'pending' AND status = 'processing')
           OR (p_status = 'refunded' AND status IN ('refunded', 'partially_refunded', 'duplicate')))
      AND (coalesce(p_category, '') = '' OR category = p_category)
      AND (coalesce(p_currency, '') = '' OR currency = upper(p_currency))
      AND (coalesce(p_method, '') = '' OR coalesce(method, 'unknown') = p_method)
      AND (p_min IS NULL OR amount_cents >= p_min)
      AND (p_max IS NULL OR amount_cents <= p_max)
  )
  SELECT jsonb_build_object(
    'kpi', jsonb_build_object(
      'total', (SELECT count(*) FROM period),
      'successful', (SELECT count(*) FROM period WHERE status = 'paid'),
      'paid_any', (SELECT count(*) FROM period WHERE paid),
      'failed', (SELECT count(*) FROM period WHERE status = 'failed'),
      'pending', (SELECT count(*) FROM period WHERE status IN ('pending', 'processing')),
      'refunded', (SELECT count(*) FROM period WHERE status IN ('refunded', 'partially_refunded', 'duplicate')),
      'disputed', (SELECT count(*) FROM period WHERE status = 'disputed')),
    'total', (SELECT count(*) FROM f),
    'currencies', coalesce((SELECT jsonb_agg(DISTINCT currency) FROM period), '[]'::jsonb),
    'methods', coalesce((SELECT jsonb_agg(DISTINCT coalesce(method, 'unknown')) FROM period), '[]'::jsonb),
    'rows', coalesce((SELECT jsonb_agg(r) FROM (
      SELECT jsonb_build_object('id', f.id, 'ref', st_rev_txn_ref(f.id), 'at', f.occurred_at,
        'account', st_rev_user_ref(f.owner_user_id), 'org', st_rev_org_ref(f.workspace_id),
        'product', f.product, 'category', f.category, 'gross', f.amount_cents,
        'fees', f.fees, 'refunds', f.refunds,
        'net', CASE WHEN f.paid THEN f.amount_cents - f.refunds - coalesce(f.fees, 0) ELSE 0 END,
        'fee_known', coalesce(f.has_fee, false), 'currency', f.currency, 'status', f.status,
        'provider', 'Stripe', 'method', coalesce(f.brand, f.method)) AS r
      FROM f
      ORDER BY CASE WHEN p_sort = 'amount_desc' THEN -f.amount_cents WHEN p_sort = 'amount_asc' THEN f.amount_cents END NULLS LAST,
        CASE WHEN p_sort = 'oldest' THEN f.occurred_at END ASC NULLS LAST,
        f.occurred_at DESC
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)
    ) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- One transaction, for the details drawer. Operational references only: no document title,
-- recipients or files, no payment description, and the card as brand and last four only.
CREATE OR REPLACE FUNCTION st_admin_revenue_transaction(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s record;
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_transaction');
  SELECT * INTO s FROM st_rev_sales() x WHERE x.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.transaction_viewed', 'transaction', st_rev_txn_ref(p_id), '{}'::jsonb);
  SELECT jsonb_build_object(
    'id', s.id, 'ref', st_rev_txn_ref(s.id), 'source', s.source,
    'type', CASE s.source WHEN 'studio' THEN 'One-time purchase'
      ELSE CASE s.category WHEN 'subscriptions' THEN 'Subscription invoice' ELSE 'One-time purchase' END END,
    'product', s.product, 'category', s.category, 'amount', s.amount_cents,
    'refunded', s.refunded_cents, 'currency', s.currency, 'status', s.status, 'paid', s.paid,
    'created_at', s.created_at, 'paid_at', CASE WHEN s.paid THEN s.occurred_at END,
    'account', st_rev_user_ref(s.owner_user_id), 'org', st_rev_org_ref(s.workspace_id),
    'workspace_id', s.workspace_id,
    'provider', 'Stripe',
    'payment_intent', s.stripe_payment_intent_id, 'invoice', s.stripe_invoice_id,
    'checkout_session', s.stripe_checkout_session_id,
    'charges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status,
        'amount', c.amount_cents, 'refunded', c.amount_refunded_cents, 'currency', c.currency,
        'method', c.payment_method_type, 'brand', c.card_brand, 'last4', c.card_last4,
        'fee', c.fee_cents, 'net', c.net_cents, 'settlement_currency', c.settlement_currency,
        'available_on', c.available_on, 'balance_transaction', c.balance_transaction_id,
        'receipt_url', c.receipt_url, 'failure', c.failure_code, 'livemode', c.livemode, 'at', c.charged_at)
        ORDER BY c.charged_at)
      FROM payment_charges c WHERE c.payment_id = s.id OR c.studio_purchase_id = s.id), '[]'::jsonb),
    'invoice_record', (SELECT jsonb_build_object('number', i.number, 'status', i.status,
        'hosted_url', i.hosted_url, 'billing_reason', i.billing_reason, 'period_start', i.period_start,
        'period_end', i.period_end)
      FROM invoices i WHERE i.stripe_invoice_id = s.stripe_invoice_id),
    'related', jsonb_build_object(
      'subscription', CASE WHEN s.category = 'subscriptions' THEN
        (SELECT 'SUB-' || upper(left(md5(e.stripe_subscription_id), 8)) FROM subscription_history e
         WHERE e.workspace_id = s.workspace_id AND e.stripe_subscription_id IS NOT NULL AND e.occurred_at <= s.occurred_at + interval '1 day'
         ORDER BY e.occurred_at DESC LIMIT 1) END,
      'plan', s.plan_code,
      'credit_ledger', coalesce((SELECT jsonb_agg(jsonb_build_object('ref', 'LED-' || l.seq, 'type', l.entry_type,
          'quantity', l.delta, 'at', l.created_at) ORDER BY l.seq)
        FROM credit_ledger l WHERE l.payment_id = s.id), '[]'::jsonb),
      'studio_purchase', CASE WHEN s.source = 'studio' THEN 'SSP-' || upper(left(replace(s.id::text, '-', ''), 10)) END,
      'studio_design', CASE WHEN s.source = 'studio' THEN
        (SELECT 'DSN-' || upper(left(md5(sp.signature_design_id::text), 8)) FROM signature_purchases sp WHERE sp.id = s.id) END,
      'entitlement', CASE WHEN s.source = 'studio' THEN
        (SELECT e.access_status FROM signature_entitlements e WHERE e.purchase_id = s.id) END,
      'document_purchase', (SELECT 'REQ-' || upper(left(md5(p.request_id::text), 8)) FROM payments p WHERE p.id = s.id AND p.request_id IS NOT NULL),
      'invoice', (SELECT coalesce(i.number, i.stripe_invoice_id) FROM invoices i WHERE i.stripe_invoice_id = s.stripe_invoice_id)),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('ref', 'RFD-' || upper(left(replace(r.id::text, '-', ''), 10)),
        'stripe_id', r.stripe_refund_id, 'amount', r.amount_cents, 'currency', r.currency,
        'status', r.status, 'reason', coalesce(r.reason, r.reason_code), 'origin', r.origin,
        'requested_at', r.requested_at, 'processed_at', r.processed_at,
        'by', (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = r.requested_by))
        ORDER BY r.requested_at)
      FROM payment_refunds r WHERE r.payment_id = s.id OR r.studio_purchase_id = s.id), '[]'::jsonb),
    'disputes', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'amount', d.amount_cents,
        'currency', d.currency, 'reason', d.reason, 'status', d.status, 'due_by', d.evidence_due_by,
        'opened_at', d.opened_at, 'closed_at', d.closed_at) ORDER BY d.opened_at)
      FROM payment_disputes d WHERE d.payment_id = s.id OR d.studio_purchase_id = s.id), '[]'::jsonb),
    'activity', coalesce((SELECT jsonb_agg(a ORDER BY a->>'at') FROM (
        SELECT jsonb_build_object('at', s.created_at, 'event', 'Payment initiated', 'detail', 'Checkout started') AS a
        UNION ALL SELECT jsonb_build_object('at', c.charged_at, 'event',
            CASE c.status WHEN 'succeeded' THEN 'Authorization and capture' WHEN 'failed' THEN 'Payment failed' ELSE 'Charge ' || c.status END,
            'detail', coalesce(c.failure_code, c.payment_method_type))
          FROM payment_charges c WHERE c.payment_id = s.id OR c.studio_purchase_id = s.id
        UNION ALL SELECT jsonb_build_object('at', s.occurred_at, 'event', 'Payment confirmed by Stripe webhook', 'detail', NULL)
          WHERE s.paid
        UNION ALL SELECT jsonb_build_object('at', c.available_on, 'event', 'Settlement (funds available)', 'detail', c.balance_transaction_id)
          FROM payment_charges c WHERE (c.payment_id = s.id OR c.studio_purchase_id = s.id) AND c.available_on IS NOT NULL
        UNION ALL SELECT jsonb_build_object('at', coalesce(r.processed_at, r.requested_at), 'event', 'Refund ' || r.status, 'detail', r.amount_cents::text)
          FROM payment_refunds r WHERE r.payment_id = s.id OR r.studio_purchase_id = s.id
        UNION ALL SELECT jsonb_build_object('at', d.opened_at, 'event', 'Dispute opened', 'detail', d.reason)
          FROM payment_disputes d WHERE d.payment_id = s.id OR d.studio_purchase_id = s.id
        UNION ALL SELECT jsonb_build_object('at', d.closed_at, 'event', 'Dispute ' || d.status, 'detail', NULL)
          FROM payment_disputes d WHERE (d.payment_id = s.id OR d.studio_purchase_id = s.id) AND d.closed_at IS NOT NULL
        UNION ALL SELECT jsonb_build_object('at', ae.occurred_at, 'event', ae.action,
            'detail', (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = ae.actor_user_id))
          FROM audit_events ae
          WHERE ae.workspace_id IS NULL AND ae.action NOT IN ('admin.viewed', 'admin.transaction_viewed')
            AND (ae.target_id = s.id::text OR ae.target_id = st_rev_txn_ref(s.id))
      ) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Subscriptions tab. Rows come from the subscription history, so ended subscriptions stay listed.
CREATE OR REPLACE FUNCTION st_admin_revenue_subscriptions(
  p_from timestamptz, p_to timestamptz, p_q text, p_status text, p_plan text, p_limit int, p_offset int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_subscriptions');
  WITH
  subs AS (
    SELECT e.stripe_subscription_id AS sid, e.workspace_id,
      min(e.occurred_at) FILTER (WHERE e.event = 'started') AS started_at,
      max(e.occurred_at) FILTER (WHERE e.event = 'ended') AS ended_at,
      bool_or(e.backfilled) AS backfilled
    FROM subscription_history e WHERE e.stripe_subscription_id IS NOT NULL GROUP BY 1, 2
  ),
  rows AS (
    SELECT s.sid, s.workspace_id, s.started_at, s.ended_at, s.backfilled,
      ba.stripe_subscription_id = s.sid AS current,
      CASE WHEN ba.stripe_subscription_id = s.sid THEN ba.plan_code ELSE
        (SELECT coalesce(e.from_plan, e.to_plan) FROM subscription_history e WHERE e.stripe_subscription_id = s.sid AND e.event = 'ended' ORDER BY e.occurred_at DESC LIMIT 1) END AS plan_code,
      CASE WHEN ba.stripe_subscription_id = s.sid THEN ba.subscription_status ELSE 'canceled' END AS status,
      CASE WHEN ba.stripe_subscription_id = s.sid THEN ba.current_period_end END AS period_end,
      CASE WHEN ba.stripe_subscription_id = s.sid THEN ba.cancel_at_period_end ELSE false END AS cancel_at_period_end
    FROM subs s LEFT JOIN billing_accounts ba ON ba.workspace_id = s.workspace_id
  ),
  f AS (
    SELECT r.*, sp.name AS plan_name, sp.monthly_price_cents, upper(sp.currency) AS currency
    FROM rows r LEFT JOIN subscription_plans sp ON sp.code = r.plan_code
    WHERE (coalesce(p_q, '') = '' OR (upper(p_q) LIKE 'SUB-%' AND md5(r.sid) LIKE lower(substr(p_q, 5)) || '%')
           OR (upper(p_q) LIKE 'ORG-%' AND md5(r.workspace_id::text) LIKE lower(substr(p_q, 5)) || '%') OR r.sid = p_q)
      AND (coalesce(p_status, '') = '' OR r.status = p_status OR (p_status = 'cancelling' AND r.cancel_at_period_end))
      AND (coalesce(p_plan, '') = '' OR r.plan_code = p_plan)
  ),
  act AS (SELECT * FROM rows WHERE current AND status IN ('active', 'past_due', 'trialing')),
  start_active AS (SELECT count(*) AS n FROM st_rev_active_subs_at(p_from)),
  renewals AS (
    SELECT count(*) FILTER (WHERE status = 'paid') AS ok,
      count(*) FILTER (WHERE status IN ('open', 'uncollectible') AND amount_paid_cents = 0 AND issued_at < now() - interval '1 day') AS failed
    FROM invoices WHERE billing_reason = 'subscription_cycle' AND issued_at >= p_from AND issued_at < p_to
  )
  SELECT jsonb_build_object(
    'kpi', jsonb_build_object(
      'active', (SELECT count(*) FROM act WHERE status = 'active'),
      'past_due', (SELECT count(*) FROM act WHERE status = 'past_due'),
      'trialing', (SELECT count(*) FROM act WHERE status = 'trialing'),
      'cancelling', (SELECT count(*) FROM act WHERE cancel_at_period_end),
      'cancelled', (SELECT count(*) FROM subscription_history WHERE event = 'ended' AND occurred_at >= p_from AND occurred_at < p_to),
      'mrr', (SELECT coalesce(sum(sp.monthly_price_cents), 0) FROM act a JOIN subscription_plans sp ON sp.code = a.plan_code),
      'active_start', (SELECT n FROM start_active),
      'renewals_ok', (SELECT ok FROM renewals), 'renewals_failed', (SELECT failed FROM renewals),
      'trials_supported', false),
    'plans', coalesce((SELECT jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY sort_order)
      FROM subscription_plans WHERE code <> 'payg'), '[]'::jsonb),
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('ref', 'SUB-' || upper(left(md5(f.sid), 8)), 'sid', f.sid,
        'org', st_rev_org_ref(f.workspace_id), 'workspace_id', f.workspace_id,
        'plan', coalesce(f.plan_name, f.plan_code), 'plan_code', f.plan_code, 'frequency', 'Monthly',
        'amount', f.monthly_price_cents, 'currency', coalesce(f.currency, 'USD'), 'status', f.status,
        'cancel_at_period_end', f.cancel_at_period_end, 'started_at', f.started_at, 'backfilled', f.backfilled,
        'next_renewal', CASE WHEN f.current AND NOT f.cancel_at_period_end AND f.status IN ('active', 'past_due', 'trialing') THEN f.period_end END,
        'cancelled_at', coalesce(f.ended_at, CASE WHEN f.cancel_at_period_end THEN f.period_end END)) AS x
      FROM f ORDER BY f.current DESC NULLS LAST, f.started_at DESC
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION st_admin_revenue_subscription(p_sid text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  ws uuid;
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_subscription');
  SELECT workspace_id INTO ws FROM subscription_history WHERE stripe_subscription_id = p_sid LIMIT 1;
  IF ws IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_build_object(
    'ref', 'SUB-' || upper(left(md5(p_sid), 8)), 'sid', p_sid, 'org', st_rev_org_ref(ws), 'workspace_id', ws,
    'current', (SELECT jsonb_build_object('plan_code', ba.plan_code, 'plan', sp.name, 'status', ba.subscription_status,
        'period_start', ba.current_period_start, 'period_end', ba.current_period_end,
        'cancel_at_period_end', ba.cancel_at_period_end, 'monthly_price_cents', sp.monthly_price_cents,
        'included_requests', sp.included_requests, 'overage_price_cents', sp.overage_price_cents,
        'currency', upper(sp.currency))
      FROM billing_accounts ba LEFT JOIN subscription_plans sp ON sp.code = ba.plan_code
      WHERE ba.workspace_id = ws AND ba.stripe_subscription_id = p_sid),
    'allowance_balance', (SELECT coalesce(sum(delta), 0) FROM credit_ledger WHERE workspace_id = ws AND bucket = 'allowance'),
    'billing', coalesce((SELECT jsonb_agg(jsonb_build_object('ref', st_rev_txn_ref(p.id), 'id', p.id, 'at', coalesce(p.paid_at, p.created_at),
        'amount', p.amount_cents, 'refunded', p.amount_refunded_cents, 'currency', upper(p.currency), 'status', p.status, 'plan', p.plan_code)
        ORDER BY coalesce(p.paid_at, p.created_at) DESC)
      FROM payments p WHERE p.workspace_id = ws AND p.kind = 'subscription'), '[]'::jsonb),
    'invoices', coalesce((SELECT jsonb_agg(jsonb_build_object('number', i.number, 'status', i.status, 'reason', i.billing_reason,
        'due', i.amount_due_cents, 'paid', i.amount_paid_cents, 'currency', upper(i.currency), 'issued_at', i.issued_at,
        'period_start', i.period_start, 'period_end', i.period_end, 'hosted_url', i.hosted_url) ORDER BY i.issued_at DESC)
      FROM invoices i WHERE i.workspace_id = ws), '[]'::jsonb),
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('at', e.occurred_at, 'event', e.event, 'from_plan', e.from_plan,
        'to_plan', e.to_plan, 'from_status', e.from_status, 'to_status', e.to_status, 'backfilled', e.backfilled) ORDER BY e.occurred_at DESC)
      FROM subscription_history e WHERE e.stripe_subscription_id = p_sid), '[]'::jsonb),
    'audit', coalesce((SELECT jsonb_agg(jsonb_build_object('at', ae.occurred_at, 'action', ae.action,
        'by', (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = ae.actor_user_id),
        'details', ae.metadata - 'email') ORDER BY ae.occurred_at DESC)
      FROM audit_events ae WHERE ae.workspace_id IS NULL AND ae.target_id IN (p_sid, 'SUB-' || upper(left(md5(p_sid), 8)))), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Credits tab: summary for the period and one page of the append-only ledger with the balance
-- after each entry (per account and bucket group, in ledger order).
CREATE OR REPLACE FUNCTION st_rev_credit_type(p_type text, p_delta int) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type
    WHEN 'purchase' THEN 'purchase'
    WHEN 'subscription_allowance' THEN 'plan_allowance'
    WHEN 'promotional' THEN 'promotional_grant'
    WHEN 'admin_adjustment' THEN CASE WHEN p_delta > 0 THEN 'admin_grant' ELSE 'admin_deduction' END
    WHEN 'reserve' THEN 'redemption'
    WHEN 'restore' THEN 'redemption_returned'
    WHEN 'expire' THEN 'expiration'
    WHEN 'reversal' THEN 'refund_reversal'
    WHEN 'referral_welcome' THEN 'referral_reward'
    WHEN 'referral_reward' THEN 'referral_reward'
    WHEN 'referral_reversal' THEN 'refund_reversal'
    WHEN 'referral_adjustment' THEN 'correction'
    ELSE p_type
  END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_admin_revenue_credits(
  p_from timestamptz, p_to timestamptz, p_q text, p_type text, p_limit int, p_offset int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_credits');
  WITH
  l AS (
    SELECT c.*, st_rev_credit_type(c.entry_type::text, c.delta) AS t,
      sum(c.delta) OVER (PARTITION BY c.workspace_id ORDER BY c.seq) AS balance_after
    FROM credit_ledger c
  ),
  p AS (SELECT * FROM l WHERE created_at >= p_from AND created_at < p_to),
  f AS (
    SELECT * FROM p
    WHERE (coalesce(p_type, '') = '' OR t = p_type)
      AND (coalesce(p_q, '') = ''
        OR (upper(p_q) LIKE 'ORG-%' AND md5(workspace_id::text) LIKE lower(substr(p_q, 5)) || '%')
        OR (upper(p_q) LIKE 'LED-%' AND seq::text = substr(p_q, 5))
        OR (upper(p_q) LIKE 'TRX-%' AND payment_id IS NOT NULL AND replace(payment_id::text, '-', '') LIKE lower(substr(p_q, 5)) || '%'))
  ),
  bal AS (SELECT bucket::text AS bucket, sum(delta) AS n FROM credit_ledger GROUP BY 1),
  unit AS (
    SELECT sum(p.amount_cents - p.amount_refunded_cents)::numeric / nullif(sum(p.credits), 0) AS cents_per_credit
    FROM payments p WHERE p.kind = 'credits' AND p.credits > 0 AND p.status IN ('paid', 'partially_refunded') AND upper(p.currency) = 'USD'
  )
  SELECT jsonb_build_object(
    'kpi', jsonb_build_object(
      'purchased', (SELECT coalesce(sum(delta), 0) FROM p WHERE t = 'purchase'),
      'allowance', (SELECT coalesce(sum(delta), 0) FROM p WHERE t = 'plan_allowance'),
      'promotional', (SELECT coalesce(sum(delta), 0) FROM p WHERE t = 'promotional_grant'),
      'referral', (SELECT coalesce(sum(delta), 0) FROM p WHERE t = 'referral_reward'),
      'admin_granted', (SELECT coalesce(sum(delta), 0) FROM p WHERE t = 'admin_grant'),
      'admin_deducted', (SELECT coalesce(-sum(delta), 0) FROM p WHERE t = 'admin_deduction'),
      'redeemed', (SELECT coalesce(-sum(delta), 0) FROM p WHERE t IN ('redemption', 'redemption_returned')),
      'expired', (SELECT coalesce(-sum(delta), 0) FROM p WHERE t = 'expiration'),
      'refunded', (SELECT coalesce(-sum(delta), 0) FROM p WHERE t = 'refund_reversal'),
      'outstanding', (SELECT coalesce(sum(n), 0) FROM bal),
      'outstanding_by_bucket', coalesce((SELECT jsonb_object_agg(bucket, n) FROM bal), '{}'::jsonb),
      'cents_per_credit', (SELECT round(cents_per_credit, 2) FROM unit),
      'liability_cents', (SELECT round(coalesce((SELECT n FROM bal WHERE bucket = 'purchased'), 0) * cents_per_credit) FROM unit)),
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('ref', 'LED-' || f.seq, 'at', f.created_at, 'org', st_rev_org_ref(f.workspace_id),
        'type', f.t, 'bucket', f.bucket, 'quantity', f.delta, 'balance_after', f.balance_after,
        'transaction', CASE WHEN f.payment_id IS NOT NULL THEN st_rev_txn_ref(f.payment_id) END,
        'payment_id', f.payment_id,
        'reason', CASE WHEN f.entry_type IN ('admin_adjustment', 'promotional', 'referral_adjustment') THEN f.note
                       ELSE coalesce(f.note, initcap(replace(f.t, '_', ' '))) END,
        'by', (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = f.created_by),
        'status', 'posted') AS x
      FROM f ORDER BY f.seq DESC
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Refunds & Disputes tab.
CREATE OR REPLACE FUNCTION st_admin_revenue_refunds(
  p_from timestamptz, p_to timestamptz, p_q text, p_status text, p_limit int, p_offset int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_refunds');
  WITH
  s AS MATERIALIZED (SELECT * FROM st_rev_sales()),
  r AS (
    SELECT x.*, s.workspace_id, s.owner_user_id, s.currency AS sale_currency, pr.reason, pr.reason_code,
      pr.origin, pr.requested_by, pr.requested_at, pr.stripe_refund_id
    FROM st_rev_refunds() x JOIN s ON s.id = x.sale_id
    LEFT JOIN payment_refunds pr ON pr.id = x.refund_id
  ),
  rp AS (SELECT * FROM r WHERE at >= p_from AND at < p_to),
  d AS (
    SELECT x.*, s.workspace_id, s.owner_user_id, pd.reason AS reason_category, pd.evidence_due_by,
      pd.assigned_to, pd.evidence_submitted
    FROM st_rev_disputes() x JOIN s ON s.id = x.sale_id LEFT JOIN payment_disputes pd ON pd.id = x.dispute_id
  ),
  paid AS (SELECT count(*) AS n, coalesce(sum(amount_cents) FILTER (WHERE currency = 'USD'), 0) AS gross
    FROM s WHERE paid AND occurred_at >= p_from AND occurred_at < p_to)
  SELECT jsonb_build_object(
    'kpi', jsonb_build_object(
      'refunds', (SELECT count(*) FROM rp WHERE status = 'succeeded'),
      'refunded_amount', (SELECT coalesce(sum(amount_cents), 0) FROM rp WHERE status = 'succeeded' AND currency = 'USD'),
      'refunds_pending', (SELECT count(*) FROM r WHERE status IN ('requested', 'pending', 'requires_action')),
      'open_disputes', (SELECT count(*) FROM d WHERE outcome = 'open'),
      'disputed_amount', (SELECT coalesce(sum(amount_cents), 0) FROM d WHERE outcome = 'open' AND currency = 'USD'),
      'disputes_opened', (SELECT count(*) FROM d WHERE opened_at >= p_from AND opened_at < p_to),
      'won', (SELECT count(*) FROM d WHERE outcome = 'won' AND closed_at >= p_from AND closed_at < p_to),
      'lost', (SELECT count(*) FROM d WHERE outcome = 'lost' AND closed_at >= p_from AND closed_at < p_to),
      'paid_count', (SELECT n FROM paid), 'paid_gross', (SELECT gross FROM paid)),
    'refunds_total', (SELECT count(*) FROM rp WHERE (coalesce(p_status, '') IN ('', status) OR (p_status = 'pending' AND status IN ('requested', 'pending', 'requires_action')))
      AND st_rev_matches(p_q, sale_id, workspace_id, owner_user_id, NULL, NULL, stripe_refund_id)),
    'refunds', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('ref', CASE WHEN rp.refund_id IS NOT NULL THEN 'RFD-' || upper(left(replace(rp.refund_id::text, '-', ''), 10)) ELSE 'RFD-LEGACY' END,
        'recorded', rp.recorded, 'transaction', st_rev_txn_ref(rp.sale_id), 'sale_id', rp.sale_id,
        'account', coalesce(st_rev_org_ref(rp.workspace_id), st_rev_user_ref(rp.owner_user_id)),
        'amount', rp.amount_cents, 'currency', rp.currency, 'reason', coalesce(rp.reason, rp.reason_code),
        'origin', rp.origin, 'status', rp.status, 'requested_at', coalesce(rp.requested_at, rp.at),
        'processed_at', CASE WHEN rp.status = 'succeeded' THEN rp.at END,
        'by', (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = rp.requested_by)) AS x
      FROM rp WHERE (coalesce(p_status, '') IN ('', rp.status) OR (p_status = 'pending' AND rp.status IN ('requested', 'pending', 'requires_action')))
        AND st_rev_matches(p_q, rp.sale_id, rp.workspace_id, rp.owner_user_id, NULL, NULL, rp.stripe_refund_id)
      ORDER BY rp.at DESC
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb),
    'disputes', coalesce((SELECT jsonb_agg(x ORDER BY x->>'opened_at' DESC) FROM (
      SELECT jsonb_build_object('id', coalesce(d.dispute_id, 'not recorded'), 'transaction', st_rev_txn_ref(d.sale_id),
        'sale_id', d.sale_id, 'provider', 'Stripe', 'amount', d.amount_cents, 'currency', d.currency,
        'reason', d.reason_category, 'due_by', d.evidence_due_by, 'status', d.status, 'outcome', d.outcome,
        'evidence_submitted', coalesce(d.evidence_submitted, false),
        'owner', (SELECT u.name FROM "user" u WHERE u.id = d.assigned_to),
        'opened_at', d.opened_at, 'closed_at', d.closed_at) AS x
      FROM d WHERE (d.outcome = 'open' OR (d.closed_at >= p_from AND d.closed_at < p_to) OR (d.opened_at >= p_from AND d.opened_at < p_to))
        AND (coalesce(p_status, '') NOT IN ('open', 'won', 'lost') OR d.outcome = p_status)
        AND st_rev_matches(p_q, d.sale_id, d.workspace_id, d.owner_user_id, NULL, NULL, d.dispute_id)
      LIMIT 200) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Revenue Analytics tab. Aggregates only (revenue.aggregates). Where an input is missing (fees
-- not yet recorded for every payment, acquisition spend, retention history) the value is null
-- and the page says which input is missing.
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
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  st_admin_revenue_transactions(timestamptz, timestamptz, text, text, text, text, text, int, int, text, int, int),
  st_admin_revenue_transaction(uuid),
  st_admin_revenue_subscriptions(timestamptz, timestamptz, text, text, text, int, int),
  st_admin_revenue_subscription(text),
  st_admin_revenue_credits(timestamptz, timestamptz, text, text, int, int),
  st_admin_revenue_refunds(timestamptz, timestamptz, text, text, int, int),
  st_admin_revenue_analytics(timestamptz, timestamptz, timestamptz, timestamptz, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  st_admin_revenue_transactions(timestamptz, timestamptz, text, text, text, text, text, int, int, text, int, int),
  st_admin_revenue_transaction(uuid),
  st_admin_revenue_subscriptions(timestamptz, timestamptz, text, text, text, int, int),
  st_admin_revenue_subscription(text),
  st_admin_revenue_credits(timestamptz, timestamptz, text, text, int, int),
  st_admin_revenue_refunds(timestamptz, timestamptz, text, text, int, int),
  st_admin_revenue_analytics(timestamptz, timestamptz, timestamptz, timestamptz, text, text) TO st_app;
