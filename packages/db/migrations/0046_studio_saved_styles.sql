-- Signature Studio: Saved Styles (favourite fonts, colours, underlines, flourishes, presets).
-- Owner-only. A saved style is a set of settings, never artwork and never a purchase.
CREATE TABLE IF NOT EXISTS "signature_saved_styles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "name" text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  "kind" text NOT NULL CHECK (kind IN ('font', 'color', 'underline', 'flourish', 'preset')),
  "config" jsonb NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signature_saved_styles_owner_idx" ON "signature_saved_styles" ("owner_user_id", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signature_saved_styles_one_default" ON "signature_saved_styles" ("owner_user_id") WHERE is_default;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "signature_saved_styles" TO st_app;
--> statement-breakpoint
ALTER TABLE "signature_saved_styles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signature_saved_styles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY signature_saved_styles_owner ON "signature_saved_styles" FOR ALL TO st_app
  USING (owner_user_id = st_current_user()) WITH CHECK (owner_user_id = st_current_user());
--> statement-breakpoint
-- Founder Admin reconciliation: purchases whose payment and entitlement/files disagree.
-- Platform admins only; returns ids, amounts and states, never artwork.
CREATE OR REPLACE FUNCTION st_studio_reconciliation()
RETURNS TABLE (issue text, purchase_id uuid, payment_status text, amount_cents int, currency text, detail text, at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  -- Paid, but no active entitlement.
  SELECT 'paid_without_entitlement', p.id, p.payment_status::text, p.amount_cents, p.currency, NULL::text, p.purchased_at
  FROM signature_purchases p
  WHERE p.payment_status = 'paid'
    AND NOT EXISTS (SELECT 1 FROM signature_entitlements e WHERE e.purchase_id = p.id AND e.access_status = 'active')
  UNION ALL
  -- Refunded or disputed, but the entitlement is still active.
  SELECT 'refunded_still_active', p.id, p.payment_status::text, p.amount_cents, p.currency, NULL, p.refunded_at
  FROM signature_purchases p
  WHERE p.payment_status IN ('refunded', 'disputed')
    AND EXISTS (SELECT 1 FROM signature_entitlements e WHERE e.purchase_id = p.id AND e.access_status = 'active')
  UNION ALL
  -- Entitlement issued, but a file failed to generate.
  SELECT 'asset_failed', a.purchase_id, p.payment_status::text, p.amount_cents, p.currency, a.format || ': ' || left(coalesce(a.error, ''), 120), a.updated_at
  FROM signature_assets a JOIN signature_purchases p ON p.id = a.purchase_id
  WHERE a.status = 'failed'
  UNION ALL
  -- More than one purchase paid for the same design (should never happen).
  SELECT 'duplicate_paid_purchase', p.id, p.payment_status::text, p.amount_cents, p.currency, p.signature_design_id::text, p.purchased_at
  FROM signature_purchases p
  WHERE p.payment_status = 'paid'
    AND (SELECT count(*) FROM signature_purchases q WHERE q.signature_design_id = p.signature_design_id AND q.payment_status = 'paid') > 1
  UNION ALL
  -- Downloads that failed in the last 30 days.
  SELECT 'download_failed', e.purchase_id, p.payment_status::text, p.amount_cents, p.currency, d.format || ' ' || d.result, d.downloaded_at
  FROM signature_downloads d
  JOIN signature_entitlements e ON e.id = d.entitlement_id
  JOIN signature_purchases p ON p.id = e.purchase_id
  WHERE d.result NOT IN ('ok') AND d.downloaded_at > now() - interval '30 days';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_studio_reconciliation() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_studio_reconciliation() TO st_app;
--> statement-breakpoint
-- My Signatures: Archive is reversible and separate from Delete. An archived design keeps its
-- purchase and downloads; it just leaves the main list and the signing picker.
ALTER TABLE "signature_designs" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
--> statement-breakpoint
-- PDF signature artwork is a stored purchased file like PNG, SVG and JPEG.
ALTER TABLE "signature_assets" DROP CONSTRAINT IF EXISTS "signature_assets_format";
--> statement-breakpoint
ALTER TABLE "signature_assets" ADD CONSTRAINT "signature_assets_format" CHECK ("format" in ('png', 'svg', 'pdf', 'jpeg'));
