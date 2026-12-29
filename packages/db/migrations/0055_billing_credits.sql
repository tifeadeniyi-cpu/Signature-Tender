-- Billing & Credits redesign (staging first).
--
-- Universal Document Credits become purchasable at a published rate (USD: 10 credits = $0.10).
-- Signing credits in credit_ledger are untouched: they keep their own balance, price and rules.
-- Nothing here changes an existing payment, invoice, balance or subscription.
ALTER TYPE "payment_kind" ADD VALUE IF NOT EXISTS 'document_credits';
--> statement-breakpoint
-- The rate a Document Credit is sold at, per currency. One published version per currency; a new
-- version replaces it from the moment it is published. Earlier payments keep the version they used.
CREATE TABLE "credit_rate_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"currency" text NOT NULL,
	"per_100_minor" integer NOT NULL,
	"min_credits" integer DEFAULT 100 NOT NULL,
	"max_credits" integer DEFAULT 100000 NOT NULL,
	"packages" integer[] DEFAULT '{100,250,500,1000,2500,5000,10000}'::integer[] NOT NULL,
	"allow_custom" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" text REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" text REFERENCES "user"("id") ON DELETE set null,
	"published_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	CONSTRAINT "credit_rate_status" CHECK ("status" in ('draft', 'published', 'retired')),
	CONSTRAINT "credit_rate_currency" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "credit_rate_amount" CHECK ("per_100_minor" > 0),
	CONSTRAINT "credit_rate_bounds" CHECK ("min_credits" >= 1 AND "max_credits" >= "min_credits")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "credit_rate_published_uq" ON "credit_rate_versions" ("currency") WHERE "status" = 'published';
--> statement-breakpoint
-- The approved U.S. reference rate: 100 credits = 100 cents.
INSERT INTO "credit_rate_versions" ("currency", "per_100_minor", "status", "note", "published_at")
VALUES ('USD', 100, 'published', 'Approved reference rate: 10 Document Credits = $0.10 USD.', now());
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "document_credits" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "credit_rate_version_id" uuid REFERENCES "credit_rate_versions"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "return_path" text;
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_document_credits_nonneg" CHECK ("document_credits" >= 0);
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "user_id" text REFERENCES "user"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "service" text;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "payment_id" uuid REFERENCES "payments"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "hold_id" uuid;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "period_end" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "document_credit_ledger_payment_idx" ON "document_credit_ledger" ("payment_id");
--> statement-breakpoint
CREATE INDEX "document_credit_ledger_user_idx" ON "document_credit_ledger" ("workspace_id", "user_id", "created_at");
--> statement-breakpoint
-- Credits set aside for one operation: reserved, then consumed (a redemption is written) or released.
CREATE TABLE "document_credit_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE restrict,
	"user_id" text REFERENCES "user"("id") ON DELETE set null,
	"service" text NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"amount" integer NOT NULL,
	"plan" jsonb NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "document_credit_holds_status" CHECK ("status" in ('reserved', 'consumed', 'released')),
	CONSTRAINT "document_credit_holds_amount" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "document_credit_holds_idem_uq" ON "document_credit_holds" ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "document_credit_holds_ws_idx" ON "document_credit_holds" ("workspace_id", "status");
