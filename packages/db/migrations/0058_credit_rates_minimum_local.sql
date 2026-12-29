-- Founder decisions (2026-12-12): $5 minimum purchase (500 credits) and local-currency prices.
-- The per-credit rate is unchanged: 10 credits = $0.10 USD. Packages below the minimum are removed.
ALTER TABLE "credit_rate_versions" ALTER COLUMN "min_credits" SET DEFAULT 500;
--> statement-breakpoint
ALTER TABLE "credit_rate_versions" ALTER COLUMN "packages" SET DEFAULT '{500,1000,2500,5000,10000}'::integer[];
--> statement-breakpoint
-- Retire the first USD version (minimum 100), keeping it for payments that reference it.
UPDATE "credit_rate_versions" SET "status" = 'retired', "retired_at" = now()
WHERE "currency" = 'USD' AND "status" = 'published' AND "min_credits" < 500;
--> statement-breakpoint
INSERT INTO "credit_rate_versions" ("currency", "per_100_minor", "min_credits", "packages", "status", "note", "published_at")
SELECT 'USD', 100, 500, '{500,1000,2500,5000,10000}', 'published', 'Approved: 10 credits = $0.10 USD; minimum purchase $5.00 (500 credits).', now()
WHERE NOT EXISTS (SELECT 1 FROM "credit_rate_versions" WHERE "currency" = 'USD' AND "status" = 'published');
--> statement-breakpoint
-- Local prices (approved in principle; amounts are rounded from the USD rate and editable in
-- Founder Admin). Price of 100 credits: CA$1.40, £0.75, A$1.55. Same 500-credit minimum.
INSERT INTO "credit_rate_versions" ("currency", "per_100_minor", "min_credits", "packages", "status", "note", "published_at")
SELECT c, p, 500, '{500,1000,2500,5000,10000}', 'published', n, now()
FROM (VALUES
  ('CAD', 140, 'Local price: 100 credits = CA$1.40 (500-credit minimum = CA$7.00).'),
  ('GBP', 75, 'Local price: 100 credits = £0.75 (500-credit minimum = £3.75).'),
  ('AUD', 155, 'Local price: 100 credits = A$1.55 (500-credit minimum = A$7.75).')
) AS v(c, p, n)
WHERE NOT EXISTS (SELECT 1 FROM "credit_rate_versions" r WHERE r."currency" = v.c AND r."status" = 'published');
