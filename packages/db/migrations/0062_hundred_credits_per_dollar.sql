-- Founder decision 2026-12-12: 100 Document Credits = $1.00 (1 credit = $0.01). Every amount in
-- credits is multiplied by 100 so every dollar amount stays the same: presets $10-$500 = 1,000-50,000
-- credits, $5 minimum = 500, $1,000 maximum = 100,000, service prices 100-300 credits, plan credits
-- 1,000 / 2,500 / 5,000, signing rewards 100 + 100 per signer. Staging first; historical payments,
-- ledger entries and balances are not changed or converted.

-- 1. Rate versions at 100 credits = $1 (CA$1.40, £0.75, A$1.55 per 100 credits).
INSERT INTO "credit_rate_versions"
  ("currency", "per_100_minor", "min_credits", "max_credits", "packages", "allow_custom", "review_above_credits",
   "status", "note", "published_at", "effective_at")
SELECT r."currency", r."per_100_minor" / 100, r."min_credits" * 100, r."max_credits" * 100,
  (SELECT array_agg(x * 100 ORDER BY x) FROM unnest(r."packages") AS x), r."allow_custom",
  CASE WHEN r."review_above_credits" IS NULL THEN NULL ELSE r."review_above_credits" * 100 END,
  'published', 'Founder decision 2026-12-12: 100 credits = ' ||
    CASE r."currency" WHEN 'USD' THEN '$1.00' WHEN 'CAD' THEN 'CA$1.40' WHEN 'GBP' THEN '£0.75' ELSE 'A$1.55' END || '.',
  now(), now()
FROM "credit_rate_versions" r
WHERE r."status" = 'published' AND r."per_100_minor" >= 1000
  AND coalesce(r."effective_at", r."published_at") <= now();
--> statement-breakpoint
UPDATE "credit_rate_versions" SET "status" = 'retired', "retired_at" = now()
WHERE "status" = 'published' AND "per_100_minor" >= 1000;
--> statement-breakpoint
-- 2. Service prices x100 (units, included amounts and block sizes unchanged); minimum charge stays $1.
INSERT INTO "service_price_versions" ("status", "prices", "min_charge_minor", "note", "published_at", "effective_at")
SELECT 'published',
  (SELECT jsonb_agg(
     e || jsonb_build_object(
       'credits', (e->>'credits')::int * 100,
       'minCredits', coalesce((e->>'minCredits')::int, 0) * 100,
       'additionalCredits', coalesce((e->>'additionalCredits')::int, 0) * 100,
       'marketOverrides', coalesce((SELECT jsonb_object_agg(k, (v::text)::int * 100)
                                    FROM jsonb_each(coalesce(e->'marketOverrides', '{}'::jsonb)) AS m(k, v)), '{}'::jsonb))
     ORDER BY ord)
   FROM jsonb_array_elements(s."prices") WITH ORDINALITY AS t(e, ord)),
  s."min_charge_minor",
  'Founder decision 2026-12-12: 100 credits = $1.00; every service price x100, same dollar price.',
  now(), now()
FROM "service_price_versions" s
WHERE s."status" = 'published' AND coalesce(s."effective_at", s."published_at") <= now()
  AND (SELECT max((e->>'credits')::int) FROM jsonb_array_elements(s."prices") e) < 100
ORDER BY coalesce(s."effective_at", s."published_at") DESC
LIMIT 1;
--> statement-breakpoint
UPDATE "service_price_versions" SET "status" = 'retired', "retired_at" = now()
WHERE "status" = 'published'
  AND (SELECT max((e->>'credits')::int) FROM jsonb_array_elements("prices") e) < 100;
--> statement-breakpoint
-- 3. Plan credits: 1,000 / 2,500 / 5,000 a month ($9.99 / $24.99 / $49.99, rounded up).
INSERT INTO "app_config" ("key", "value", "description", "updated_at")
VALUES ('document_credits.settings', '{"planAllowances":{"starter":1000,"business":2500,"team":5000}}'::jsonb,
  'Document Credits settings', now())
ON CONFLICT ("key") DO UPDATE
SET "value" = "app_config"."value" || jsonb_build_object('planAllowances', '{"starter":1000,"business":2500,"team":5000}'::jsonb),
    "updated_at" = now();
--> statement-breakpoint
-- Saved per-service costs (older settings format) are replaced by the published price list.
UPDATE "app_config" SET "value" = "value" - 'serviceCosts', "updated_at" = now()
WHERE "key" = 'document_credits.settings' AND "value" ? 'serviceCosts';
--> statement-breakpoint
-- 4. Signing rewards: 100 credits ($1) to the requester and to each signer who signs in, at most
-- 2 signers per request; a requester earns at most 2,000 credits ($20) in 30 days.
INSERT INTO "app_config" ("key", "value", "description", "updated_at")
VALUES ('rewards.signing_sign_in', '{}'::jsonb, 'Sign-in signing rewards', now())
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "app_config" SET "value" = "value" || '{"enabled":true,"version":"2026-12-100-per-usd","requesterCredits":100,"recipientCredits":100,"maxRecipientsPerRequest":2,"maxRecipientRewardsPer30Days":5,"maxRequesterCreditsPer30Days":2000}'::jsonb,
  "updated_at" = now()
WHERE "key" = 'rewards.signing_sign_in';
--> statement-breakpoint
-- 5. Plan credits and rewards approved for the new USD rate.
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
