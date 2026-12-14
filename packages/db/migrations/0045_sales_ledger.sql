-- Founder Admin, Sales & Usage Ledger. A read model over the records Signature Tender already
-- keeps (payments, Studio purchases, Stripe charges, refunds and disputes, the credit ledger,
-- credit holds and signing requests): no second ledger. New tables hold only what was never
-- recorded: Stripe payouts, the exchange rate Stripe settled each charge at, founder-entered
-- service cost estimates, alert thresholds and each staff member's saved filter views.

ALTER TABLE "payment_charges" ADD COLUMN "exchange_rate" numeric(20, 10);
--> statement-breakpoint
ALTER TABLE "payment_charges" ADD COLUMN "settlement_amount_cents" integer;
--> statement-breakpoint

CREATE TABLE "stripe_payouts" (
	"id" text PRIMARY KEY NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"method" text,
	"automatic" boolean DEFAULT true NOT NULL,
	"arrival_date" timestamp with time zone,
	"failure_code" text,
	"balance_transaction_id" text,
	"livemode" boolean DEFAULT false NOT NULL,
	"stripe_created_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "stripe_payouts_arrival_idx" ON "stripe_payouts" USING btree ("arrival_date");
--> statement-breakpoint

CREATE TABLE "service_cost_estimates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service" text NOT NULL,
	"unit" text NOT NULL,
	"cost_micros" bigint NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"basis" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"note" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_cost_estimates_unit" CHECK ("unit" in ('operation','page')),
	CONSTRAINT "service_cost_estimates_basis" CHECK ("basis" in ('estimate','vendor_invoice')),
	CONSTRAINT "service_cost_estimates_cost" CHECK ("cost_micros" >= 0),
	CONSTRAINT "service_cost_estimates_currency" CHECK ("currency" = 'USD')
);
--> statement-breakpoint
ALTER TABLE "service_cost_estimates" ADD CONSTRAINT "service_cost_estimates_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "service_cost_estimates_service_idx" ON "service_cost_estimates" USING btree ("service","effective_from");
--> statement-breakpoint