--> statement-breakpoint
CREATE INDEX "document_credit_holds_user_idx" ON "document_credit_holds" ("workspace_id", "user_id", "created_at");
--> statement-breakpoint
-- A member's spending limit against the organization's one balance. Never a separate balance.
CREATE TABLE "credit_allocations" (
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"alloc_type" text NOT NULL,
	"limit_credits" integer,
	"period_start" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text REFERENCES "user"("id") ON DELETE set null,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_allocations_pk" PRIMARY KEY ("workspace_id", "user_id"),
	CONSTRAINT "credit_allocations_type" CHECK ("alloc_type" in ('fixed', 'monthly', 'shared', 'none')),
	CONSTRAINT "credit_allocations_limit" CHECK (
		("alloc_type" in ('fixed', 'monthly') AND "limit_credits" IS NOT NULL AND "limit_credits" >= 0)
		OR ("alloc_type" in ('shared', 'none') AND "limit_credits" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "credit_allocation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"user_id" text REFERENCES "user"("id") ON DELETE set null,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"actor_user_id" text REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "credit_allocation_events_ws_idx" ON "credit_allocation_events" ("workspace_id", "created_at");
--> statement-breakpoint
CREATE TABLE "billing_profiles" (
	"workspace_id" uuid PRIMARY KEY NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"account_type" text,
	"billing_name" text,
	"billing_email" text,
	"address_line1" text,
	"address_line2" text,
	"city" text,
	"region" text,
	"postal_code" text,
	"tax_id" text,
	"receipt_recipients" text[] DEFAULT '{}'::text[] NOT NULL,
	"notify_subscription" boolean DEFAULT true NOT NULL,
	"notify_receipts" boolean DEFAULT true NOT NULL,
	"allocation_mode" text DEFAULT 'caps' NOT NULL,
	"member_default" text DEFAULT 'shared' NOT NULL,
	"updated_by" text REFERENCES "user"("id") ON DELETE set null,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_profiles_type" CHECK ("account_type" IS NULL OR "account_type" in ('individual', 'organization')),
	CONSTRAINT "billing_profiles_mode" CHECK ("allocation_mode" in ('caps', 'reserved')),
	CONSTRAINT "billing_profiles_default" CHECK ("member_default" in ('shared', 'none'))
);
--> statement-breakpoint
GRANT SELECT ON "credit_rate_versions" TO st_app;
--> statement-breakpoint
GRANT INSERT, UPDATE ON "credit_rate_versions" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "document_credit_holds" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "credit_allocations" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "credit_allocation_events" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "billing_profiles" TO st_app;
--> statement-breakpoint
-- Finance viewers (billing.view) read billing data; only billing.manage changes it.
CREATE OR REPLACE FUNCTION st_can_read_billing(ws uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT st_has_permission(ws, 'billing.manage') OR st_has_permission(ws, 'billing.view')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_can_read_billing(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_can_read_billing(uuid) TO st_app;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY credit_rate_versions_select ON "credit_rate_versions" FOR SELECT TO st_app
  USING (status = 'published' OR st_is_platform_admin() OR st_is_billing_system());
--> statement-breakpoint
CREATE POLICY credit_rate_versions_insert ON "credit_rate_versions" FOR INSERT TO st_app
  WITH CHECK (st_is_platform_admin() AND status = 'draft');
--> statement-breakpoint
CREATE POLICY credit_rate_versions_update ON "credit_rate_versions" FOR UPDATE TO st_app
  USING (st_is_platform_admin()) WITH CHECK (st_is_platform_admin());
--> statement-breakpoint
-- Members no longer read the whole organization ledger just because they can send: they see their
-- own entries; billing managers and finance viewers see everything.
DROP POLICY IF EXISTS document_credit_ledger_select ON "document_credit_ledger";
--> statement-breakpoint
CREATE POLICY document_credit_ledger_select ON "document_credit_ledger" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_read_billing(workspace_id) OR user_id = st_current_user());
--> statement-breakpoint
ALTER TABLE "document_credit_holds" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_credit_holds" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_credit_holds_select ON "document_credit_holds" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_read_billing(workspace_id) OR user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY document_credit_holds_system ON "document_credit_holds" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "credit_allocations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "credit_allocations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY credit_allocations_select ON "credit_allocations" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_read_billing(workspace_id) OR user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY credit_allocations_write ON "credit_allocations" FOR ALL TO st_app
  USING (st_has_permission(workspace_id, 'billing.manage'))
  WITH CHECK (st_has_permission(workspace_id, 'billing.manage'));
--> statement-breakpoint
ALTER TABLE "credit_allocation_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "credit_allocation_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY credit_allocation_events_select ON "credit_allocation_events" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_read_billing(workspace_id) OR user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY credit_allocation_events_insert ON "credit_allocation_events" FOR INSERT TO st_app
  WITH CHECK (st_has_permission(workspace_id, 'billing.manage') AND actor_user_id = st_current_user());
--> statement-breakpoint
ALTER TABLE "billing_profiles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_profiles_select ON "billing_profiles" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_read_billing(workspace_id));
--> statement-breakpoint
CREATE POLICY billing_profiles_write ON "billing_profiles" FOR ALL TO st_app
  USING (st_has_permission(workspace_id, 'billing.manage'))
  WITH CHECK (st_has_permission(workspace_id, 'billing.manage'));
--> statement-breakpoint
CREATE POLICY payments_select_finance ON "payments" FOR SELECT TO st_app
  USING (st_has_permission(workspace_id, 'billing.view'));
--> statement-breakpoint
CREATE POLICY invoices_select_finance ON "invoices" FOR SELECT TO st_app
  USING (st_has_permission(workspace_id, 'billing.view'));
--> statement-breakpoint
CREATE POLICY billing_accounts_select_finance ON "billing_accounts" FOR SELECT TO st_app
  USING (st_has_permission(workspace_id, 'billing.view'));
--> statement-breakpoint
-- Aggregates for the founder dashboard. No document content, names or emails.
CREATE OR REPLACE FUNCTION st_document_credit_report() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'st_document_credit_report is for platform admins' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'purchases', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT upper(currency) AS currency, coalesce(billing_country, '') AS country, count(*) AS payments,
             sum(document_credits) AS credits, sum(amount_cents) AS gross, sum(amount_refunded_cents) AS refunded
      FROM payments WHERE kind = 'document_credits' AND status IN ('paid', 'partially_refunded', 'refunded', 'disputed')
      GROUP BY 1, 2 ORDER BY 1, 2) x),
    'usage_by_service', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT coalesce(service, 'other') AS service, -sum(delta) AS credits, count(DISTINCT hold_id) AS operations
      FROM document_credit_ledger WHERE entry_type = 'redemption' GROUP BY 1 ORDER BY 2 DESC) x),
    'balances', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT pool::text AS pool, sum(delta) AS credits FROM document_credit_ledger GROUP BY 1 ORDER BY 1) x),
    'org_consumption', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT count(DISTINCT workspace_id) AS workspaces, -sum(delta) AS credits
      FROM document_credit_ledger WHERE entry_type = 'redemption') x),
    'subscriptions', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT upper(currency) AS currency, count(*) AS payments, sum(amount_cents) AS gross
      FROM payments WHERE kind = 'subscription' AND status IN ('paid', 'partially_refunded') GROUP BY 1) x)
  ) INTO r;
  RETURN r;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_document_credit_report() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_document_credit_report() TO st_app;
