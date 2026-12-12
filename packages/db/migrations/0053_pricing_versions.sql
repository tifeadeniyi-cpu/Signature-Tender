-- Credit pricing update (founder workbook, 2026-12-12): 1 Document Credit = $1.00 USD, presets
-- $10/$20/$50/$100/$500 plus custom amounts from $5, unit-based service prices in versions,
-- a $1 minimum charge, scheduled effective dates and a Sales & Usage Ledger. Staging first.
-- Historical payments, ledger entries and balances are not changed.

-- 1. Rate versions gain an effective date and a large-purchase review threshold.
ALTER TABLE "credit_rate_versions" ADD COLUMN "effective_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ADD COLUMN "review_above_credits" integer;
--> statement-breakpoint
UPDATE "credit_rate_versions" SET "effective_at" = coalesce("published_at", "created_at") WHERE "status" IN ('published', 'retired');
--> statement-breakpoint
-- A newer version can now be published ahead of its effective date, so two published versions of
-- one currency may exist; the active one is the latest whose effective date has passed.
DROP INDEX IF EXISTS "credit_rate_published_uq";
--> statement-breakpoint
CREATE INDEX "credit_rate_active_idx" ON "credit_rate_versions" ("currency", "status", "effective_at");
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ALTER COLUMN "min_credits" SET DEFAULT 5;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ALTER COLUMN "max_credits" SET DEFAULT 10000;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ALTER COLUMN "packages" SET DEFAULT '{10,20,50,100,500}'::integer[];
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_credit_rate_publish(p_id uuid, p_effective timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v credit_rate_versions; eff timestamptz := coalesce(p_effective, now());
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM credit_rate_versions WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR v.status <> 'draft' THEN
    RAISE EXCEPTION 'only a draft rate can be published' USING ERRCODE = '22023';
  END IF;
  IF eff < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'the effective date cannot be in the past' USING ERRCODE = '22023';
  END IF;
  -- Published now: earlier versions retire. Scheduled: they stay active until the date.
  IF eff <= now() THEN
    UPDATE credit_rate_versions SET status = 'retired', retired_at = now()
    WHERE currency = v.currency AND status = 'published' AND id <> p_id;
  END IF;
  UPDATE credit_rate_versions
  SET status = 'published', published_at = now(), published_by = st_current_user(), effective_at = eff
  WHERE id = p_id;
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), CASE WHEN eff <= now() THEN 'credits.rate_published' ELSE 'credits.rate_scheduled' END,
    'credit_rate_version', p_id::text,
    jsonb_build_object('currency', v.currency, 'per_100_minor', v.per_100_minor, 'min', v.min_credits,
      'max', v.max_credits, 'packages', v.packages, 'effective_at', eff));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_credit_rate_publish(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_credit_rate_publish(uuid, timestamptz) TO st_app;
--> statement-breakpoint
DROP FUNCTION IF EXISTS st_credit_rate_publish(uuid);
--> statement-breakpoint
-- 2. The new rates. 1 credit = $1.00; local prices per credit CA$1.40, £0.75, A$1.55.
UPDATE "credit_rate_versions" SET "status" = 'retired', "retired_at" = now()
WHERE "status" = 'published' AND "per_100_minor" < 1000;
--> statement-breakpoint
INSERT INTO "credit_rate_versions"
  ("currency", "per_100_minor", "min_credits", "max_credits", "packages", "allow_custom", "review_above_credits",
   "status", "note", "published_at", "effective_at")
SELECT c, p, 5, 10000, '{10,20,50,100,500}', true, 5000, 'published', n, now(), now()
FROM (VALUES
  ('USD', 10000, 'Workbook 2026-12-12: 1 credit = $1.00. Presets $10-$500, custom from $5.'),
  ('CAD', 14000, 'Workbook 2026-12-12: 1 credit = CA$1.40. Presets CA$14-CA$700, custom from CA$7.'),
  ('GBP', 7500, 'Workbook 2026-12-12: 1 credit = £0.75. Presets £7.50-£375, custom from £3.75.'),
  ('AUD', 15500, 'Workbook 2026-12-12: 1 credit = A$1.55. Presets A$15.50-A$775, custom from A$7.75.')
) AS v(c, p, n)
WHERE NOT EXISTS (
  SELECT 1 FROM "credit_rate_versions" r WHERE r."currency" = v.c AND r."status" = 'published' AND r."per_100_minor" = v.p
);
--> statement-breakpoint
-- 3. Service prices, versioned. One row per version; prices as a validated JSON list.
CREATE TABLE "service_price_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "prices" jsonb NOT NULL,
  "min_charge_minor" jsonb DEFAULT '{"USD":100}'::jsonb NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "effective_at" timestamp with time zone,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "published_by" text REFERENCES "user"("id") ON DELETE set null,
  "published_at" timestamp with time zone,
  "retired_at" timestamp with time zone,
  CONSTRAINT "service_price_status" CHECK ("status" in ('draft', 'published', 'retired')),
  CONSTRAINT "service_price_list" CHECK (jsonb_typeof("prices") = 'array')
);
--> statement-breakpoint
CREATE INDEX "service_price_active_idx" ON "service_price_versions" ("status", "effective_at");
--> statement-breakpoint
ALTER TABLE "service_price_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "service_price_versions" TO st_app;
--> statement-breakpoint
CREATE POLICY service_price_versions_select ON "service_price_versions" FOR SELECT TO st_app
  USING (status <> 'draft' OR st_is_platform_admin() OR st_is_billing_system());
