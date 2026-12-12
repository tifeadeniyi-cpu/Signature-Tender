-- Sign-in signing rewards (staging first).
--
-- Universal Document Credits: a separate ledger from the per-request signing credits in
-- credit_ledger (1 signing credit = 1 request). Document Credits have a $0.01 reference value.
-- Only the billing system may write here; this migration adds the promotional pool used by the
-- sign-in reward. Spending these credits arrives with the Billing & Credits work.
CREATE TYPE "document_credit_pool" AS ENUM ('purchased', 'subscription', 'promotional', 'legacy');
--> statement-breakpoint
CREATE TABLE "document_credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE restrict,
	"pool" "document_credit_pool" NOT NULL,
	"delta" integer NOT NULL,
	"entry_type" text NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"idempotency_key" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_credit_ledger_delta_nonzero" CHECK ("delta" <> 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "document_credit_ledger_idem_uq" ON "document_credit_ledger" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "document_credit_ledger_ws_idx" ON "document_credit_ledger" USING btree ("workspace_id", "seq");
--> statement-breakpoint
CREATE TYPE "signing_reward_status" AS ENUM ('pending', 'eligible', 'issued', 'rejected', 'reversed');
--> statement-breakpoint
-- One row per (request, recipient, beneficiary role): who would be rewarded, and what happened.
CREATE TABLE "signing_reward_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL REFERENCES "signing_requests"("id") ON DELETE restrict,
	"recipient_id" uuid NOT NULL REFERENCES "request_recipients"("id") ON DELETE restrict,
	"beneficiary_role" text NOT NULL,
	"beneficiary_user_id" text REFERENCES "user"("id") ON DELETE set null,
	"beneficiary_workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE restrict,
	"credits" integer NOT NULL,
	"status" "signing_reward_status" NOT NULL,
	"reason" text,
	"policy_version" text NOT NULL,
	"ledger_entry_id" uuid REFERENCES "document_credit_ledger"("id") ON DELETE restrict,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_at" timestamp with time zone,
	CONSTRAINT "signing_reward_role" CHECK ("beneficiary_role" in ('requester', 'recipient'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "signing_reward_events_idem_uq" ON "signing_reward_events" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "signing_reward_events_request_idx" ON "signing_reward_events" USING btree ("request_id");
--> statement-breakpoint
CREATE INDEX "signing_reward_events_user_idx" ON "signing_reward_events" USING btree ("beneficiary_user_id", "created_at");
--> statement-breakpoint
-- The verified account that signed (only when the request required signing in).
ALTER TABLE "request_recipients" ADD COLUMN "signed_in_user_id" text REFERENCES "user"("id") ON DELETE set null;
--> statement-breakpoint
GRANT SELECT, INSERT ON "document_credit_ledger" TO st_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE "document_credit_ledger_seq_seq" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "signing_reward_events" TO st_app;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_credit_ledger" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_credit_ledger_select ON "document_credit_ledger" FOR SELECT TO st_app
  USING (st_is_billing_system() OR st_can_view_balance(workspace_id));
--> statement-breakpoint
CREATE POLICY document_credit_ledger_insert ON "document_credit_ledger" FOR INSERT TO st_app
  WITH CHECK (st_is_billing_system());
--> statement-breakpoint
ALTER TABLE "signing_reward_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signing_reward_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY signing_reward_events_select ON "signing_reward_events" FOR SELECT TO st_app
  USING (st_is_billing_system() OR beneficiary_user_id = st_current_user()
    OR (beneficiary_workspace_id IS NOT NULL AND st_can_view_balance(beneficiary_workspace_id)));
--> statement-breakpoint
CREATE POLICY signing_reward_events_write ON "signing_reward_events" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
-- Records the signed-in account on a recipient, only when that account's verified email is the
-- recipient's address. Called by the signing page after the signer completes.
CREATE OR REPLACE FUNCTION st_mark_signer_account(p_token_hash text, p_user text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  UPDATE request_recipients r SET signed_in_user_id = p_user
  FROM "user" u
  WHERE r.token_hash = p_token_hash AND u.id = p_user AND u.email_verified
    AND lower(u.email) = lower(r.email) AND r.signed_in_user_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_mark_signer_account(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_mark_signer_account(text, text) TO st_app;
--> statement-breakpoint
-- What the reward evaluation needs about one request, for the billing system only.
CREATE OR REPLACE FUNCTION st_signing_reward_facts(p_request uuid)
RETURNS TABLE (
  request_status text, require_sign_in boolean, is_test boolean, sent_by text, workspace_id uuid,
  recipient_id uuid, role text, recipient_status text, signed_in_user_id text, recipient_workspace uuid
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT st_is_billing_system() THEN
    RAISE EXCEPTION 'st_signing_reward_facts is for the billing system' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT sr.status::text, coalesce((sr.settings->>'requireAccountSignIn')::boolean, false), sr.is_test,
           sr.sent_by, sr.workspace_id, rr.id, rr.role::text, rr.status::text, rr.signed_in_user_id,
           (SELECT w.id FROM workspaces w WHERE w.created_by = rr.signed_in_user_id ORDER BY w.created_at, w.id LIMIT 1)
    FROM signing_requests sr JOIN request_recipients rr ON rr.request_id = sr.id
    WHERE sr.id = p_request
    ORDER BY rr.signing_order, rr.id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_signing_reward_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_signing_reward_facts(uuid) TO st_app;
