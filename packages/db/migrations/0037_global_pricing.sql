-- Pricing rebaseline, phase 2: versioned prices, a country market registry, pricing regions,
-- approved exchange rates and an append-only pricing history. New tables and nullable columns
-- only: no existing row, price, payment, subscription or credit is changed by this migration.
DO $$ BEGIN
  CREATE TYPE "price_version_status" AS ENUM ('draft','pending_approval','scheduled','active','superseded','archived');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "market_status" AS ENUM ('draft','pending_verification','pricing_approved','checkout_enabled','restricted','disabled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pricing_regions" (
  "code" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "adjustment_bps" integer DEFAULT 10000 NOT NULL,
  "margin_floor_bps" integer DEFAULT 5000 NOT NULL,
  "rounding" text DEFAULT 'charm_99' NOT NULL,
  "effective_from" timestamp with time zone,
  "active" boolean DEFAULT true NOT NULL,
  "updated_by" text REFERENCES "user"("id") ON DELETE restrict,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pricing_regions_adjustment" CHECK ("adjustment_bps" between 1000 and 20000),
  CONSTRAINT "pricing_regions_floor" CHECK ("margin_floor_bps" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pricing_markets" (
  "country_code" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "currency" text NOT NULL,
  "fallback_currency" text DEFAULT 'USD' NOT NULL,
  "region_code" text REFERENCES "pricing_regions"("code") ON DELETE set null,
  "status" "market_status" DEFAULT 'draft' NOT NULL,
  "payment_eligibility" text DEFAULT 'unknown' NOT NULL,
  "currency_support" text DEFAULT 'unknown' NOT NULL,
  "adaptive_pricing" text DEFAULT 'unknown' NOT NULL,
  "tax_readiness" text DEFAULT 'not_assessed' NOT NULL,
  "legal_readiness" text DEFAULT 'not_assessed' NOT NULL,
  "risk_level" text DEFAULT 'unknown' NOT NULL,
  "payment_methods" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "minimum_purchase" integer,
  "rounding_increment" numeric(12, 4),
  "price_book_readiness" text DEFAULT '' NOT NULL,
  "price_book_tax_note" text DEFAULT '' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "updated_by" text REFERENCES "user"("id") ON DELETE restrict,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pricing_markets_country" CHECK ("country_code" ~ '^[A-Z]{2}$'),
  CONSTRAINT "pricing_markets_currency" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pricing_markets_region_idx" ON "pricing_markets" ("region_code");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "price_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "product_code" text NOT NULL,
  "scope" text DEFAULT 'global' NOT NULL,
  "country_code" text REFERENCES "pricing_markets"("country_code") ON DELETE restrict,
  "region_code" text REFERENCES "pricing_regions"("code") ON DELETE restrict,
  "currency" text NOT NULL,
  "unit_amount" integer NOT NULL,
  "credits" integer,
  "included_requests" integer,
  "overage_amount" integer,
  "billing_interval" text,
  "status" "price_version_status" DEFAULT 'draft' NOT NULL,
  "effective_start" timestamp with time zone,
  "effective_end" timestamp with time zone,
  "reason" text DEFAULT '' NOT NULL,
  "supersedes_id" uuid,
  "created_by" text REFERENCES "user"("id") ON DELETE restrict,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "submitted_by" text REFERENCES "user"("id") ON DELETE restrict,
  "submitted_at" timestamp with time zone,
  "approved_by" text REFERENCES "user"("id") ON DELETE restrict,
  "approved_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "price_versions_scope" CHECK ("scope" in ('global','country','region')),
  CONSTRAINT "price_versions_scope_target" CHECK (
    ("scope" = 'global' and "country_code" is null and "region_code" is null)
    or ("scope" = 'country' and "country_code" is not null and "region_code" is null)
    or ("scope" = 'region' and "region_code" is not null and "country_code" is null)),
  CONSTRAINT "price_versions_currency" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "price_versions_amount_nonneg" CHECK ("unit_amount" >= 0),
  CONSTRAINT "price_versions_interval" CHECK ("billing_interval" is null or "billing_interval" in ('month','year')),
  CONSTRAINT "price_versions_window" CHECK ("effective_end" is null or "effective_start" is null or "effective_end" > "effective_start")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_versions_one_active_uq" ON "price_versions"
  ("product_code", "scope", coalesce("country_code", ''), coalesce("region_code", ''), "currency")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "price_versions_product_idx" ON "price_versions" ("product_code", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fx_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "currency" text NOT NULL,
  "per_usd" numeric(20, 8) NOT NULL,
  "source" text NOT NULL,
  "as_of" timestamp with time zone NOT NULL,
  "recorded_by" text REFERENCES "user"("id") ON DELETE restrict,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fx_rates_currency" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "fx_rates_positive" CHECK ("per_usd" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_rates_currency_idx" ON "fx_rates" ("currency", "as_of");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pricing_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "filename" text NOT NULL,
  "sha256" text NOT NULL,
  "imported_by" text REFERENCES "user"("id") ON DELETE restrict,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pricing_imports_created_idx" ON "pricing_imports" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pricing_audit_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "seq" bigserial NOT NULL,
  "actor_user_id" text REFERENCES "user"("id") ON DELETE restrict,
  "action" text NOT NULL,
  "price_version_id" uuid,
  "product_code" text,
  "country_code" text,
  "region_code" text,
  "currency" text,
  "previous_amount" integer,
  "new_amount" integer,
  "effective_at" timestamp with time zone,
  "approval" text,
  "outcome" text DEFAULT 'success' NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pricing_audit_seq_idx" ON "pricing_audit_events" ("seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pricing_audit_version_idx" ON "pricing_audit_events" ("price_version_id");
--> statement-breakpoint
ALTER TABLE "billing_accounts" ADD COLUMN IF NOT EXISTS "plan_price_version_id" uuid REFERENCES "price_versions"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "price_version_id" uuid REFERENCES "price_versions"("id") ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "billing_country" text;
--> statement-breakpoint
ALTER TABLE "billing_accounts" ADD COLUMN IF NOT EXISTS "billing_country" text;