CREATE TABLE "ledger_saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_saved_views_name" CHECK (char_length(btrim("name")) between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "ledger_saved_views" ADD CONSTRAINT "ledger_saved_views_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_saved_views_owner_name_uq" ON "ledger_saved_views" USING btree ("owner_user_id", lower("name"));
--> statement-breakpoint

-- Cost estimates are append-only history; payouts are written by the billing system only.
CREATE TRIGGER service_cost_estimates_append_only BEFORE UPDATE OR DELETE ON "service_cost_estimates"
  FOR EACH ROW EXECUTE FUNCTION st_append_only();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "stripe_payouts" TO st_app;
--> statement-breakpoint
ALTER TABLE "stripe_payouts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY stripe_payouts_system ON "stripe_payouts" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "service_cost_estimates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ledger_saved_views" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- A new alert kind for the configurable thresholds.
ALTER TABLE "revenue_alerts" DROP CONSTRAINT "revenue_alerts_kind";
--> statement-breakpoint
ALTER TABLE "revenue_alerts" ADD CONSTRAINT "revenue_alerts_kind" CHECK ("kind" in ('flagged','reconciliation','refund_failed','dispute_due','payment_failures','webhook_backlog','chain_broken','threshold'));
--> statement-breakpoint

INSERT INTO app_config (key, value, description) VALUES (
  'ledger.alert_thresholds',
  '{"large_purchase_usd": 500, "daily_volume_multiple": 3, "repeated_failures": 3, "refund_rate_pct": 10, "promo_credits_per_day": 25, "adjustment_credits": 100, "unit_cost_usd": 1, "negative_margin": true}'::jsonb,
  'Sales & Usage Ledger alert thresholds (Founder Admin). Amounts in US dollars.'
) ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Currency helpers. Stripe minor units: most currencies have 2 decimals, these have 0 or 3.
CREATE OR REPLACE FUNCTION st_currency_exponent(p_cur text) RETURNS int
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN upper(p_cur) IN ('BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') THEN 0
    WHEN upper(p_cur) IN ('BHD','JOD','KWD','OMR','TND') THEN 3
    ELSE 2 END
$$;
--> statement-breakpoint

-- A USD reporting equivalent, in US cents, for an amount in minor units of p_cur.
-- Method, in order: the amount is already USD; Stripe settled the charge in USD (its own exchange
-- rate, pro rata for partial amounts); the latest approved rate in fx_rates on or before the
-- date. Returns NULL (shown as "no rate") when none applies. Never used to set a price.
CREATE OR REPLACE FUNCTION st_usd_equiv(p_amount bigint, p_cur text, p_at timestamptz,
  p_charge_amount bigint DEFAULT NULL, p_settled bigint DEFAULT NULL, p_settle_cur text DEFAULT NULL)
RETURNS TABLE (usd_cents bigint, basis text, rate numeric, rate_at timestamptz, rate_source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM (
    SELECT p_amount, 'original', 1::numeric, p_at, 'USD'
      WHERE upper(p_cur) = 'USD'
    UNION ALL
    SELECT round(p_amount::numeric * p_settled / nullif(p_charge_amount, 0))::bigint, 'stripe_settlement',
      round(p_settled::numeric / nullif(p_charge_amount, 0) * power(10::numeric, st_currency_exponent(p_cur) - 2), 10), p_at, 'Stripe balance transaction'
      WHERE upper(p_cur) <> 'USD' AND upper(p_settle_cur) = 'USD' AND p_settled IS NOT NULL AND coalesce(p_charge_amount, 0) > 0
    UNION ALL
    SELECT round(p_amount::numeric / power(10::numeric, st_currency_exponent(p_cur)) / f.per_usd * 100)::bigint, 'fx_rate',
      round(1 / f.per_usd, 10), f.as_of, f.source
    FROM (SELECT * FROM fx_rates WHERE currency = upper(p_cur) AND as_of <= coalesce(p_at, now()) ORDER BY as_of DESC LIMIT 1) f
      WHERE upper(p_cur) <> 'USD'
    UNION ALL
    SELECT NULL::bigint, 'unavailable', NULL::numeric, NULL::timestamptz, NULL::text
  ) q LIMIT 1
$$;
--> statement-breakpoint

-- The service a usage or sale record belongs to.
CREATE OR REPLACE FUNCTION st_ledger_service_label(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p
    WHEN 'signature_request' THEN 'Send for signature'
    WHEN 'self_signing' THEN 'Sign it yourself'
    WHEN 'signature_studio' THEN 'Signature Studio'
    WHEN 'credit_pack' THEN 'Credit pack'
    WHEN 'subscription' THEN 'Subscription'
    WHEN 'api' THEN 'API'
    ELSE initcap(replace(coalesce(p, ''), '_', ' ')) END
$$;
--> statement-breakpoint

-- The estimated cost of one operation of a service at a moment, in US micro-dollars.
CREATE OR REPLACE FUNCTION st_ledger_unit_cost(p_service text, p_at timestamptz, p_pages int)
RETURNS TABLE (cost_micros bigint, basis text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT sum(CASE c.unit WHEN 'page' THEN c.cost_micros * greatest(coalesce(p_pages, 1), 1) ELSE c.cost_micros END)::bigint,
    CASE WHEN bool_and(c.basis = 'vendor_invoice') THEN 'vendor_invoice' ELSE 'estimate' END
  FROM (SELECT DISTINCT ON (unit) * FROM service_cost_estimates
        WHERE service = p_service AND effective_from <= p_at ORDER BY unit, effective_from DESC, created_at DESC) c
  HAVING count(*) > 0
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- The unified ledger. One row per recorded event; one economic event can give several rows that
-- share a reference (a pack purchase and its credit grant; a send, its credit reservation and a
-- later credit return). Each money figure lives on exactly one kind of row, so totals are always
-- taken per kind and never by adding every row up.
--   kind 'sale'   : payments and Studio purchases (one row per purchase, incl. failed/pending)
--   kind 'refund' : each refund (Stripe-confirmed rows, or the purchase's refunded total before
--                   refund rows existed)
--   kind 'dispute': each dispute
--   kind 'credit' : each credit_ledger entry, with the workspace balance before and after
--   kind 'usage'  : each signing request that was sent (not test sends)
CREATE OR REPLACE FUNCTION st_ledger_events()
RETURNS TABLE (
  entry_id text, kind text, txn_ref text, reference text, event_type text, at timestamptz,
  workspace_id uuid, user_id text, service text, item text, currency text, gross_cents bigint,
  refund_cents bigint, fee_cents bigint, fee_known boolean, net_cents bigint, credit_delta int, bucket text,
  balance_before bigint, balance_after bigint, status text, source text, source_id text,
  request_id uuid, document_id uuid, price_version_id uuid, payment_method text, provider text,
  country text, sale_id uuid, settled_cents bigint, charge_cents bigint, settle_currency text,
  idempotency_key text, actor text, note text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH
  sales AS (
    SELECT s.*, p.price_code, p.kind AS pkind, p.request_id, p.price_version_id, p.billing_country, p.failure_reason,
      row_number() OVER (PARTITION BY s.workspace_id, s.category = 'subscriptions' AND s.paid ORDER BY s.occurred_at) AS nth
    FROM st_rev_sales() s LEFT JOIN payments p ON p.id = s.id
  ),
  ch AS (
    SELECT coalesce(c.payment_id, c.studio_purchase_id) AS sid, sum(c.fee_cents) AS fee,
      bool_and(c.fee_cents IS NOT NULL) AS fee_known, sum(c.amount_cents) AS amt,
      sum(coalesce(c.settlement_amount_cents, c.fee_cents + c.net_cents)) AS settled,
      max(c.settlement_currency) AS settle_cur,
      max(CASE WHEN c.card_brand IS NOT NULL THEN initcap(c.card_brand) || ' •••• ' || c.card_last4 ELSE initcap(replace(c.payment_method_type, '_', ' ')) END) AS method
    FROM payment_charges c WHERE c.status = 'succeeded' AND coalesce(c.payment_id, c.studio_purchase_id) IS NOT NULL
    GROUP BY 1
  ),
  bal AS (
    SELECT l.*, sum(l.delta) OVER (PARTITION BY l.workspace_id ORDER BY l.seq) AS after
    FROM credit_ledger l
  ),
  req_pay AS (
    SELECT DISTINCT ON (request_id) request_id, id, price_code, status FROM payments
    WHERE request_id IS NOT NULL ORDER BY request_id, (status IN ('paid','partially_refunded','refunded','disputed')) DESC, created_at DESC
  )
  -- Sales
  SELECT 'sale:' || s.id, 'sale', st_rev_txn_ref(s.id), st_rev_txn_ref(s.id),
    CASE
      WHEN s.status = 'failed' THEN 'payment_failure'
      WHEN s.status IN ('pending', 'processing', 'expired') THEN 'payment_pending'
      WHEN s.source = 'studio' THEN 'signature_studio_purchase'
      WHEN s.category = 'subscriptions' THEN CASE WHEN s.nth = 1 THEN 'subscription_initial' ELSE 'subscription_renewal' END
      WHEN s.price_code = 'self_sign' THEN 'self_signing_purchase'
      WHEN s.category = 'credit_packs' THEN 'credit_package_purchase'
      WHEN s.category = 'api_usage' THEN 'add_on_purchase'
      ELSE 'signature_request_purchase' END,
    s.occurred_at, s.workspace_id, s.owner_user_id,
    CASE WHEN s.source = 'studio' THEN 'signature_studio' WHEN s.category = 'subscriptions' THEN 'subscription'
         WHEN s.price_code = 'self_sign' THEN 'self_signing' WHEN s.category = 'credit_packs' THEN 'credit_pack'
         WHEN s.category = 'api_usage' THEN 'api' ELSE 'signature_request' END,
    s.product, s.currency, CASE WHEN s.paid THEN s.amount_cents ELSE 0 END, s.refunded_cents::bigint,
    CASE WHEN s.paid THEN ch.fee END, coalesce(ch.fee_known, false),
    -- Net only where the fee is in the sale's own currency; otherwise see the settlement figures.
    CASE WHEN s.paid AND coalesce(ch.settle_cur, s.currency) = s.currency THEN s.amount_cents - coalesce(ch.fee, 0) END,
    NULL::int, NULL, NULL::bigint, NULL::bigint, s.status, CASE s.source WHEN 'studio' THEN 'signature_purchases' ELSE 'payments' END, s.id::text,
    s.request_id, (SELECT r.document_id FROM signing_requests r WHERE r.id = s.request_id), s.price_version_id,
    ch.method, 'stripe', s.billing_country, s.id, ch.settled, ch.amt, ch.settle_cur,
    NULL, NULL, s.failure_reason
  FROM sales s LEFT JOIN ch ON ch.sid = s.id
  WHERE s.status NOT IN ('expired') OR s.paid
  UNION ALL
  -- Refunds (money going back)
  SELECT 'refund:' || coalesce(r.refund_id::text, r.sale_id::text), 'refund',
    CASE WHEN r.refund_id IS NOT NULL THEN 'RFD-' || upper(left(replace(r.refund_id::text, '-', ''), 10)) ELSE 'RFD-' || upper(left(replace(r.sale_id::text, '-', ''), 10)) END,
    st_rev_txn_ref(r.sale_id), 'refund', r.at, s.workspace_id, s.owner_user_id,
    CASE WHEN s.source = 'studio' THEN 'signature_studio' WHEN s.category = 'subscriptions' THEN 'subscription'
         WHEN s.category = 'credit_packs' THEN 'credit_pack' ELSE 'signature_request' END,
    'Refund of ' || s.product, r.currency, 0, r.amount_cents::bigint, NULL, true, -r.amount_cents::bigint,
    NULL, NULL, NULL, NULL, r.status, CASE WHEN r.recorded THEN 'payment_refunds' ELSE s.source END,
    coalesce(r.refund_id::text, r.sale_id::text), NULL, NULL, NULL, NULL, 'stripe', NULL, r.sale_id,
    ch.settled, ch.amt, ch.settle_cur, NULL, NULL, NULL
  FROM st_rev_refunds() r JOIN st_rev_sales() s ON s.id = r.sale_id LEFT JOIN ch ON ch.sid = r.sale_id
  UNION ALL
  -- Disputes (a lost dispute is a chargeback)
  SELECT 'dispute:' || coalesce(d.dispute_id, d.sale_id::text), 'dispute', coalesce(d.dispute_id, 'DSP-' || upper(left(replace(d.sale_id::text, '-', ''), 10))),
    st_rev_txn_ref(d.sale_id), 'chargeback', d.opened_at, s.workspace_id, s.owner_user_id,
    CASE WHEN s.source = 'studio' THEN 'signature_studio' WHEN s.category = 'subscriptions' THEN 'subscription'
         WHEN s.category = 'credit_packs' THEN 'credit_pack' ELSE 'signature_request' END,
    'Dispute on ' || s.product, d.currency, 0, CASE WHEN d.outcome = 'lost' THEN d.amount_cents ELSE 0 END::bigint, NULL, true,
    CASE WHEN d.outcome = 'lost' THEN -d.amount_cents ELSE 0 END::bigint,
    NULL, NULL, NULL, NULL, d.status, 'payment_disputes', coalesce(d.dispute_id, d.sale_id::text), NULL, NULL, NULL, NULL, 'stripe', NULL, d.sale_id,
    NULL, NULL, NULL, NULL, NULL, d.outcome
  FROM st_rev_disputes() d JOIN st_rev_sales() s ON s.id = d.sale_id
  UNION ALL
  -- Credit entries
  SELECT 'credit:' || b.seq, 'credit', 'LED-' || b.seq,
    CASE WHEN b.payment_id IS NOT NULL THEN st_rev_txn_ref(b.payment_id)
         WHEN b.request_id IS NOT NULL THEN coalesce((SELECT st_rev_txn_ref(rp.id) FROM req_pay rp WHERE rp.request_id = b.request_id AND rp.status IN ('paid','partially_refunded','refunded','disputed')),
                                                 'REQ-' || upper(left(md5(b.request_id::text), 8)))
         ELSE 'LED-' || b.seq END,
    CASE b.entry_type::text
      WHEN 'purchase' THEN 'credit_purchase'
      WHEN 'subscription_allowance' THEN 'subscription_credit_grant'
      WHEN 'promotional' THEN 'promotional_credit_grant'
      WHEN 'referral_welcome' THEN 'referral_reward'
      WHEN 'referral_reward' THEN 'referral_reward'
      WHEN 'reserve' THEN 'credit_redemption'
      WHEN 'restore' THEN 'credit_refund'
      WHEN 'expire' THEN 'credit_expiration'
      WHEN 'admin_adjustment' THEN 'credit_adjustment'
      WHEN 'referral_adjustment' THEN 'credit_adjustment'
      WHEN 'reversal' THEN 'credit_reversal'
      WHEN 'referral_reversal' THEN 'credit_reversal'
      ELSE b.entry_type::text END,
    b.created_at, b.workspace_id, b.created_by,
    CASE WHEN b.request_id IS NOT NULL THEN 'signature_request' WHEN b.entry_type = 'subscription_allowance' THEN 'subscription'
         WHEN b.payment_id IS NOT NULL THEN 'credit_pack' ELSE NULL END,
    initcap(replace(b.entry_type::text, '_', ' ')) || ' (' || b.bucket || ')', NULL, NULL, NULL, NULL, true, NULL,
    b.delta, b.bucket::text, b.after - b.delta, b.after, 'posted', 'credit_ledger', b.id::text,
    b.request_id, (SELECT r.document_id FROM signing_requests r WHERE r.id = b.request_id),
    (SELECT p.price_version_id FROM payments p WHERE p.id = b.payment_id),
    NULL, 'internal', NULL, b.payment_id, NULL, NULL, NULL, b.idempotency_key,
    (SELECT u.name FROM "user" u JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id = b.created_by), b.note
  FROM bal b
  UNION ALL
  -- Service usage: every signing request that was sent (test sends are free and left out)
  SELECT 'usage:' || r.id, 'usage', 'USE-' || upper(left(md5(r.id::text), 8)),
    coalesce(CASE WHEN rp.status IN ('paid','partially_refunded','refunded','disputed') THEN st_rev_txn_ref(rp.id) END, 'REQ-' || upper(left(md5(r.id::text), 8))),
    'service_usage', coalesce(r.sent_at, r.created_at), r.workspace_id, r.sent_by,
    CASE WHEN rp.price_code = 'self_sign' THEN 'self_signing' ELSE 'signature_request' END,
    CASE WHEN rp.price_code = 'self_sign' THEN 'Sign it yourself' ELSE 'Send for signature' END,
    NULL, NULL, NULL, NULL, true, NULL,
    -(CASE WHEN h.status IN ('consumed', 'reserved') THEN 1 ELSE 0 END), h.bucket::text, NULL, NULL,
    r.status::text, 'signing_requests', r.id::text, r.id, r.document_id,
    (SELECT p.price_version_id FROM payments p WHERE p.id = rp.id), NULL, 'internal', NULL, rp.id, NULL, NULL, NULL,
    NULL, NULL,
    CASE WHEN h.id IS NOT NULL THEN 'credit' WHEN rp.status IN ('paid','partially_refunded','refunded','disputed') THEN 'paid'
         WHEN rp.id IS NOT NULL THEN 'unpaid' ELSE 'complimentary' END
  FROM signing_requests r
  LEFT JOIN credit_holds h ON h.request_id = r.id
  LEFT JOIN req_pay rp ON rp.request_id = r.id
  WHERE NOT r.is_test AND (r.sent_at IS NOT NULL OR h.id IS NOT NULL OR rp.status IN ('paid','partially_refunded','refunded','disputed'))
$$;
--> statement-breakpoint

-- Event labels (also used by the app). Kept in SQL so exports and search agree.
CREATE OR REPLACE FUNCTION st_ledger_event_label(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p
    WHEN 'credit_package_purchase' THEN 'Credit Package Purchase'
    WHEN 'subscription_initial' THEN 'Subscription Initial Payment'
    WHEN 'subscription_renewal' THEN 'Subscription Renewal'
    WHEN 'signature_request_purchase' THEN 'Signature Request Purchase'
    WHEN 'self_signing_purchase' THEN 'Self-Signing Purchase'
    WHEN 'signature_studio_purchase' THEN 'Signature Studio Purchase'
    WHEN 'add_on_purchase' THEN 'Add-On Purchase'
    WHEN 'payment_failure' THEN 'Payment Failure'
    WHEN 'payment_pending' THEN 'Payment Pending'
    WHEN 'refund' THEN 'Refund'
    WHEN 'chargeback' THEN 'Chargeback'
    WHEN 'credit_purchase' THEN 'Credit Purchase'
    WHEN 'subscription_credit_grant' THEN 'Subscription Credit Grant'
    WHEN 'promotional_credit_grant' THEN 'Promotional Credit Grant'
    WHEN 'referral_reward' THEN 'Referral Reward'
    WHEN 'credit_redemption' THEN 'Credit Redemption'
    WHEN 'credit_refund' THEN 'Credit Refund'
    WHEN 'credit_expiration' THEN 'Credit Expiration'
    WHEN 'credit_adjustment' THEN 'Credit Adjustment'
    WHEN 'credit_reversal' THEN 'Credit Reversal'
    WHEN 'service_usage' THEN 'Service Usage'
    ELSE initcap(replace(coalesce(p, ''), '_', ' ')) END
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- The ledger page: KPIs, per-tab counts, filter options and one page of rows.
-- p_f keys (all optional): q, event, service, currency, country, status, provider, method,
-- org (workspace id), customer (user id), doc (DOC- ref), credit (bucket), ref.
CREATE OR REPLACE FUNCTION st_admin_ledger(
  p_tab text, p_from timestamptz, p_to timestamptz, p_f jsonb, p_sort text, p_limit int, p_offset int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  tab text := CASE WHEN p_tab IN ('all', 'sales', 'usage', 'credits') THEN p_tab ELSE 'all' END;
  f jsonb := coalesce(p_f, '{}'::jsonb);
  q text := nullif(btrim(coalesce(f->>'q', '')), '');
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_' || tab);
  CREATE TEMP TABLE _ev ON COMMIT DROP AS
    SELECT e.*, st_ledger_event_label(e.event_type) AS event_label,
      u.name AS customer_name, u.email AS customer_email, w.name AS org_name,
      CASE WHEN e.document_id IS NOT NULL THEN 'DOC-' || upper(left(md5(e.document_id::text), 8)) END AS doc_ref
    FROM st_ledger_events() e
    LEFT JOIN "user" u ON u.id = coalesce(e.user_id, (SELECT ws.created_by FROM workspaces ws WHERE ws.id = e.workspace_id))
    LEFT JOIN workspaces w ON w.id = e.workspace_id
    WHERE e.at >= p_from AND e.at < p_to;

  CREATE TEMP TABLE _f ON COMMIT DROP AS
    SELECT * FROM _ev e
    WHERE (coalesce(f->>'event', '') = '' OR e.event_type = f->>'event')
      AND (coalesce(f->>'service', '') = '' OR e.service = f->>'service')
      AND (coalesce(f->>'currency', '') = '' OR e.currency = upper(f->>'currency'))
      AND (coalesce(f->>'country', '') = '' OR e.country = upper(f->>'country'))
      AND (coalesce(f->>'status', '') = '' OR e.status = f->>'status')
      AND (coalesce(f->>'provider', '') = '' OR e.provider = f->>'provider')
      AND (coalesce(f->>'method', '') = '' OR e.payment_method ILIKE (f->>'method') || '%')
      AND (coalesce(f->>'org', '') = '' OR e.workspace_id::text = f->>'org')
      AND (coalesce(f->>'customer', '') = '' OR e.user_id = f->>'customer')
      AND (coalesce(f->>'doc', '') = '' OR e.doc_ref = upper(f->>'doc'))
      AND (coalesce(f->>'credit', '') = '' OR e.bucket = f->>'credit')
      AND (coalesce(f->>'ref', '') = '' OR e.reference = upper(f->>'ref') OR e.txn_ref = upper(f->>'ref'))
      AND (q IS NULL
        OR e.txn_ref ILIKE q || '%' OR e.reference ILIKE q || '%' OR e.doc_ref ILIKE q || '%'
        OR e.customer_name ILIKE '%' || q || '%' OR e.customer_email ILIKE '%' || q || '%'
        OR e.org_name ILIKE '%' || q || '%' OR e.event_label ILIKE '%' || q || '%'
        OR st_ledger_service_label(e.service) ILIKE '%' || q || '%' OR e.source_id = q);

  WITH
  paid AS (SELECT * FROM _f WHERE kind = 'sale' AND event_type NOT IN ('payment_failure', 'payment_pending')),
  cur AS (SELECT currency, sum(gross_cents) AS gross, count(*) AS n FROM paid p GROUP BY currency),
  usd AS (
    SELECT
      sum((SELECT u.usd_cents FROM st_usd_equiv(e.gross_cents, e.currency, e.at, e.charge_cents, e.settled_cents, e.settle_currency) u)) FILTER (WHERE e.kind = 'sale') AS gross,
      sum((SELECT u.usd_cents FROM st_usd_equiv(e.refund_cents, e.currency, e.at, e.charge_cents, e.settled_cents, e.settle_currency) u)) FILTER (WHERE e.kind IN ('refund', 'dispute')) AS refunds,
      count(*) FILTER (WHERE (SELECT u.usd_cents FROM st_usd_equiv(coalesce(nullif(e.gross_cents, 0), e.refund_cents), e.currency, e.at, e.charge_cents, e.settled_cents, e.settle_currency) u) IS NULL) AS missing
    FROM _f e WHERE (e.kind = 'sale' AND e.event_type NOT IN ('payment_failure', 'payment_pending')) OR (e.kind IN ('refund', 'dispute') AND e.refund_cents > 0)
  ),
  costs AS (
    SELECT sum(c.cost_micros) AS micros, bool_and(c.basis = 'vendor_invoice') AS verified, count(*) AS n
    FROM _f e
    JOIN LATERAL (SELECT * FROM st_ledger_unit_cost(e.service, e.at,
      (SELECT df.page_count FROM signing_requests r JOIN document_files df ON df.id = r.source_file_id WHERE r.id = e.request_id))) c ON true
    WHERE e.kind = 'usage'
  ),
  rows_q AS (
    SELECT * FROM _f e
    WHERE CASE tab WHEN 'sales' THEN e.kind IN ('sale', 'refund', 'dispute')
                   WHEN 'usage' THEN e.kind = 'usage'
                   WHEN 'credits' THEN e.kind = 'credit'
                   ELSE true END
  )
  SELECT jsonb_build_object(
    'kpi', jsonb_build_object(
      'by_currency', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', c.currency, 'gross', c.gross,
          'refunds', (SELECT coalesce(sum(r.refund_cents), 0) FROM _f r WHERE r.kind IN ('refund', 'dispute') AND r.currency = c.currency AND r.refund_cents > 0 AND (r.kind = 'dispute' OR r.status = 'succeeded')),
          'count', c.n) ORDER BY c.gross DESC)
        FROM cur c), '[]'::jsonb),
      -- Stripe fees are charged in the settlement currency, so they are grouped by it.
      'fees', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', cur, 'fees', fee_sum) ORDER BY fee_sum DESC)
        FROM (SELECT coalesce(settle_currency, currency) AS cur, sum(fee_cents) AS fee_sum FROM paid WHERE fee_cents IS NOT NULL GROUP BY 1) q), '[]'::jsonb),
      'fees_missing', (SELECT count(*) FROM paid WHERE NOT fee_known AND gross_cents > 0),
      'usd', (SELECT jsonb_build_object('gross', coalesce(gross, 0), 'refunds', coalesce(refunds, 0), 'missing_rates', missing) FROM usd),
      'successful', (SELECT count(*) FROM paid),
      'failed', (SELECT count(*) FROM _f WHERE event_type = 'payment_failure'),
      'pending', (SELECT count(*) FROM _f WHERE event_type = 'payment_pending'),
      'credits_sold', (SELECT coalesce(sum(credit_delta), 0) FROM _f WHERE kind = 'credit' AND event_type = 'credit_purchase'),
      'credits_granted_plan', (SELECT coalesce(sum(credit_delta), 0) FROM _f WHERE kind = 'credit' AND event_type = 'subscription_credit_grant'),
      'credits_promotional', (SELECT coalesce(sum(credit_delta), 0) FROM _f WHERE kind = 'credit' AND event_type IN ('promotional_credit_grant', 'referral_reward') AND credit_delta > 0),
      'credits_redeemed', (SELECT coalesce(-sum(credit_delta), 0) FROM _f WHERE kind = 'credit' AND event_type IN ('credit_redemption', 'credit_refund')),
      'credits_expired', (SELECT coalesce(-sum(credit_delta), 0) FROM _f WHERE kind = 'credit' AND event_type = 'credit_expiration'),
      'outstanding', (SELECT jsonb_object_agg(b, n) FROM (SELECT bucket::text AS b, sum(delta) AS n FROM credit_ledger GROUP BY 1) x),
      'services_executed', (SELECT count(*) FROM _f WHERE kind = 'usage'),
      'service_cost', (SELECT jsonb_build_object('micros', micros, 'verified', coalesce(verified, false), 'priced_ops', n) FROM costs)
    ),
    'counts', jsonb_build_object(
      'all', (SELECT count(*) FROM _f),
      'sales', (SELECT count(*) FROM _f WHERE kind IN ('sale', 'refund', 'dispute')),
      'usage', (SELECT count(*) FROM _f WHERE kind = 'usage'),
      'credits', (SELECT count(*) FROM _f WHERE kind = 'credit'),
      'reconciliation', (SELECT count(*) FROM revenue_alerts WHERE status IN ('open', 'acknowledged'))),
    'facets', jsonb_build_object(
      'currencies', coalesce((SELECT jsonb_agg(DISTINCT currency) FROM _ev WHERE currency IS NOT NULL), '[]'::jsonb),
      'countries', coalesce((SELECT jsonb_agg(DISTINCT country) FROM _ev WHERE country IS NOT NULL), '[]'::jsonb),
      'orgs', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY name)
        FROM (SELECT DISTINCT workspace_id AS id, org_name AS name FROM _ev WHERE workspace_id IS NOT NULL LIMIT 200) o), '[]'::jsonb),
      'methods', coalesce((SELECT jsonb_agg(DISTINCT split_part(payment_method, ' ', 1)) FROM _ev WHERE payment_method IS NOT NULL), '[]'::jsonb)),
    'total', (SELECT count(*) FROM rows_q),
    'rows', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('id', r.entry_id, 'kind', r.kind, 'txn', r.txn_ref, 'reference', r.reference,
        'event', r.event_type, 'event_label', r.event_label, 'at', r.at,
        'customer', r.customer_name, 'email', r.customer_email, 'org', r.org_name, 'org_id', r.workspace_id,
        'service', r.service, 'service_label', st_ledger_service_label(r.service), 'item', r.item,
        'method', r.payment_method, 'currency', r.currency, 'gross', r.gross_cents, 'tax', NULL,
        'refund', r.refund_cents, 'fee', r.fee_cents, 'fee_currency', coalesce(r.settle_currency, r.currency), 'fee_known', r.fee_known, 'net', r.net_cents,
        'usd', CASE WHEN r.kind IN ('sale', 'refund', 'dispute') THEN
          (SELECT u.usd_cents FROM st_usd_equiv(CASE WHEN r.kind = 'sale' THEN r.gross_cents ELSE -r.refund_cents END, r.currency, r.at, r.charge_cents, r.settled_cents, r.settle_currency) u) END,
        'credits', r.credit_delta, 'bucket', r.bucket, 'before', r.balance_before, 'after', r.balance_after,
        'status', r.status, 'source', r.source, 'doc', r.doc_ref, 'country', r.country,
        'funding', CASE WHEN r.kind = 'usage' THEN r.note END,
        'idempotency', r.idempotency_key, 'actor', r.actor,
        'note', CASE WHEN r.kind = 'credit' THEN r.note END) AS x
      FROM rows_q r
      ORDER BY
        CASE WHEN p_sort = 'oldest' THEN r.at END ASC,
        CASE WHEN p_sort = 'amount' THEN abs(coalesce(nullif(r.gross_cents, 0), r.refund_cents, 0)) END DESC NULLS LAST,
        CASE WHEN p_sort = 'credits' THEN abs(coalesce(r.credit_delta, 0)) END DESC,
        r.at DESC, r.entry_id
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- One ledger row for the Transaction Details pop-up: the row, every record sharing its reference,
-- usage and credit facts, reconciliation outcomes and the audit trail. No document content: the
-- document appears only as an opaque reference.
CREATE OR REPLACE FUNCTION st_admin_ledger_entry(p_entry text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e record; out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_entry');
  SELECT x.*, u.name AS customer_name, u.email AS customer_email, w.name AS org_name
  INTO e FROM st_ledger_events() x
  LEFT JOIN "user" u ON u.id = coalesce(x.user_id, (SELECT ws.created_by FROM workspaces ws WHERE ws.id = x.workspace_id))
  LEFT JOIN workspaces w ON w.id = x.workspace_id
  WHERE x.entry_id = p_entry;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.ledger_entry_viewed', 'ledger', e.txn_ref, jsonb_build_object('reference', e.reference));
  SELECT jsonb_build_object(
    'id', e.entry_id, 'kind', e.kind, 'txn', e.txn_ref, 'reference', e.reference, 'event', e.event_type,
    'event_label', st_ledger_event_label(e.event_type), 'at', e.at, 'status', e.status,
    'customer', e.customer_name, 'email', e.customer_email, 'org', e.org_name, 'org_id', e.workspace_id,
    'org_ref', st_rev_org_ref(e.workspace_id), 'service', st_ledger_service_label(e.service), 'item', e.item,
    'sale_id', e.sale_id, 'source', e.source, 'source_id', e.source_id,
    'payment', CASE WHEN e.kind IN ('sale', 'refund', 'dispute') THEN jsonb_build_object(
      'currency', e.currency, 'gross', e.gross_cents, 'refund', e.refund_cents, 'fee', e.fee_cents, 'fee_known', e.fee_known,
      'net', e.net_cents, 'tax', NULL, 'method', e.payment_method, 'provider', 'Stripe', 'country', e.country,
      'settle_currency', e.settle_currency, 'settled', e.settled_cents,
      'usd', (SELECT to_jsonb(u) FROM st_usd_equiv(CASE WHEN e.kind = 'sale' THEN e.gross_cents ELSE -e.refund_cents END,
        e.currency, e.at, e.charge_cents, e.settled_cents, e.settle_currency) u)) END,
    'price_version', (SELECT jsonb_build_object('id', v.id, 'product', v.product_code, 'scope', v.scope,
        'country', v.country_code, 'currency', v.currency, 'amount', v.unit_amount, 'credits', v.credits,
        'effective_start', v.effective_start, 'status', v.status)
      FROM price_versions v WHERE v.id = e.price_version_id),
    'usage', CASE WHEN e.request_id IS NOT NULL THEN (SELECT jsonb_build_object(
        'request', 'REQ-' || upper(left(md5(r.id::text), 8)), 'document', 'DOC-' || upper(left(md5(r.document_id::text), 8)),
        'status', r.status, 'started', r.created_at, 'sent', r.sent_at, 'completed', coalesce(r.completed_at, r.closed_at),
        'files', 1, 'pages', df.page_count,
        'recipients', (SELECT count(*) FROM request_recipients x WHERE x.request_id = r.id),
        'funding', CASE WHEN h.id IS NOT NULL THEN 'credit' WHEN EXISTS (SELECT 1 FROM payments p WHERE p.request_id = r.id AND p.status IN ('paid','partially_refunded','refunded','disputed')) THEN 'paid' ELSE 'complimentary' END,
        'credits_quoted', CASE WHEN h.id IS NOT NULL THEN 1 ELSE 0 END,
        'credits_reserved', (SELECT coalesce(-sum(delta), 0) FROM credit_ledger l WHERE l.request_id = r.id AND l.entry_type = 'reserve'),
        'credits_refunded', (SELECT coalesce(sum(delta), 0) FROM credit_ledger l WHERE l.request_id = r.id AND l.entry_type = 'restore'),
        'hold', h.status, 'bucket', h.bucket,
        'cost', (SELECT jsonb_build_object('micros', c.cost_micros, 'basis', c.basis)
                 FROM st_ledger_unit_cost(CASE WHEN EXISTS (SELECT 1 FROM payments p WHERE p.request_id = r.id AND p.price_code = 'self_sign') THEN 'self_signing' ELSE 'signature_request' END,
                                          coalesce(r.sent_at, r.created_at), df.page_count) c))
      FROM signing_requests r JOIN document_files df ON df.id = r.source_file_id
      LEFT JOIN credit_holds h ON h.request_id = r.id WHERE r.id = e.request_id) END,
    'credit', CASE WHEN e.kind = 'credit' THEN jsonb_build_object('wallet', st_rev_org_ref(e.workspace_id),
      'bucket', e.bucket, 'delta', e.credit_delta, 'before', e.balance_before, 'after', e.balance_after,
      'idempotency', e.idempotency_key, 'actor', coalesce(e.actor, 'System'), 'reason', e.note,
      'policy', CASE WHEN e.event_type IN ('referral_reward') THEN (SELECT 'Referral programme ' || rp.name || ' (give ' || rp.referred_credits || ', get ' || rp.referrer_credits || ')' FROM referral_programs rp ORDER BY rp.created_at DESC LIMIT 1) END) END,
    'related', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.entry_id, 'kind', x.kind, 'txn', x.txn_ref,
        'event_label', st_ledger_event_label(x.event_type), 'at', x.at, 'currency', x.currency,
        'gross', x.gross_cents, 'refund', x.refund_cents, 'credits', x.credit_delta, 'status', x.status) ORDER BY x.at, x.entry_id)
      FROM st_ledger_events() x WHERE x.reference = e.reference AND x.entry_id <> e.entry_id), '[]'::jsonb),
    'workspace_balance', (SELECT jsonb_object_agg(bucket, n) FROM (SELECT bucket::text, sum(delta) AS n FROM credit_ledger WHERE workspace_id = e.workspace_id GROUP BY 1) b),
    'reconciliation', coalesce((SELECT jsonb_agg(jsonb_build_object('title', a.title, 'status', a.status, 'severity', a.severity,
        'at', a.created_at, 'resolved_at', a.resolved_at, 'note', a.resolution_note) ORDER BY a.created_at DESC)
      FROM revenue_alerts a WHERE (e.sale_id IS NOT NULL AND a.sale_id = e.sale_id) OR a.target_ref IN (e.txn_ref, e.reference)), '[]'::jsonb),
    'audit', coalesce((SELECT jsonb_agg(jsonb_build_object('at', a.occurred_at, 'action', a.action, 'reason', a.reason,
        'by', (SELECT u.name FROM "user" u WHERE u.id = a.actor_user_id)) ORDER BY a.seq)
      FROM revenue_admin_actions a WHERE (e.sale_id IS NOT NULL AND a.sale_id = e.sale_id) OR a.target_ref IN (e.txn_ref, e.reference)), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Daily Financial Closing for one UTC day (the reporting time zone until a business time zone is
-- set): money in by currency, credits sold and used, services executed and what is still open.
CREATE OR REPLACE FUNCTION st_admin_ledger_closing(p_day date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d0 timestamptz := p_day::timestamp AT TIME ZONE 'UTC';
  d1 timestamptz := (p_day + 1)::timestamp AT TIME ZONE 'UTC';
  out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_closing');
  WITH e AS MATERIALIZED (SELECT * FROM st_ledger_events() x WHERE x.at >= d0 AND x.at < d1)
  SELECT jsonb_build_object(
    'day', p_day, 'timezone', 'UTC',
    'closed', d1 <= now(),
    'received', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', currency, 'gross', g, 'count', n) ORDER BY g DESC)
      FROM (SELECT currency, sum(gross_cents) AS g, count(*) AS n FROM e
            WHERE kind = 'sale' AND event_type NOT IN ('payment_failure', 'payment_pending') GROUP BY 1) q), '[]'::jsonb),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', currency, 'amount', a, 'count', n))
      FROM (SELECT currency, sum(refund_cents) AS a, count(*) AS n FROM e
            WHERE kind IN ('refund', 'dispute') AND refund_cents > 0 AND (kind = 'dispute' OR status = 'succeeded') GROUP BY 1) q), '[]'::jsonb),
    'usd_received', (SELECT sum((SELECT u.usd_cents FROM st_usd_equiv(gross_cents, currency, at, charge_cents, settled_cents, settle_currency) u))
      FROM e WHERE kind = 'sale' AND event_type NOT IN ('payment_failure', 'payment_pending')),
    'payments', (SELECT count(*) FROM e WHERE kind = 'sale' AND event_type NOT IN ('payment_failure', 'payment_pending')),
    'failed', (SELECT count(*) FROM e WHERE event_type = 'payment_failure'),
    'credits_sold', (SELECT coalesce(sum(credit_delta), 0) FROM e WHERE kind = 'credit' AND event_type = 'credit_purchase'),
    'credits_used', (SELECT coalesce(-sum(credit_delta), 0) FROM e WHERE kind = 'credit' AND event_type IN ('credit_redemption', 'credit_refund')),
    'credits_promotional', (SELECT coalesce(sum(credit_delta), 0) FROM e WHERE kind = 'credit' AND event_type IN ('promotional_credit_grant', 'referral_reward') AND credit_delta > 0),
    'services', (SELECT count(*) FROM e WHERE kind = 'usage'),
    'by_service', coalesce((SELECT jsonb_agg(jsonb_build_object('service', st_ledger_service_label(service), 'count', n) ORDER BY n DESC)
      FROM (SELECT service, count(*) AS n FROM e WHERE kind IN ('sale', 'usage') AND event_type NOT IN ('payment_failure', 'payment_pending') GROUP BY 1) q), '[]'::jsonb),
    'open_exceptions', (SELECT count(*) FROM revenue_alerts WHERE status IN ('open', 'acknowledged')),
    'open_exceptions_today', (SELECT count(*) FROM revenue_alerts WHERE status IN ('open', 'acknowledged') AND created_at >= d0 AND created_at < d1),
    'pending_payments', (SELECT count(*) FROM e WHERE event_type = 'payment_pending'),
    'last_reconciliation', (SELECT jsonb_build_object('at', finished_at, 'exceptions', exceptions)
      FROM revenue_reconciliation_runs WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Profitability for a period, per service, currency and country. Cash is per original currency;
-- costs are founder-entered estimates (or verified vendor invoices) in USD and shown apart.
CREATE OR REPLACE FUNCTION st_admin_ledger_profit(p_from timestamptz, p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_profit');
  WITH
  e AS MATERIALIZED (SELECT x.*, (SELECT u.usd_cents FROM st_usd_equiv(CASE WHEN x.kind = 'sale' THEN x.gross_cents ELSE x.refund_cents END,
        x.currency, x.at, x.charge_cents, x.settled_cents, x.settle_currency) u) AS usd,
      (SELECT u.usd_cents FROM st_usd_equiv(coalesce(x.fee_cents, 0), coalesce(x.settle_currency, x.currency), x.at) u) AS fee_usd
    FROM st_ledger_events() x WHERE x.at >= p_from AND x.at < p_to
      AND ((x.kind = 'sale' AND x.event_type NOT IN ('payment_failure', 'payment_pending')) OR (x.kind IN ('refund', 'dispute') AND x.refund_cents > 0 AND (x.kind = 'dispute' OR x.status = 'succeeded')) OR x.kind = 'usage')),
  u AS (SELECT e.service, c.cost_micros, c.basis FROM e
    JOIN LATERAL (SELECT * FROM st_ledger_unit_cost(e.service, e.at,
      (SELECT df.page_count FROM signing_requests r JOIN document_files df ON df.id = r.source_file_id WHERE r.id = e.request_id))) c ON true
    WHERE e.kind = 'usage'),
  svc AS (SELECT s.service FROM (SELECT DISTINCT service FROM e WHERE service IS NOT NULL) s)
  SELECT jsonb_build_object(
    'by_currency', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', currency,
        'gross', sum_g, 'refunds', sum_r, 'net_sales', sum_g - sum_r, 'usd_gross', ug, 'usd_refunds', ur) ORDER BY sum_g DESC)
      FROM (SELECT currency,
              coalesce(sum(gross_cents) FILTER (WHERE kind = 'sale'), 0) AS sum_g,
              coalesce(sum(refund_cents) FILTER (WHERE kind IN ('refund', 'dispute')), 0) AS sum_r,
              sum(usd) FILTER (WHERE kind = 'sale') AS ug,
              sum(usd) FILTER (WHERE kind IN ('refund', 'dispute')) AS ur
            FROM e WHERE kind <> 'usage' GROUP BY currency) q), '[]'::jsonb),
    -- What reached the Stripe balance, in the settlement currency: settled amount less Stripe
    -- fees less refunds (refunds converted at the charge's own settlement ratio).
    'settlement', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', cur, 'settled', g, 'fees', f, 'refunds', r,
        'net_cash', g - f - r, 'unknown', unknown) ORDER BY g DESC)
      FROM (SELECT coalesce(settle_currency, currency) AS cur,
              coalesce(sum(coalesce(settled_cents, gross_cents)) FILTER (WHERE kind = 'sale'), 0) AS g,
              coalesce(sum(fee_cents) FILTER (WHERE kind = 'sale'), 0) AS f,
              coalesce(sum(CASE WHEN settled_cents IS NOT NULL AND charge_cents > 0 THEN round(refund_cents::numeric * settled_cents / charge_cents) ELSE refund_cents END)
                FILTER (WHERE kind IN ('refund', 'dispute')), 0)::bigint AS r,
              count(*) FILTER (WHERE kind = 'sale' AND NOT fee_known AND gross_cents > 0) AS unknown
            FROM e WHERE kind <> 'usage' GROUP BY 1) q), '[]'::jsonb),
    'by_service', coalesce((SELECT jsonb_agg(jsonb_build_object('service', s.service, 'label', st_ledger_service_label(s.service),
        'usd_gross', (SELECT sum(usd) FROM e WHERE kind = 'sale' AND e.service = s.service),
        'usd_refunds', (SELECT sum(usd) FROM e WHERE kind IN ('refund', 'dispute') AND e.service = s.service),
        'usd_fees', (SELECT sum(fee_usd) FROM e WHERE kind = 'sale' AND e.service = s.service),
        'operations', (SELECT count(*) FROM e WHERE kind = 'usage' AND e.service = s.service),
        'cost_micros', (SELECT sum(cost_micros) FROM u WHERE u.service = s.service),
        'cost_basis', (SELECT CASE WHEN count(*) = 0 THEN NULL WHEN bool_and(basis = 'vendor_invoice') THEN 'vendor_invoice' ELSE 'estimate' END FROM u WHERE u.service = s.service))
        ORDER BY s.service) FROM svc s), '[]'::jsonb),
    'by_country', coalesce((SELECT jsonb_agg(jsonb_build_object('country', country, 'usd_gross', g, 'payments', n) ORDER BY g DESC NULLS LAST)
      FROM (SELECT coalesce(country, '—') AS country, sum(usd) AS g, count(*) AS n FROM e WHERE kind = 'sale' GROUP BY 1) q), '[]'::jsonb),
    'usd_missing', (SELECT count(*) FROM e WHERE kind <> 'usage' AND usd IS NULL),
    'cost_estimates', coalesce((SELECT jsonb_agg(jsonb_build_object('service', service, 'unit', unit, 'micros', cost_micros, 'basis', basis,
        'effective_from', effective_from, 'note', note, 'by', (SELECT u.name FROM "user" u WHERE u.id = c.created_by), 'at', created_at) ORDER BY created_at DESC)
      FROM service_cost_estimates c), '[]'::jsonb),
    'prepaid', (SELECT jsonb_object_agg(bucket, n) FROM (SELECT bucket::text, sum(delta) AS n FROM credit_ledger GROUP BY 1) b),
    'payouts', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', currency, 'amount', a, 'count', n))
      FROM (SELECT currency, sum(amount_cents) AS a, count(*) AS n FROM stripe_payouts
            WHERE status = 'paid' AND arrival_date >= p_from AND arrival_date < p_to GROUP BY 1) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Reconciliation tab: each purchase's match status in the period, the exception queue, payouts.