--> statement-breakpoint
-- Founder Admin: credit settings (service costs, plan allowances, redemption order) and publishing
-- a rate. Platform admins only, and each change is written to the audit log.
CREATE OR REPLACE FUNCTION st_credit_save_settings(p_settings jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app_config (key, value, description, updated_at)
  VALUES ('document_credits.settings', p_settings, 'Document Credits settings (admin)', now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'credits.settings_updated', 'app_config', 'document_credits.settings', p_settings);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_credit_save_settings(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_credit_save_settings(jsonb) TO st_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_credit_rate_publish(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v credit_rate_versions;
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM credit_rate_versions WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR v.status <> 'draft' THEN
    RAISE EXCEPTION 'only a draft rate can be published' USING ERRCODE = '22023';
  END IF;
  UPDATE credit_rate_versions SET status = 'retired', retired_at = now()
  WHERE currency = v.currency AND status = 'published';
  UPDATE credit_rate_versions SET status = 'published', published_at = now(), published_by = st_current_user()
  WHERE id = p_id;
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'credits.rate_published', 'credit_rate_version', p_id::text,
    jsonb_build_object('currency', v.currency, 'per_100_minor', v.per_100_minor, 'min', v.min_credits, 'max', v.max_credits));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_credit_rate_publish(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_credit_rate_publish(uuid) TO st_app;
--> statement-breakpoint
-- Counts for "This Month at a Glance": how many requests were sent and completed. Counts only, for
-- people who can read the workspace's billing; no titles, signers or documents.
CREATE OR REPLACE FUNCTION st_workspace_send_counts(ws uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (sent int, completed int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_can_read_billing(ws) THEN
    RAISE EXCEPTION 'billing access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT
    (count(*) FILTER (WHERE sr.sent_at >= p_from AND sr.sent_at < p_to))::int,
    (count(*) FILTER (WHERE sr.status = 'completed' AND sr.completed_at >= p_from AND sr.completed_at < p_to))::int
  FROM signing_requests sr WHERE sr.workspace_id = ws AND NOT sr.is_test;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_workspace_send_counts(uuid, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_workspace_send_counts(uuid, timestamptz, timestamptz) TO st_app;
--> statement-breakpoint
-- Switch the credit flags on outside production only. In production they stay off because the
-- environment list leaves production out.
UPDATE "feature_flags" SET "enabled" = true, "environments" = '{development,test,staging}'::text[], "updated_at" = now()
WHERE "key" IN ('universal_document_credits_enabled', 'document_tools_checkout_enabled')
  AND "environments" = '{}'::text[] AND NOT "enabled";
