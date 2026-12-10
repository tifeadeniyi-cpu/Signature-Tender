-- Prompt people to protect their account with two-factor sign-in or a passkey once they have
-- signed in a few times. `sign_in_count` counts new sign-ins (one per session created);
-- `security_prompt_snoozed_until` records "Remind me later".
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "sign_in_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "security_prompt_snoozed_until" timestamp with time zone;
--> statement-breakpoint
-- Existing accounts start from the sign-ins still on record (signed-out sessions are deleted, so
-- this can undercount but never overcounts).
UPDATE "user" u SET "sign_in_count" = s.n
FROM (SELECT user_id, count(*)::int AS n FROM "session" GROUP BY user_id) s
WHERE s.user_id = u.id AND u."sign_in_count" < s.n;