-- Matched: paid, a Stripe charge recorded with the same amount and currency, and (for credit
-- packs) the credits granted. Pending: payment not final yet, or paid within the last 15 minutes
-- and not yet matched. Exception: an open alert names it, or a check fails. Resolved: an alert on
-- it was resolved.
CREATE OR REPLACE FUNCTION st_admin_ledger_recon(
  p_from timestamptz, p_to timestamptz, p_status text, p_limit int, p_offset int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_reconciliation');
  WITH
  s AS (SELECT x.*, p.kind AS pkind, p.credits AS pcredits FROM st_rev_sales() x LEFT JOIN payments p ON p.id = x.id
        WHERE x.created_at >= p_from AND x.created_at < p_to AND x.status NOT IN ('expired')),
  m AS (
    SELECT s.*,
      (SELECT sum(c.amount_cents) FROM payment_charges c WHERE (c.payment_id = s.id OR c.studio_purchase_id = s.id) AND c.status = 'succeeded') AS charged,
      (SELECT max(upper(c.currency)) FROM payment_charges c WHERE (c.payment_id = s.id OR c.studio_purchase_id = s.id) AND c.status = 'succeeded') AS charged_cur,
      (SELECT coalesce(sum(l.delta), 0) FROM credit_ledger l WHERE l.payment_id = s.id AND l.entry_type = 'purchase') AS granted,
      EXISTS (SELECT 1 FROM revenue_alerts a WHERE a.sale_id = s.id AND a.status IN ('open', 'acknowledged')) AS open_alert,
      EXISTS (SELECT 1 FROM revenue_alerts a WHERE a.sale_id = s.id AND a.status IN ('resolved', 'dismissed')) AS resolved_alert
    FROM s),
  st AS (
    SELECT m.*,
      CASE
        WHEN m.open_alert THEN 'exception'
        WHEN NOT m.paid THEN CASE WHEN m.status = 'failed' THEN 'matched' ELSE 'pending' END
        WHEN m.amount_cents = 0 THEN 'matched'
        WHEN m.charged IS NULL THEN CASE WHEN m.occurred_at > now() - interval '1 day' THEN 'pending' ELSE 'exception' END
        WHEN m.charged <> m.amount_cents OR m.charged_cur <> m.currency THEN 'exception'
        WHEN m.pkind = 'credits' AND m.granted < m.pcredits THEN CASE WHEN m.occurred_at > now() - interval '15 minutes' THEN 'pending' ELSE 'exception' END
        WHEN m.resolved_alert THEN 'resolved'
        ELSE 'matched' END AS recon,
      concat_ws('; ',
        CASE WHEN m.paid AND m.amount_cents > 0 AND m.charged IS NULL THEN 'No Stripe charge recorded yet' END,
        CASE WHEN m.charged IS NOT NULL AND m.charged <> m.amount_cents THEN 'Charged amount differs' END,
        CASE WHEN m.charged_cur IS NOT NULL AND m.charged_cur <> m.currency THEN 'Currency mismatch' END,
        CASE WHEN m.paid AND m.pkind = 'credits' AND m.granted < m.pcredits THEN 'Credits not granted' END,
        CASE WHEN m.pkind = 'credits' AND m.granted > m.pcredits THEN 'More credits granted than bought' END,
        CASE WHEN m.open_alert THEN 'Open exception' END) AS why
    FROM m)
  SELECT jsonb_build_object(
    'summary', (SELECT jsonb_build_object(
        'matched', count(*) FILTER (WHERE recon = 'matched'), 'pending', count(*) FILTER (WHERE recon = 'pending'),
        'exception', count(*) FILTER (WHERE recon = 'exception'), 'resolved', count(*) FILTER (WHERE recon = 'resolved')) FROM st),
    'total', (SELECT count(*) FROM st WHERE coalesce(p_status, '') = '' OR recon = p_status),
    'rows', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('id', 'sale:' || st.id, 'txn', st_rev_txn_ref(st.id), 'at', st.occurred_at, 'product', st.product,
        'currency', st.currency, 'amount', st.amount_cents, 'charged', st.charged, 'credits_bought', CASE WHEN st.pkind = 'credits' THEN st.pcredits END,
        'credits_granted', CASE WHEN st.pkind = 'credits' THEN st.granted END, 'status', st.status, 'recon', st.recon, 'why', nullif(st.why, '')) AS x
      FROM st WHERE coalesce(p_status, '') = '' OR st.recon = p_status
      ORDER BY (st.recon = 'exception') DESC, st.occurred_at DESC
      LIMIT least(greatest(coalesce(p_limit, 25), 1), 100) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb),
    'queue', coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'severity', a.severity, 'title', a.title,
        'detail', a.detail, 'status', a.status, 'ref', a.target_ref, 'sale', CASE WHEN a.sale_id IS NOT NULL THEN 'sale:' || a.sale_id END,
        'at', a.created_at) ORDER BY (a.severity = 'critical') DESC, a.created_at DESC)
      FROM revenue_alerts a WHERE a.status IN ('open', 'acknowledged')), '[]'::jsonb),
    'payouts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'amount', p.amount_cents, 'currency', p.currency,
        'status', p.status, 'arrival', p.arrival_date, 'method', p.method, 'failure', p.failure_code) ORDER BY p.arrival_date DESC NULLS LAST)
      FROM (SELECT * FROM stripe_payouts WHERE stripe_created_at >= p_from - interval '7 days' AND stripe_created_at < p_to ORDER BY stripe_created_at DESC LIMIT 50) p), '[]'::jsonb),
    'net_settled', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', cur, 'net', n))
      FROM (SELECT upper(coalesce(settlement_currency, currency)) AS cur, sum(net_cents) AS n FROM payment_charges
            WHERE status = 'succeeded' AND charged_at >= p_from AND charged_at < p_to AND net_cents IS NOT NULL GROUP BY 1) q), '[]'::jsonb),
    'last_run', (SELECT jsonb_build_object('at', finished_at, 'checked', checked, 'exceptions', exceptions, 'details', details)
      FROM revenue_reconciliation_runs ORDER BY started_at DESC LIMIT 1)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint

