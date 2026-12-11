-- Row-level security for global pricing. Published prices and the market list are public (the
-- pricing page shows them). Drafts, exchange rates and pricing history are for staff with
-- settings.manage (who change prices) or revenue.view (who report on them). The billing system
-- can read every version, to charge the terms a customer signed up on.
GRANT SELECT, INSERT, UPDATE ON "pricing_regions", "pricing_markets", "price_versions" TO st_app;
--> statement-breakpoint
GRANT DELETE ON "price_versions" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "fx_rates", "pricing_audit_events", "pricing_imports" TO st_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE "pricing_audit_events_seq_seq" TO st_app;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION st_pricing_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT st_is_platform_admin() AND st_admin_has('settings.manage');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_pricing_reader() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT st_is_platform_admin()
    AND (st_admin_has('settings.manage') OR st_admin_has('revenue.view') OR st_admin_has('audit.view'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_pricing_staff(), st_pricing_reader() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_pricing_staff(), st_pricing_reader() TO st_app;
--> statement-breakpoint

ALTER TABLE "pricing_regions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pricing_regions_select ON "pricing_regions" FOR SELECT TO st_app USING (true);
--> statement-breakpoint
CREATE POLICY pricing_regions_insert ON "pricing_regions" FOR INSERT TO st_app WITH CHECK (st_pricing_staff());
--> statement-breakpoint
CREATE POLICY pricing_regions_update ON "pricing_regions" FOR UPDATE TO st_app
  USING (st_pricing_staff()) WITH CHECK (st_pricing_staff());
--> statement-breakpoint

ALTER TABLE "pricing_markets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pricing_markets_select ON "pricing_markets" FOR SELECT TO st_app USING (true);
--> statement-breakpoint
CREATE POLICY pricing_markets_insert ON "pricing_markets" FOR INSERT TO st_app WITH CHECK (st_pricing_staff());
--> statement-breakpoint
CREATE POLICY pricing_markets_update ON "pricing_markets" FOR UPDATE TO st_app
  USING (st_pricing_staff()) WITH CHECK (st_pricing_staff());
--> statement-breakpoint

ALTER TABLE "price_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY price_versions_select ON "price_versions" FOR SELECT TO st_app
  USING (status IN ('active', 'scheduled', 'superseded') OR st_is_billing_system() OR st_pricing_reader());
--> statement-breakpoint
CREATE POLICY price_versions_insert ON "price_versions" FOR INSERT TO st_app
  WITH CHECK (st_pricing_staff() AND status IN ('draft', 'pending_approval'));
--> statement-breakpoint
CREATE POLICY price_versions_update ON "price_versions" FOR UPDATE TO st_app
  USING (st_pricing_staff() OR st_is_billing_system())
  WITH CHECK (st_pricing_staff() OR st_is_billing_system());
--> statement-breakpoint

CREATE POLICY price_versions_delete ON "price_versions" FOR DELETE TO st_app
  USING (st_pricing_staff() AND status = 'draft');
--> statement-breakpoint

-- A price is fixed once it leaves draft: only its status, approval and end date may change after
-- that, so anything that points at a version always sees the terms that applied.
CREATE OR REPLACE FUNCTION st_price_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.product_code IS DISTINCT FROM OLD.product_code
    OR NEW.scope IS DISTINCT FROM OLD.scope
    OR NEW.country_code IS DISTINCT FROM OLD.country_code
    OR NEW.region_code IS DISTINCT FROM OLD.region_code
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.unit_amount IS DISTINCT FROM OLD.unit_amount
    OR NEW.credits IS DISTINCT FROM OLD.credits
    OR NEW.included_requests IS DISTINCT FROM OLD.included_requests
    OR NEW.overage_amount IS DISTINCT FROM OLD.overage_amount
    OR NEW.billing_interval IS DISTINCT FROM OLD.billing_interval) THEN
    RAISE EXCEPTION 'price version % is no longer a draft and cannot be edited', OLD.id
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('superseded', 'archived') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'price version % is closed', OLD.id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER price_versions_guard BEFORE UPDATE ON "price_versions"
  FOR EACH ROW EXECUTE FUNCTION st_price_version_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_price_version_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'only draft prices can be deleted' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER price_versions_no_delete BEFORE DELETE ON "price_versions"
  FOR EACH ROW EXECUTE FUNCTION st_price_version_no_delete();
--> statement-breakpoint

ALTER TABLE "fx_rates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY fx_rates_select ON "fx_rates" FOR SELECT TO st_app
  USING (st_pricing_reader() OR st_is_billing_system());
--> statement-breakpoint
CREATE POLICY fx_rates_insert ON "fx_rates" FOR INSERT TO st_app WITH CHECK (st_pricing_staff());
--> statement-breakpoint

ALTER TABLE "pricing_imports" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pricing_imports_select ON "pricing_imports" FOR SELECT TO st_app USING (st_pricing_reader());
--> statement-breakpoint
CREATE POLICY pricing_imports_insert ON "pricing_imports" FOR INSERT TO st_app
  WITH CHECK (st_pricing_staff() AND imported_by = st_current_user());
--> statement-breakpoint

ALTER TABLE "pricing_audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pricing_audit_select ON "pricing_audit_events" FOR SELECT TO st_app
  USING (st_pricing_reader());
--> statement-breakpoint
CREATE POLICY pricing_audit_insert ON "pricing_audit_events" FOR INSERT TO st_app
  WITH CHECK ((st_pricing_staff() AND actor_user_id = st_current_user()) OR st_is_billing_system());
--> statement-breakpoint
CREATE OR REPLACE FUNCTION st_pricing_audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'pricing_audit_events is append-only' USING ERRCODE = '42501';
END $$;
--> statement-breakpoint
CREATE TRIGGER pricing_audit_no_change BEFORE UPDATE OR DELETE ON "pricing_audit_events"
  FOR EACH ROW EXECUTE FUNCTION st_pricing_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER pricing_audit_no_truncate BEFORE TRUNCATE ON "pricing_audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION st_pricing_audit_immutable();
--> statement-breakpoint

-- Publishing a global USD price also updates the legacy price tables that checkout reads today,
-- so the site and checkout show the published price. Existing subscribers keep the plan version
-- saved on their billing account (billing_accounts.plan_price_version_id).
CREATE OR REPLACE FUNCTION st_pricing_sync_legacy(p_version uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v price_versions%ROWTYPE;
  plan_code text;
BEGIN
  IF NOT (st_pricing_staff() OR st_is_billing_system()) THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM price_versions WHERE id = p_version;
  IF NOT FOUND OR v.status <> 'active' OR v.scope <> 'global' OR v.currency <> 'USD' THEN
    RETURN;
  END IF;
  IF v.product_code ~ '^plan:[a-z_]+:month$' THEN
    plan_code := split_part(v.product_code, ':', 2);
    UPDATE subscription_plans
       SET monthly_price_cents = v.unit_amount,
           included_requests = v.included_requests,
           overage_price_cents = v.overage_amount,
           updated_at = now()
     WHERE code = plan_code AND NOT is_custom;
  ELSIF v.product_code = 'single_request' OR v.product_code ~ '^bundle_[0-9]+$' THEN
    UPDATE prices
       SET amount_cents = v.unit_amount,
           credits = coalesce(v.credits, credits),
           updated_at = now()
     WHERE code = v.product_code;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_pricing_sync_legacy(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_pricing_sync_legacy(uuid) TO st_app;
