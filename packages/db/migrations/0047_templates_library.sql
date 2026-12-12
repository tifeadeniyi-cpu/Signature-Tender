-- Templates module (staging).
-- 1) The curated Signature Tender Library. Content and PDFs come from code (template-library);
--    these rows hold what Founder Admin controls: availability, category, tags, jurisdiction note.
CREATE TABLE IF NOT EXISTS "template_library" (
  "slug" text PRIMARY KEY NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,80}$'),
  "status" text DEFAULT 'published' NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  "category" text NOT NULL,
  "subcategory" text,
  "tags" text[] DEFAULT '{}' NOT NULL,
  "jurisdiction" text NOT NULL DEFAULT '',
  "featured" boolean DEFAULT false NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "quality_reviewed_at" timestamp with time zone,
  "synthetic" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "template_library_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  "parent_name" text,
  "icon" text,
  "display_order" integer DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'active' NOT NULL CHECK (status IN ('active', 'hidden'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "template_library_categories_uq" ON "template_library_categories" ("name", coalesce("parent_name", ''));
--> statement-breakpoint
GRANT SELECT, UPDATE ON "template_library", "template_library_categories" TO st_app;
--> statement-breakpoint
GRANT INSERT, DELETE ON "template_library_categories" TO st_app;
--> statement-breakpoint
ALTER TABLE "template_library" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "template_library" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY template_library_read ON "template_library" FOR SELECT TO st_app
  USING (status = 'published' OR st_is_platform_admin());
--> statement-breakpoint
CREATE POLICY template_library_admin ON "template_library" FOR UPDATE TO st_app
  USING (st_is_platform_admin()) WITH CHECK (st_is_platform_admin());
--> statement-breakpoint
ALTER TABLE "template_library_categories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "template_library_categories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY template_library_categories_read ON "template_library_categories" FOR SELECT TO st_app
  USING (status = 'active' OR st_is_platform_admin());
--> statement-breakpoint
CREATE POLICY template_library_categories_admin ON "template_library_categories" FOR ALL TO st_app
  USING (st_is_platform_admin()) WITH CHECK (st_is_platform_admin());
--> statement-breakpoint

-- 2) Workspace templates: subcategory, tags, where a copy came from; versions get fill-in variables.
ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "subcategory" text;
--> statement-breakpoint
ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "tags" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "templates" ADD COLUMN IF NOT EXISTS "library_slug" text;
--> statement-breakpoint
ALTER TABLE "template_versions" ADD COLUMN IF NOT EXISTS "variables" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "template_versions" ADD COLUMN IF NOT EXISTS "change_notes" text;
--> statement-breakpoint

-- 3) Favourites: per person, never shared with teammates.
CREATE TABLE IF NOT EXISTS "template_favorites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "template_id" uuid REFERENCES "templates"("id") ON DELETE CASCADE,
  "library_slug" text REFERENCES "template_library"("slug") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "template_favorites_one_target" CHECK ((template_id IS NULL) <> (library_slug IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "template_favorites_tpl_uq" ON "template_favorites" ("user_id", "template_id") WHERE template_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "template_favorites_lib_uq" ON "template_favorites" ("user_id", "library_slug") WHERE library_slug IS NOT NULL;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "template_favorites" TO st_app;
--> statement-breakpoint
ALTER TABLE "template_favorites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "template_favorites" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY template_favorites_own ON "template_favorites" FOR ALL TO st_app
  USING (user_id = st_current_user()) WITH CHECK (user_id = st_current_user());
--> statement-breakpoint

-- 4) Usage events. Ids and actions only, never document content. Read only in aggregate.
CREATE TABLE IF NOT EXISTS "template_usage" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "template_id" uuid REFERENCES "templates"("id") ON DELETE CASCADE,
  "template_version_id" uuid,
  "library_slug" text,
  "document_id" uuid,
  "action" text NOT NULL CHECK (action IN ('view', 'use', 'customize', 'favorite', 'duplicate')),
  "synthetic" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "template_usage_lib_idx" ON "template_usage" ("library_slug", "action");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "template_usage_tpl_idx" ON "template_usage" ("template_id", "action");
--> statement-breakpoint
GRANT INSERT ON "template_usage" TO st_app;
--> statement-breakpoint
ALTER TABLE "template_usage" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "template_usage" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY template_usage_insert ON "template_usage" FOR INSERT TO st_app
  WITH CHECK (user_id = st_current_user());
--> statement-breakpoint
-- Use counts for ranking: library templates (everyone), and a workspace's own templates (members only).
CREATE OR REPLACE FUNCTION st_template_popularity(ws uuid)
RETURNS TABLE (library_slug text, template_id uuid, uses int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  SELECT u.library_slug, NULL::uuid, count(*)::int
  FROM template_usage u
  WHERE u.library_slug IS NOT NULL AND u.action = 'use'
  GROUP BY u.library_slug;
  IF ws IS NOT NULL AND st_has_permission(ws, 'templates.view') THEN
    RETURN QUERY
    SELECT NULL::text, u.template_id, count(*)::int
    FROM template_usage u JOIN templates t ON t.id = u.template_id
    WHERE t.workspace_id = ws AND u.action = 'use'
    GROUP BY u.template_id;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_template_popularity(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_template_popularity(uuid) TO st_app;
--> statement-breakpoint
-- Founder Admin: usage by library template and category (aggregates only; no customer templates).
CREATE OR REPLACE FUNCTION st_template_library_report()
RETURNS TABLE (library_slug text, views int, uses int, customizes int, favorites int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT l.slug,
    count(*) FILTER (WHERE u.action = 'view')::int,
    count(*) FILTER (WHERE u.action = 'use')::int,
    count(*) FILTER (WHERE u.action = 'customize')::int,
    (SELECT count(*)::int FROM template_favorites f WHERE f.library_slug = l.slug)
  FROM template_library l LEFT JOIN template_usage u ON u.library_slug = l.slug
  GROUP BY l.slug;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_template_library_report() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_template_library_report() TO st_app;
--> statement-breakpoint

-- 5) Starter library (fictional, general-purpose content written for Signature Tender).
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Contracts', NULL, 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Service Agreements', 'Contracts', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Contractor Agreements', 'Contracts', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Sales Agreements', 'Contracts', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Consulting Agreements', 'Contracts', 3) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Agreements', NULL, 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Confidentiality', 'Agreements', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Business', NULL, 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Proposals', 'Business', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Vendors', 'Business', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Partnerships', 'Business', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Projects', 'Business', 3) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Employment & HR', NULL, 3) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Employment Agreements', 'Employment & HR', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Offer Letters', 'Employment & HR', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Onboarding', 'Employment & HR', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Confidentiality', 'Employment & HR', 3) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Finance', NULL, 4) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Loans', 'Finance', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Payments', 'Finance', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Real Estate', NULL, 5) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Lease Agreements', 'Real Estate', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Rental Applications', 'Real Estate', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Property Notices', 'Real Estate', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Legal', NULL, 6) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Releases', 'Legal', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Consents', 'Legal', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Sales & Proposals', NULL, 7) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Proposals', 'Sales & Proposals', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Quotes', 'Sales & Proposals', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Approvals', 'Sales & Proposals', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Personal', NULL, 8) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Personal Agreements', 'Personal', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Permissions', 'Personal', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Acknowledgments', 'Personal', 2) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Nonprofit', NULL, 9) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Volunteers', 'Nonprofit', 0) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library_categories" ("name", "parent_name", "display_order") VALUES ('Donations', 'Nonprofit', 1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('sales-agreement', 'Contracts', 'Sales Agreements', ARRAY['sale', 'goods', 'purchase', 'commercial']::text[], 'General use (English). Laws differ by country and state: review before use.', 0) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('consulting-agreement', 'Contracts', 'Consulting Agreements', ARRAY['consultant', 'advisory', 'services', 'fees']::text[], 'General use (English). Laws differ by country and state: review before use.', 1) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('independent-contractor-agreement', 'Contracts', 'Contractor Agreements', ARRAY['contractor', 'freelance', '1099', 'project']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 2) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('service-agreement', 'Contracts', 'Service Agreements', ARRAY['services', 'provider', 'customer']::text[], 'General use (English). Laws differ by country and state: review before use.', 3) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('basic-purchase-agreement', 'Contracts', 'Sales Agreements', ARRAY['purchase', 'item', 'bill of sale']::text[], 'General use (English). Laws differ by country and state: review before use.', 4) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('mutual-nda', 'Agreements', 'Confidentiality', ARRAY['nda', 'confidentiality', 'mutual']::text[], 'General use (English). Laws differ by country and state: review before use.', 5) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('personal-agreement', 'Personal', 'Personal Agreements', ARRAY['personal', 'friends', 'arrangement']::text[], 'General use (English). Laws differ by country and state: review before use.', 6) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('partnership-agreement', 'Business', 'Partnerships', ARRAY['partnership', 'business', 'profit share']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 7) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('business-proposal', 'Business', 'Proposals', ARRAY['proposal', 'scope', 'quote']::text[], 'General use (English). Laws differ by country and state: review before use.', 8) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('vendor-agreement', 'Business', 'Vendors', ARRAY['vendor', 'supplier', 'procurement']::text[], 'General use (English). Laws differ by country and state: review before use.', 9) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('statement-of-work', 'Business', 'Projects', ARRAY['sow', 'deliverables', 'milestones']::text[], 'General use (English). Laws differ by country and state: review before use.', 10) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('project-acceptance-form', 'Business', 'Projects', ARRAY['acceptance', 'sign-off', 'completion']::text[], 'General use (English). Laws differ by country and state: review before use.', 11) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('employment-offer-letter', 'Employment & HR', 'Offer Letters', ARRAY['offer', 'hiring', 'employment']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 12) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('employee-acknowledgment', 'Employment & HR', 'Onboarding', ARRAY['handbook', 'policy', 'acknowledgment']::text[], 'General use (English). Laws differ by country and state: review before use.', 13) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('confidentiality-agreement', 'Employment & HR', 'Confidentiality', ARRAY['confidentiality', 'employee', 'nda']::text[], 'General use (English). Laws differ by country and state: review before use.', 14) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('contractor-onboarding-form', 'Employment & HR', 'Onboarding', ARRAY['onboarding', 'contractor', 'form']::text[], 'General use (English). Laws differ by country and state: review before use.', 15) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('promissory-note', 'Finance', 'Loans', ARRAY['loan', 'repayment', 'note']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 16) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('payment-plan-agreement', 'Finance', 'Payments', ARRAY['instalments', 'balance', 'payment plan']::text[], 'General use (English). Laws differ by country and state: review before use.', 17) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('basic-lease', 'Real Estate', 'Lease Agreements', ARRAY['lease', 'rental', 'tenant', 'landlord']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 18) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('rental-application', 'Real Estate', 'Rental Applications', ARRAY['application', 'tenant', 'screening']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 19) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('maintenance-request-form', 'Real Estate', 'Property Notices', ARRAY['maintenance', 'repair', 'tenant']::text[], 'General use (English). Laws differ by country and state: review before use.', 20) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('general-release', 'Legal', 'Releases', ARRAY['release', 'waiver', 'settlement']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 21) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('consent-and-release-form', 'Legal', 'Consents', ARRAY['media', 'photo', 'consent']::text[], 'General use (English). Laws differ by country and state: review before use.', 22) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('sales-proposal', 'Sales & Proposals', 'Proposals', ARRAY['sales', 'proposal', 'pricing']::text[], 'General use (English). Laws differ by country and state: review before use.', 23) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('quote-acceptance', 'Sales & Proposals', 'Quotes', ARRAY['quote', 'estimate', 'acceptance']::text[], 'General use (English). Laws differ by country and state: review before use.', 24) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('client-approval-form', 'Sales & Proposals', 'Approvals', ARRAY['approval', 'sign-off', 'creative']::text[], 'General use (English). Laws differ by country and state: review before use.', 25) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('permission-form', 'Personal', 'Permissions', ARRAY['permission', 'guardian', 'activity']::text[], 'General use (English). Laws differ by country and state: review before use.', 26) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('general-acknowledgment', 'Personal', 'Acknowledgments', ARRAY['acknowledgment', 'receipt', 'confirmation']::text[], 'General use (English). Laws differ by country and state: review before use.', 27) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('volunteer-agreement', 'Nonprofit', 'Volunteers', ARRAY['volunteer', 'nonprofit', 'conduct']::text[], 'General use (English). Laws differ by country and state: review before use.', 28) ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "template_library" ("slug", "category", "subcategory", "tags", "jurisdiction", "display_order") VALUES ('donation-acknowledgment', 'Nonprofit', 'Donations', ARRAY['donation', 'receipt', 'nonprofit']::text[], 'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.', 29) ON CONFLICT ("slug") DO NOTHING;