-- Settings: cost estimates (append-only, revenue.manage, logged in the tamper-evident action log)
CREATE OR REPLACE FUNCTION st_admin_ledger_add_cost(
  p_service text, p_unit text, p_micros bigint, p_basis text, p_from timestamptz, p_note text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE nid uuid;
BEGIN
  PERFORM st_admin_require_perm('revenue.manage', 'ledger_costs');
  IF p_service NOT IN ('signature_request', 'self_signing', 'signature_studio', 'api') THEN
    RAISE EXCEPTION 'unknown service' USING ERRCODE = '22023';
  END IF;
  IF length(btrim(coalesce(p_note, ''))) < 5 THEN RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023'; END IF;
  INSERT INTO service_cost_estimates (service, unit, cost_micros, basis, effective_from, note, created_by)
  VALUES (p_service, p_unit, p_micros, p_basis, coalesce(p_from, now()), btrim(p_note), st_current_user())
  RETURNING id INTO nid;
  INSERT INTO revenue_admin_actions (action, target_ref, amount_cents, currency, reason, details, actor_user_id)
  VALUES ('cost_estimate', 'COST-' || p_service, NULL, 'USD', btrim(p_note),
    jsonb_build_object('service', p_service, 'unit', p_unit, 'micros', p_micros, 'basis', p_basis, 'from', coalesce(p_from, now())), st_current_user());
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.ledger_cost_estimate', 'ledger', p_service, jsonb_build_object('micros', p_micros, 'basis', p_basis));
  RETURN nid;
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION st_admin_ledger_settings() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_settings');
  RETURN jsonb_build_object(
    'thresholds', (SELECT value FROM app_config WHERE key = 'ledger.alert_thresholds'),
    'costs', coalesce((SELECT jsonb_agg(jsonb_build_object('service', service, 'unit', unit, 'micros', cost_micros, 'basis', basis,
        'effective_from', effective_from, 'note', note, 'by', (SELECT u.name FROM "user" u WHERE u.id = c.created_by), 'at', created_at) ORDER BY created_at DESC)
      FROM service_cost_estimates c), '[]'::jsonb),
    'can_manage', st_admin_has('revenue.manage'));
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION st_admin_ledger_set_thresholds(p_value jsonb, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE clean jsonb := '{}'::jsonb; k text;
BEGIN
  PERFORM st_admin_require_perm('revenue.manage', 'ledger_thresholds');
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023'; END IF;
  FOREACH k IN ARRAY ARRAY['large_purchase_usd', 'daily_volume_multiple', 'repeated_failures', 'refund_rate_pct',
                           'promo_credits_per_day', 'adjustment_credits', 'unit_cost_usd'] LOOP
    IF jsonb_typeof(p_value->k) = 'number' AND (p_value->>k)::numeric >= 0 THEN
      clean := clean || jsonb_build_object(k, (p_value->>k)::numeric);
    END IF;
  END LOOP;
  clean := clean || jsonb_build_object('negative_margin', coalesce((p_value->>'negative_margin')::boolean, true));
  UPDATE app_config SET value = (SELECT value FROM app_config WHERE key = 'ledger.alert_thresholds') || clean, updated_at = now()
  WHERE key = 'ledger.alert_thresholds';
  INSERT INTO revenue_admin_actions (action, target_ref, reason, details, actor_user_id)
  VALUES ('alert_thresholds', 'LEDGER-ALERTS', btrim(p_reason), clean, st_current_user());
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.ledger_thresholds', 'ledger', 'alert_thresholds', clean);
END $$;
--> statement-breakpoint

-- Saved filter views: each staff member's own.
CREATE OR REPLACE FUNCTION st_admin_ledger_views(p_op text, p_name text, p_params jsonb, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'ledger_views');
  IF p_op = 'save' THEN
    INSERT INTO ledger_saved_views (owner_user_id, name, params) VALUES (st_current_user(), btrim(p_name), coalesce(p_params, '{}'::jsonb))
    ON CONFLICT (owner_user_id, lower(name)) DO UPDATE SET params = excluded.params, created_at = now();
  ELSIF p_op = 'delete' THEN
    DELETE FROM ledger_saved_views WHERE id = p_id AND owner_user_id = st_current_user();
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'params', params) ORDER BY lower(name))
    FROM ledger_saved_views WHERE owner_user_id = st_current_user()), '[]'::jsonb);