--> statement-breakpoint
CREATE POLICY service_price_versions_insert ON "service_price_versions" FOR INSERT TO st_app
  WITH CHECK (st_is_platform_admin() AND status = 'draft');
--> statement-breakpoint
CREATE POLICY service_price_versions_update ON "service_price_versions" FOR UPDATE TO st_app
  USING (st_is_platform_admin() AND status = 'draft') WITH CHECK (st_is_platform_admin() AND status = 'draft');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_service_prices_publish(p_id uuid, p_effective timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v service_price_versions; eff timestamptz := coalesce(p_effective, now());
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM service_price_versions WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR v.status <> 'draft' THEN
    RAISE EXCEPTION 'only a draft can be published' USING ERRCODE = '22023';
  END IF;
  IF eff < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'the effective date cannot be in the past' USING ERRCODE = '22023';
  END IF;
  IF eff <= now() THEN
    UPDATE service_price_versions SET status = 'retired', retired_at = now()
    WHERE status = 'published' AND id <> p_id;
  END IF;
  UPDATE service_price_versions
  SET status = 'published', published_at = now(), published_by = st_current_user(), effective_at = eff
  WHERE id = p_id;
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), CASE WHEN eff <= now() THEN 'pricing.services_published' ELSE 'pricing.services_scheduled' END,
    'service_price_version', p_id::text, jsonb_build_object('effective_at', eff, 'services', jsonb_array_length(v.prices)));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_service_prices_publish(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_service_prices_publish(uuid, timestamptz) TO st_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_service_prices_discard(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  UPDATE service_price_versions SET status = 'retired', retired_at = now(), note = note || ' (discarded draft)'
  WHERE id = p_id AND status = 'draft';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_service_prices_discard(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_service_prices_discard(uuid) TO st_app;
--> statement-breakpoint
-- The first version: the founder's workbook. Units, included amounts and extra-usage rates for
-- OCR, translation, AI and signing are proposals marked as such (editable before production).
INSERT INTO "service_price_versions" ("status", "prices", "note", "published_at", "effective_at")
VALUES ('published', '[
 {"service":"create-pdf","label":"Create PDF","category":"tools","credits":1,"unit":"job","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"merge","label":"Merge PDF","category":"tools","credits":1,"unit":"job","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"split","label":"Split PDF","category":"tools","credits":1,"unit":"job","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"edit","label":"Edit PDF","category":"tools","credits":2,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"compress","label":"Compress PDF","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"convert-to-pdf","label":"Convert to PDF","category":"tools","credits":1,"unit":"file","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"convert-from-pdf","label":"Convert from PDF","category":"tools","credits":2,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"protect","label":"Protect PDF","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"watermark","label":"Add Watermark","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"page-numbers","label":"Add Page Numbers","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"proposed","active":true},
 {"service":"redact","label":"Redact PDF","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"organize","label":"Reorder Pages","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"rotate","label":"Rotate Pages","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"proposed","active":true},
 {"service":"delete-pages","label":"Delete Pages","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"proposed","active":true},
 {"service":"extract-pages","label":"Extract Pages","category":"tools","credits":1,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ocr","label":"OCR & Scan","category":"tools","credits":3,"unit":"page","includedUnits":20,"additionalCredits":1,"blockUnits":10,"maxUnits":500,"status":"approved","active":true},
 {"service":"ai-translate","label":"Document Translation","category":"ai","credits":1,"unit":"word","includedUnits":1000,"additionalCredits":1,"blockUnits":1000,"maxUnits":50000,"status":"approved","active":true},
 {"service":"ai-summarize","label":"AI Document Summary","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"approved","active":true},
 {"service":"ai-chat","label":"AI Document Q&A","category":"ai","credits":1,"unit":"request","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true},
 {"service":"ai-compare","label":"Compare Documents (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-extract-info","label":"Extract Key Info (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-explain","label":"Explain Contract (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-clauses","label":"Find Clauses (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-dates","label":"Key Dates (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-obligations","label":"Obligations (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-generate","label":"Generate Document (AI)","category":"ai","credits":1,"unit":"request","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":1,"status":"proposed","active":true},
 {"service":"ai-rewrite","label":"Rewrite (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-grammar","label":"Grammar Check (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-fields","label":"Suggest Form Fields (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"ai-signature-fields","label":"Suggest Signature Fields (AI)","category":"ai","credits":1,"unit":"page","includedUnits":25,"additionalCredits":1,"blockUnits":25,"maxUnits":500,"status":"proposed","active":true},
 {"service":"send-for-signature","label":"Send for Signature","category":"signing","credits":2,"unit":"recipient","includedUnits":5,"additionalCredits":1,"blockUnits":1,"maxUnits":20,"status":"approved","active":true},
 {"service":"self-sign","label":"Self-Sign","category":"signing","credits":2,"unit":"document","includedUnits":0,"additionalCredits":0,"blockUnits":1,"maxUnits":500,"status":"approved","active":true}
]'::jsonb, 'Founder pricing workbook 2026-12-12', now(), now());
--> statement-breakpoint
-- 4. Ledger entries and holds record the service price version they were charged at.
ALTER TABLE "document_credit_holds" ADD COLUMN "price_version_id" uuid REFERENCES "service_price_versions"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "document_credit_holds" ADD COLUMN "units" jsonb;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ADD COLUMN "price_version_id" uuid REFERENCES "service_price_versions"("id") ON DELETE restrict;
--> statement-breakpoint
-- 5. Founder approvals that depend on the credit rate (plan allowances, signing rewards).
CREATE OR REPLACE FUNCTION st_tools_save_settings(p_key text, p_settings jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  IF p_key NOT IN ('document_tools.admin', 'providers.settings', 'pricing.approvals', 'rewards.signing_sign_in') THEN
    RAISE EXCEPTION 'unknown settings key' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app_config (key, value, description, updated_at)
  VALUES (p_key, p_settings, 'Founder Admin settings', now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.settings_updated', 'app_config', p_key, p_settings);
END $$;
--> statement-breakpoint
-- 6. Sales & Usage Ledger: cash, usage, promotions, refunds and adjustments in one admin list.
-- Admin only; customer email and workspace name only (no document content).
CREATE OR REPLACE FUNCTION st_sales_usage_ledger(p_from timestamptz, p_to timestamptz, p_kind text, p_limit int, p_offset int)
RETURNS TABLE (
  occurred_at timestamptz, kind text, customer text, workspace text, workspace_id uuid, service text,
  credits int, amount_minor int, currency text, transaction_id text, pricing_version text,
  status text, ledger_ref text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'st_sales_usage_ledger is for platform admins' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT * FROM (
    -- Cash: every confirmed or attempted payment.
    SELECT coalesce(p.paid_at, p.created_at), CASE p.kind::text
        WHEN 'document_credits' THEN CASE WHEN p.document_credits = ANY (coalesce(r.packages, '{}')) THEN 'credit_purchase' ELSE 'custom_credit_purchase' END
        WHEN 'subscription' THEN 'subscription_payment'
        WHEN 'tool_operation' THEN 'pay_once'
        WHEN 'request' THEN 'signing_payment'
        ELSE 'payment' END,
      u.email::text, w.name::text, p.workspace_id, coalesce(p.tool_slug, p.plan_code, p.price_code),
      p.document_credits, p.amount_cents, upper(p.currency), coalesce(p.stripe_payment_intent_id, p.stripe_invoice_id, p.stripe_checkout_session_id, p.id::text),
      CASE WHEN r.id IS NOT NULL THEN 'rate:' || left(r.id::text, 8) END, p.status::text, 'payment:' || p.id::text
    FROM payments p
    JOIN workspaces w ON w.id = p.workspace_id
    LEFT JOIN "user" u ON u.id = p.created_by
    LEFT JOIN credit_rate_versions r ON r.id = p.credit_rate_version_id
    UNION ALL
    -- Refunds and chargebacks: the cash going back.
    SELECT p.updated_at, CASE WHEN p.status::text = 'disputed' THEN 'chargeback' ELSE 'refund' END,
      u.email::text, w.name::text, p.workspace_id, coalesce(p.tool_slug, p.plan_code, p.price_code),
      0, -p.amount_refunded_cents, upper(p.currency), coalesce(p.stripe_payment_intent_id, p.id::text), NULL,
      p.status::text, 'payment:' || p.id::text
    FROM payments p
    JOIN workspaces w ON w.id = p.workspace_id
    LEFT JOIN "user" u ON u.id = p.created_by
    WHERE p.amount_refunded_cents > 0 OR p.status::text = 'disputed'
    UNION ALL
    -- Credits: usage, promotional issuance, plan grants, adjustments (never cash).
    SELECT l.created_at, CASE
        WHEN l.entry_type = 'redemption' AND l.service IN ('send-for-signature', 'self-sign') THEN 'signing_charge'
        WHEN l.entry_type = 'redemption' AND l.service = 'ai-translate' THEN 'translation_charge'
        WHEN l.entry_type = 'redemption' AND l.service = 'ocr' THEN 'ocr_charge'
        WHEN l.entry_type = 'redemption' THEN 'tool_usage'
        WHEN l.pool = 'promotional' AND l.delta > 0 THEN 'promotional_credits'
        WHEN l.entry_type = 'subscription_grant' THEN 'plan_credits'
        WHEN l.entry_type IN ('refund_adjustment', 'dispute_adjustment') THEN 'credit_reversal'
        WHEN l.entry_type = 'purchase' THEN 'credits_issued'
        ELSE 'adjustment' END,
      u.email::text, w.name::text, l.workspace_id, l.service, l.delta, NULL::int, NULL::text,
      coalesce(l.reference_id, l.hold_id::text, l.payment_id::text), CASE WHEN l.price_version_id IS NOT NULL THEN 'services:' || left(l.price_version_id::text, 8) END,
      l.pool::text, 'credit:' || l.id::text
    FROM document_credit_ledger l
    JOIN workspaces w ON w.id = l.workspace_id
    LEFT JOIN "user" u ON u.id = l.user_id
  ) t(occurred_at, kind, customer, workspace, workspace_id, service, credits, amount_minor, currency, transaction_id, pricing_version, status, ledger_ref)
  WHERE t.occurred_at >= p_from AND t.occurred_at < p_to
    AND (p_kind IS NULL OR p_kind = '' OR t.kind = p_kind)
  ORDER BY t.occurred_at DESC
  LIMIT greatest(1, least(p_limit, 1000)) OFFSET greatest(0, p_offset);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_sales_usage_ledger(timestamptz, timestamptz, text, int, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_sales_usage_ledger(timestamptz, timestamptz, text, int, int) TO st_app;
