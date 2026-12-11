-- Keep the pay-as-you-go plan's per-request price in step with single_request.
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
    -- The pay-as-you-go plan card shows the per-request price as its extra-request price.
    IF v.product_code = 'single_request' THEN
      UPDATE subscription_plans SET overage_price_cents = v.unit_amount, updated_at = now()
       WHERE code = 'payg';
    END IF;
  END IF;
END $$;