END $$;
--> statement-breakpoint

-- Payouts from verified Stripe webhook events (billing system only).
CREATE OR REPLACE FUNCTION st_record_payout(p jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_billing_system() THEN RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501'; END IF;
  INSERT INTO stripe_payouts (id, amount_cents, currency, status, method, automatic, arrival_date, failure_code,
    balance_transaction_id, livemode, stripe_created_at)
  VALUES (p->>'id', (p->>'amount')::int, upper(p->>'currency'), p->>'status', p->>'method', coalesce((p->>'automatic')::boolean, true),
    (p->>'arrival_date')::timestamptz, p->>'failure_code', p->>'balance_transaction', coalesce((p->>'livemode')::boolean, false),
    (p->>'created')::timestamptz)
  ON CONFLICT (id) DO UPDATE SET amount_cents = excluded.amount_cents, status = excluded.status, method = excluded.method,
    arrival_date = excluded.arrival_date, failure_code = excluded.failure_code,
    balance_transaction_id = coalesce(excluded.balance_transaction_id, stripe_payouts.balance_transaction_id), updated_at = now();
END $$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Ledger checks, run with every reconciliation (daily job and "Reconcile now"). Each raises one
-- de-duplicated alert in the same queue as the Transactions & Revenue checks.
CREATE OR REPLACE FUNCTION st_ledger_checks() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t jsonb := coalesce((SELECT value FROM app_config WHERE key = 'ledger.alert_thresholds'), '{}'::jsonb);
  n int;
BEGIN
  IF NOT (st_is_billing_system() OR (st_is_platform_admin() AND st_admin_has('revenue.view'))) THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  CREATE TEMP TABLE _lc (kind text, severity text, title text, detail text, sale_id uuid, ref text, key text) ON COMMIT DROP;

  -- Duplicate credits: more than one purchase grant for one payment.
  INSERT INTO _lc SELECT 'reconciliation', 'critical', st_rev_txn_ref(l.payment_id) || ': credits granted more than once',
    format('%s purchase grants (%s credits) for one payment.', count(*), sum(l.delta)), l.payment_id, st_rev_txn_ref(l.payment_id), 'dup_grant:' || l.payment_id
  FROM credit_ledger l WHERE l.entry_type = 'purchase' AND l.payment_id IS NOT NULL GROUP BY l.payment_id HAVING count(*) > 1;

  -- Missing service charge: a non-test request was sent with no credit, payment or complimentary status.
  INSERT INTO _lc SELECT 'reconciliation', 'warning', 'REQ-' || upper(left(md5(r.id::text), 8)) || ': sent without a charge',
    'The request was sent but no credit was used and no payment recorded, and the workspace is not complimentary.', NULL,
    'REQ-' || upper(left(md5(r.id::text), 8)), 'no_charge_send:' || r.id
  FROM signing_requests r
  WHERE NOT r.is_test AND r.sent_at IS NOT NULL AND r.sent_at > now() - interval '90 days'
    AND NOT EXISTS (SELECT 1 FROM credit_holds h WHERE h.request_id = r.id)
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.request_id = r.id AND p.status IN ('paid', 'partially_refunded', 'refunded', 'disputed'))
    AND NOT (r.workspace_id::text IN (SELECT jsonb_array_elements_text(coalesce((SELECT value FROM app_config WHERE key = 'billing.complimentary_workspaces'), '[]'::jsonb))));

  -- Failed but charged: the request never went out, but its credit is still spent.
  INSERT INTO _lc SELECT 'reconciliation', 'warning', 'REQ-' || upper(left(md5(r.id::text), 8)) || ': credit used but request never sent',
    format('Request is %s with no send time; its credit is %s.', r.status, h.status), NULL,
    'REQ-' || upper(left(md5(r.id::text), 8)), 'charged_unsent:' || r.id
  FROM signing_requests r JOIN credit_holds h ON h.request_id = r.id
  WHERE r.sent_at IS NULL AND h.status IN ('consumed', 'reserved') AND r.status IN ('cancelled', 'expired', 'declined', 'finalization_failed')
    AND h.updated_at < now() - interval '1 hour';

  -- Double charges: two paid payments for the same request.
  INSERT INTO _lc SELECT 'reconciliation', 'critical', 'REQ-' || upper(left(md5(p.request_id::text), 8)) || ': paid more than once',
    format('%s paid payments for one request.', count(*)), min(p.id::text)::uuid, 'REQ-' || upper(left(md5(p.request_id::text), 8)), 'double_charge:' || p.request_id
  FROM payments p WHERE p.request_id IS NOT NULL AND p.status IN ('paid', 'partially_refunded', 'disputed') GROUP BY p.request_id HAVING count(*) > 1;

  -- Unmatched refunds: Stripe refunds linked to no purchase.
  INSERT INTO _lc SELECT 'reconciliation', 'warning', 'Refund ' || coalesce(r.stripe_refund_id, r.id::text) || ' matches no purchase',
    format('%s %s refunded on charge %s.', r.amount_cents, r.currency, coalesce(r.charge_id, 'unknown')), NULL, r.stripe_refund_id, 'orphan_refund:' || r.id
  FROM payment_refunds r WHERE r.payment_id IS NULL AND r.studio_purchase_id IS NULL;

  -- Incorrect balances: reserved holds disagree with the ledger's net reservations.
  INSERT INTO _lc SELECT 'reconciliation', 'critical', st_rev_org_ref(q.workspace_id) || ': credit holds disagree with the ledger',
    format('%s credit(s) held, but the ledger nets %s reservations.', q.held, q.net), NULL, st_rev_org_ref(q.workspace_id), 'holds:' || q.workspace_id
  FROM (SELECT h.workspace_id, count(*) FILTER (WHERE h.status IN ('reserved', 'consumed')) AS held,
          (SELECT coalesce(-sum(l.delta), 0) FROM credit_ledger l WHERE l.workspace_id = h.workspace_id AND l.entry_type IN ('reserve', 'restore')) AS net
        FROM credit_holds h GROUP BY h.workspace_id) q WHERE q.held <> q.net;

  -- Failed payouts.
  INSERT INTO _lc SELECT 'reconciliation', 'critical', 'Stripe payout ' || p.id || ' failed',
    format('%s %s, %s.', p.amount_cents, p.currency, coalesce(p.failure_code, 'no reason given')), NULL, p.id, 'payout_failed:' || p.id
  FROM stripe_payouts p WHERE p.status = 'failed';

  -- Threshold: large purchases in the last day.
  INSERT INTO _lc SELECT 'threshold', 'info', st_rev_txn_ref(s.id) || ': large purchase',
    format('%s %s, above the %s USD threshold.', s.amount_cents, s.currency, t->>'large_purchase_usd'), s.id, st_rev_txn_ref(s.id), 'large:' || s.id
  FROM st_rev_sales() s
  WHERE s.paid AND s.occurred_at > now() - interval '1 day' AND t ? 'large_purchase_usd'
    AND (SELECT u.usd_cents FROM st_usd_equiv(s.amount_cents, s.currency, s.occurred_at) u) > (t->>'large_purchase_usd')::numeric * 100;

  -- Threshold: unusual transaction volume (last 24h vs the 14-day daily average).
  INSERT INTO _lc SELECT 'threshold', 'info', v.n || ' payments in the last 24 hours',
    format('About %sx the usual daily volume (%s a day).', round(v.n / greatest(v.avg14, 1), 1), round(v.avg14, 1)), NULL, NULL, 'volume:' || to_char(now(), 'YYYY-MM-DD')
  FROM (SELECT (SELECT count(*) FROM st_rev_sales() WHERE paid AND occurred_at > now() - interval '1 day') AS n,
               (SELECT count(*) / 14.0 FROM st_rev_sales() WHERE paid AND occurred_at > now() - interval '15 days' AND occurred_at <= now() - interval '1 day') AS avg14) v
  WHERE t ? 'daily_volume_multiple' AND v.n >= 10 AND v.n > (t->>'daily_volume_multiple')::numeric * greatest(v.avg14, 1);

  -- Threshold: repeated payment failures for one workspace or person in a day.
  INSERT INTO _lc SELECT 'threshold', 'warning', coalesce(st_rev_org_ref(f.workspace_id), st_rev_user_ref(f.owner_user_id)) || ': repeated payment failures',
    format('%s failed payments in the last 24 hours.', f.n), NULL, coalesce(st_rev_org_ref(f.workspace_id), st_rev_user_ref(f.owner_user_id)),
    'repeat_fail:' || coalesce(f.workspace_id::text, f.owner_user_id) || ':' || to_char(now(), 'YYYY-MM-DD')
  FROM (SELECT workspace_id, owner_user_id, count(*) AS n FROM st_rev_sales() WHERE status = 'failed' AND created_at > now() - interval '1 day' GROUP BY 1, 2) f
  WHERE t ? 'repeated_failures' AND f.n >= (t->>'repeated_failures')::int;

  -- Threshold: refund rate over the last 30 days.
  INSERT INTO _lc SELECT 'threshold', 'warning', 'Refund rate ' || round(r.rate, 1) || '% over 30 days',
    format('%s refunds against %s paid purchases.', r.refunds, r.paid), NULL, NULL, 'refund_rate:' || to_char(now(), 'IYYY-IW')
  FROM (SELECT (SELECT count(*) FROM st_rev_refunds() WHERE status = 'succeeded' AND at > now() - interval '30 days') AS refunds,
               (SELECT count(*) FROM st_rev_sales() WHERE paid AND occurred_at > now() - interval '30 days') AS paid,
               100.0 * (SELECT count(*) FROM st_rev_refunds() WHERE status = 'succeeded' AND at > now() - interval '30 days')
                 / greatest((SELECT count(*) FROM st_rev_sales() WHERE paid AND occurred_at > now() - interval '30 days'), 1) AS rate) r
  WHERE t ? 'refund_rate_pct' AND r.paid >= 10 AND r.rate > (t->>'refund_rate_pct')::numeric;

  -- Threshold: suspicious promotional / referral credits to one workspace in a day.
  INSERT INTO _lc SELECT 'threshold', 'warning', st_rev_org_ref(l.workspace_id) || ': many promotional credits',
    format('%s promotional or referral credits in the last 24 hours.', sum(l.delta)), NULL, st_rev_org_ref(l.workspace_id),
    'promo:' || l.workspace_id || ':' || to_char(now(), 'YYYY-MM-DD')
  FROM credit_ledger l WHERE l.entry_type IN ('promotional', 'referral_welcome', 'referral_reward') AND l.delta > 0 AND l.created_at > now() - interval '1 day'
  GROUP BY l.workspace_id HAVING t ? 'promo_credits_per_day' AND sum(l.delta) > (t->>'promo_credits_per_day')::int;

  -- Threshold: unexpected balance changes (large staff adjustments).
  INSERT INTO _lc SELECT 'threshold', 'warning', 'LED-' || l.seq || ': large credit adjustment',
    format('%s credits by staff: %s', l.delta, coalesce(l.note, 'no note')), NULL, 'LED-' || l.seq, 'adjust:' || l.seq
  FROM credit_ledger l WHERE l.entry_type IN ('admin_adjustment', 'referral_adjustment') AND l.created_at > now() - interval '1 day'
    AND t ? 'adjustment_credits' AND abs(l.delta) > (t->>'adjustment_credits')::int;

  -- Threshold: unit cost estimate above the limit, and negative-margin operations (cost > price).
  INSERT INTO _lc SELECT 'threshold', 'warning', 'High processing cost: ' || st_ledger_service_label(c.service),
    format('%s US$ per %s, above the %s US$ threshold.', round(c.cost_micros / 1e6, 4), c.unit, t->>'unit_cost_usd'), NULL, 'COST-' || c.service,
    'unit_cost:' || c.id
  FROM service_cost_estimates c WHERE t ? 'unit_cost_usd' AND c.cost_micros > (t->>'unit_cost_usd')::numeric * 1e6
    AND c.created_at > now() - interval '1 day';
  INSERT INTO _lc SELECT 'threshold', 'warning', st_rev_txn_ref(s.id) || ': negative margin',
    format('Paid %s US cents; estimated cost %s US cents.', u.usd_cents, round(c.cost_micros / 1e4)), s.id, st_rev_txn_ref(s.id), 'margin:' || s.id
  FROM st_rev_sales() s JOIN payments p ON p.id = s.id AND p.request_id IS NOT NULL
  JOIN LATERAL (SELECT * FROM st_usd_equiv(s.amount_cents, s.currency, s.occurred_at)) u ON true
  JOIN LATERAL (SELECT * FROM st_ledger_unit_cost(CASE WHEN p.price_code = 'self_sign' THEN 'self_signing' ELSE 'signature_request' END, s.occurred_at, NULL)) c ON true
  WHERE coalesce((t->>'negative_margin')::boolean, true) AND s.paid AND s.occurred_at > now() - interval '1 day'
    AND u.usd_cents IS NOT NULL AND c.cost_micros / 1e4 > u.usd_cents;

  SELECT count(*) INTO n FROM _lc;
  INSERT INTO revenue_alerts (kind, severity, title, detail, sale_id, target_ref, dedupe_key, created_by)
  SELECT kind, severity, title, detail, sale_id, ref, key, NULL FROM _lc
  ON CONFLICT (dedupe_key) DO NOTHING;
  DROP TABLE _lc;
  RETURN n;
