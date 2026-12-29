-- Document Tools expansion (staging first): favorites, pay-once payments, credit charging per
-- operation, and provider usage tracking for Adobe PDF Services and OpenAI (mock until configured).
ALTER TYPE "payment_kind" ADD VALUE IF NOT EXISTS 'tool_operation';
--> statement-breakpoint
CREATE TABLE "tool_favorites" (
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"tool_slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_favorites_pk" PRIMARY KEY ("user_id", "tool_slug")
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "tool_favorites" TO st_app;
--> statement-breakpoint
ALTER TABLE "tool_favorites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tool_favorites" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_favorites_own ON "tool_favorites" FOR ALL TO st_app
  USING (user_id = st_current_user()) WITH CHECK (user_id = st_current_user());
--> statement-breakpoint
-- Pay Once: a payment for one run of one tool session; used once by the run it pays for.
ALTER TABLE "payments" ADD COLUMN "tool_session_id" uuid REFERENCES "document_tool_sessions"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "tool_slug" text;
--> statement-breakpoint
CREATE INDEX "payments_tool_session_idx" ON "payments" ("tool_session_id");
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "charge_method" text;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "payment_id" uuid REFERENCES "payments"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "hold_id" uuid;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "provider_cost_micros" integer;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "slug" text;
--> statement-breakpoint
-- One paid run per Pay Once payment.
CREATE UNIQUE INDEX "document_tool_operations_payment_uq" ON "document_tool_operations" ("payment_id") WHERE "payment_id" IS NOT NULL AND "status" = 'succeeded';
--> statement-breakpoint
-- Each call to an external provider (or its mock). Operational metadata only, never content.
CREATE TABLE "provider_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"mode" text NOT NULL,
	"operation" text NOT NULL,
	"tool_slug" text,
	"workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null,
	"user_id" text REFERENCES "user"("id") ON DELETE set null,
	"status" text NOT NULL,
	"transactions" integer DEFAULT 1 NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_micros" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"error_code" text,
	"error_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_usage_mode" CHECK ("mode" in ('live', 'mock')),
	CONSTRAINT "provider_usage_status" CHECK ("status" in ('succeeded', 'failed', 'blocked'))
);
--> statement-breakpoint
CREATE INDEX "provider_usage_provider_idx" ON "provider_usage" ("provider", "created_at");
--> statement-breakpoint
CREATE TABLE "provider_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"period" text NOT NULL,
	"metric" text NOT NULL,
	"threshold" integer NOT NULL,
	"value" bigint NOT NULL,
	"limit_value" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "provider_alerts_uq" ON "provider_alerts" ("provider", "period", "metric", "threshold");
--> statement-breakpoint
-- Provider usage is written by the system on a member's behalf and read only by platform admins.
GRANT SELECT, INSERT ON "provider_usage" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "provider_alerts" TO st_app;
--> statement-breakpoint
ALTER TABLE "provider_usage" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "provider_usage" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY provider_usage_insert ON "provider_usage" FOR INSERT TO st_app
  WITH CHECK (user_id = st_current_user() OR st_is_platform_admin());
--> statement-breakpoint
CREATE POLICY provider_usage_select ON "provider_usage" FOR SELECT TO st_app
  USING (st_is_platform_admin());
--> statement-breakpoint
ALTER TABLE "provider_alerts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "provider_alerts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY provider_alerts_insert ON "provider_alerts" FOR INSERT TO st_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY provider_alerts_select ON "provider_alerts" FOR SELECT TO st_app
  USING (st_is_platform_admin());
--> statement-breakpoint
-- Spending guard: this month's and today's provider totals, for any signed-in caller (numbers only).
CREATE OR REPLACE FUNCTION st_provider_totals(p_provider text)
RETURNS TABLE (month_transactions bigint, month_cost bigint, day_cost bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    coalesce(sum(transactions) FILTER (WHERE created_at >= date_trunc('month', now()) AND mode = 'live' AND status = 'succeeded'), 0),
    coalesce(sum(cost_micros) FILTER (WHERE created_at >= date_trunc('month', now()) AND mode = 'live'), 0),
    coalesce(sum(cost_micros) FILTER (WHERE created_at >= date_trunc('day', now()) AND mode = 'live'), 0)
  FROM provider_usage WHERE provider = p_provider
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_provider_totals(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_provider_totals(text) TO st_app;
--> statement-breakpoint
-- Founder Admin: Document Tools settings (enabled tools, one-time prices, provider limits). Audited.
CREATE OR REPLACE FUNCTION st_tools_save_settings(p_key text, p_settings jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  IF p_key NOT IN ('document_tools.admin', 'providers.settings') THEN
    RAISE EXCEPTION 'unknown settings key' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app_config (key, value, description, updated_at)
  VALUES (p_key, p_settings, 'Document Tools settings (admin)', now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'tools.settings_updated', 'app_config', p_key, p_settings);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_tools_save_settings(text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_tools_save_settings(text, jsonb) TO st_app;
--> statement-breakpoint
-- Aggregates for Founder Admin (no document content).
CREATE OR REPLACE FUNCTION st_document_tools_report(p_days int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'st_document_tools_report is for platform admins' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'by_tool', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT coalesce(o.slug, o.tool) AS tool,
        count(*) AS operations,
        count(*) FILTER (WHERE o.status = 'succeeded') AS succeeded,
        count(*) FILTER (WHERE o.status = 'failed') AS failed,
        coalesce(avg(o.duration_ms) FILTER (WHERE o.status = 'succeeded'), 0)::int AS avg_ms,
        coalesce(sum(o.credits_charged), 0) AS credits,
        coalesce(sum(o.cost_estimate_micros), 0) + coalesce(sum(o.provider_cost_micros), 0) AS cost_micros,
        coalesce(sum(p.amount_cents) FILTER (WHERE p.status = 'paid'), 0) AS pay_once_cents,
        count(DISTINCT o.workspace_id) AS workspaces
      FROM document_tool_operations o LEFT JOIN payments p ON p.id = o.payment_id
      WHERE o.created_at >= now() - make_interval(days => p_days)
      GROUP BY 1 ORDER BY 2 DESC) x),
    'by_country', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT coalesce(b.billing_country, 'Unknown') AS country, count(*) AS operations
      FROM document_tool_operations o LEFT JOIN billing_accounts b ON b.workspace_id = o.workspace_id
      WHERE o.created_at >= now() - make_interval(days => p_days)
      GROUP BY 1 ORDER BY 2 DESC LIMIT 20) x),
    'by_account_type', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT CASE WHEN (SELECT count(*) FROM workspace_memberships m WHERE m.workspace_id = o.workspace_id AND m.status = 'active') > 1
        THEN 'organization' ELSE 'individual' END AS account_type, count(*) AS operations
      FROM document_tool_operations o
      WHERE o.created_at >= now() - make_interval(days => p_days)
      GROUP BY 1) x)
  ) INTO r;
  RETURN r;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_document_tools_report(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_document_tools_report(int) TO st_app;
--> statement-breakpoint
-- Switch the new tools on outside production (flags are added by the seed in new databases).
UPDATE "feature_flags" SET "enabled" = true, "environments" = '{development,test,staging}'::text[], "updated_at" = now()
WHERE "key" IN ('pdf_editor_enabled', 'pdf_conversion_enabled', 'pdf_ocr_enabled', 'pdf_redaction_enabled', 'ai_document_tools_enabled')
  AND "environments" = '{}'::text[] AND NOT "enabled";
