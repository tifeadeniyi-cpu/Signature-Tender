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
GRANT SELECT, INSERT ON "subscription_events" TO st_app;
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
ALTER TABLE "subscription_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY subscription_events_system ON "subscription_events" FOR ALL TO st_app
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
CREATE TRIGGER subscription_events_no_change BEFORE UPDATE OR DELETE ON subscription_events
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
    INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
      from_status, to_status, cancel_at_period_end, period_end)
    VALUES (NEW.workspace_id, sub, 'started', CASE WHEN TG_OP = 'UPDATE' THEN OLD.plan_code END,
      NEW.plan_code, CASE WHEN TG_OP = 'UPDATE' THEN OLD.subscription_status END,
      NEW.subscription_status, NEW.cancel_at_period_end, NEW.current_period_end);
  ELSIF was_active AND NOT is_active THEN
    INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
      from_status, to_status, cancel_at_period_end, period_end)
    VALUES (NEW.workspace_id, OLD.stripe_subscription_id, 'ended', OLD.plan_code, NEW.plan_code,
      OLD.subscription_status, NEW.subscription_status, false, OLD.current_period_end);
  ELSIF was_active AND is_active THEN
    IF NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN
      INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, OLD.stripe_subscription_id, 'ended', OLD.plan_code, OLD.plan_code,
        OLD.subscription_status, 'replaced', OLD.current_period_end),
             (NEW.workspace_id, NEW.stripe_subscription_id, 'started', OLD.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
      RETURN NEW;
    END IF;
    IF NEW.plan_code IS DISTINCT FROM OLD.plan_code THEN
      INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, sub, 'plan_changed', OLD.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
    END IF;
    IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status THEN
      INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
        from_status, to_status, period_end)
      VALUES (NEW.workspace_id, sub, 'status_changed', NEW.plan_code, NEW.plan_code,
        OLD.subscription_status, NEW.subscription_status, NEW.current_period_end);
    END IF;
    IF NEW.cancel_at_period_end IS DISTINCT FROM OLD.cancel_at_period_end THEN
      INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, from_plan, to_plan,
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
INSERT INTO subscription_events (workspace_id, stripe_subscription_id, event, to_plan, to_status,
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
      ELSE CASE WHEN p.price_code = 'self_sign' THEN 'Sign it yourself' ELSE 'Pay-per-document send' END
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
    FROM subscription_events WHERE occurred_at < p_at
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
      (SELECT count(*) FROM subscription_events WHERE event = 'started' AND NOT backfilled AND occurred_at >= win.f AND occurred_at < win.t) AS subs_started,
      (SELECT count(*) FROM subscription_events WHERE event = 'ended' AND occurred_at >= win.f AND occurred_at < win.t) AS subs_ended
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
