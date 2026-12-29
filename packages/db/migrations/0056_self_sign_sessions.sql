-- Sign for Yourself wizard (staging first): one persistent draft per document, owned by its signer.
-- Placements and values live here while the signer works; they are written to the document's
-- fields when they continue, and the signing itself runs through the normal signing request.
CREATE TABLE "self_sign_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"request_id" uuid REFERENCES "signing_requests"("id") ON DELETE set null,
	"step" text DEFAULT 'upload' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signature" jsonb,
	"initials" jsonb,
	"source_sha256" text,
	"review_required" boolean DEFAULT false NOT NULL,
	"payment_method" text,
	"hold_id" uuid,
	"error" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "self_sign_step" CHECK ("step" in ('upload', 'signature', 'review', 'complete')),
	CONSTRAINT "self_sign_status" CHECK ("status" in ('draft', 'signing', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "self_sign_sessions_document_uq" ON "self_sign_sessions" ("document_id");
--> statement-breakpoint
CREATE INDEX "self_sign_sessions_user_idx" ON "self_sign_sessions" ("user_id", "updated_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "self_sign_sessions" TO st_app;
--> statement-breakpoint
ALTER TABLE "self_sign_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "self_sign_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Only the signer sees or changes their own draft (it can hold their signature artwork).
CREATE POLICY self_sign_sessions_own ON "self_sign_sessions" FOR ALL TO st_app
  USING (user_id = st_current_user() AND st_is_member(workspace_id))
  WITH CHECK (user_id = st_current_user() AND st_is_member(workspace_id));