END $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION st_ledger_events(), st_usd_equiv(bigint, text, timestamptz, bigint, bigint, text),
  st_ledger_unit_cost(text, timestamptz, int) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_admin_ledger(text, timestamptz, timestamptz, jsonb, text, int, int),
  st_admin_ledger_entry(text), st_admin_ledger_closing(date), st_admin_ledger_profit(timestamptz, timestamptz),
  st_admin_ledger_recon(timestamptz, timestamptz, text, int, int),
  st_admin_ledger_add_cost(text, text, bigint, text, timestamptz, text), st_admin_ledger_settings(),
  st_admin_ledger_set_thresholds(jsonb, text), st_admin_ledger_views(text, text, jsonb, uuid),
  st_record_payout(jsonb), st_ledger_checks() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_admin_ledger(text, timestamptz, timestamptz, jsonb, text, int, int),
  st_admin_ledger_entry(text), st_admin_ledger_closing(date), st_admin_ledger_profit(timestamptz, timestamptz),
  st_admin_ledger_recon(timestamptz, timestamptz, text, int, int),
  st_admin_ledger_add_cost(text, text, bigint, text, timestamptz, text), st_admin_ledger_settings(),
  st_admin_ledger_set_thresholds(jsonb, text), st_admin_ledger_views(text, text, jsonb, uuid),
  st_record_payout(jsonb), st_ledger_checks() TO st_app;
