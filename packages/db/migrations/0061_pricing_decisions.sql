-- Founder decisions, 2026-12-12 (staging first; reaches production only with the founder's merge):
-- plan credits at 1 credit = $1.00 (Starter 10, Business 25, Team 50 a month), signing rewards
-- rebuilt for the new rate and approved, a purchase maximum of $1,000 (larger amounts by contacting support),
-- and a Founder Admin setting for Stripe Tax at checkout (off until Stripe Tax is configured).
-- Historical payments, ledger entries and balances are not changed.

-- 1. New rate versions with the new limits; the previous versions retire (kept in history).
INSERT INTO "credit_rate_versions"
  ("currency", "per_100_minor", "min_credits", "max_credits", "packages", "allow_custom", "review_above_credits",
   "status", "note", "published_at", "effective_at")
SELECT r."currency", r."per_100_minor", r."min_credits", 1000, r."packages", r."allow_custom", NULL,
  'published', 'Founder decision 2026-12-12: maximum 1,000 credits per purchase; larger purchases through support.', now(), now()
FROM "credit_rate_versions" r
WHERE r."status" = 'published' AND r."per_100_minor" >= 1000
  AND (r."max_credits" <> 1000 OR r."review_above_credits" IS NOT NULL)
  AND coalesce(r."effective_at", r."published_at") <= now();
--> statement-breakpoint
UPDATE "credit_rate_versions" SET "status" = 'retired', "retired_at" = now()
WHERE "status" = 'published' AND ("max_credits" <> 1000 OR "review_above_credits" IS NOT NULL);
--> statement-breakpoint
-- 2. Plan credits at the new rate (monthly price / $1 per credit, rounded up).
INSERT INTO "app_config" ("key", "value", "description", "updated_at")
VALUES ('document_credits.settings', '{"planAllowances":{"starter":10,"business":25,"team":50}}'::jsonb,
  'Document Credits settings', now())
ON CONFLICT ("key") DO UPDATE
SET "value" = "app_config"."value" || jsonb_build_object('planAllowances', '{"starter":10,"business":25,"team":50}'::jsonb),
    "updated_at" = now();
--> statement-breakpoint
-- 3. Signing rewards for the new rate: 1 credit to the requester and 1 to each signer who signs in,
-- for at most 2 signers per request, so a request never returns more than it cost (2 credits).
INSERT INTO "app_config" ("key", "value", "description", "updated_at")
VALUES ('rewards.signing_sign_in', '{}'::jsonb, 'Sign-in signing rewards', now())
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "app_config" SET "value" = "value" || '{"enabled":true,"version":"2026-12-rate-1usd","requesterCredits":1,"recipientCredits":1,"maxRecipientsPerRequest":2,"maxRecipientRewardsPer30Days":5,"maxRequesterCreditsPer30Days":20}'::jsonb,
  "updated_at" = now()
WHERE "key" = 'rewards.signing_sign_in';
--> statement-breakpoint
-- 4. Both approved for the USD rate now in force.
INSERT INTO "app_config" ("key", "value", "description", "updated_at")
SELECT 'pricing.approvals',
  jsonb_build_object('allowancesRateId', r."id", 'rewardsRateId', r."id",
    'allowancesApprovedAt', now(), 'rewardsApprovedAt', now()),
  'Founder Admin settings', now()
FROM "credit_rate_versions" r
WHERE r."currency" = 'USD' AND r."status" = 'published' AND coalesce(r."effective_at", r."published_at") <= now()
ORDER BY coalesce(r."effective_at", r."published_at") DESC
LIMIT 1
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updated_at" = now();
--> statement-breakpoint
-- 5. Founder Admin may save the Stripe Tax setting.
CREATE OR REPLACE FUNCTION st_tools_save_settings(p_key text, p_settings jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_platform_admin() THEN
    RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
  END IF;
  IF p_key NOT IN ('document_tools.admin', 'providers.settings', 'pricing.approvals', 'rewards.signing_sign_in', 'billing.tax') THEN
    RAISE EXCEPTION 'unknown settings key' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app_config (key, value, description, updated_at)
  VALUES (p_key, p_settings, 'Founder Admin settings', now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (NULL, st_current_user(), 'admin.settings_updated', 'app_config', p_key, p_settings);
END $$;
