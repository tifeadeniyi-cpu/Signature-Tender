-- Document Tools (staging): working sessions and processing runs. See docs/operations/document-tools.md.
CREATE TABLE "document_tool_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"tool" text NOT NULL,
	"operation" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"input_files" integer DEFAULT 0 NOT NULL,
	"input_bytes" bigint DEFAULT 0 NOT NULL,
	"input_pages" integer DEFAULT 0 NOT NULL,
	"output_bytes" bigint,
	"output_pages" integer,
	"output_files" integer,
	"duration_ms" integer,
	"credits_quoted" integer DEFAULT 0 NOT NULL,
	"credits_charged" integer DEFAULT 0 NOT NULL,
	"cost_estimate_micros" integer,
	"provider" text DEFAULT 'built_in' NOT NULL,
	"error_category" text,
	"error_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "document_tool_operations_status" CHECK ("document_tool_operations"."status" in ('succeeded', 'failed')),
	CONSTRAINT "document_tool_operations_credits_nonneg" CHECK ("document_tool_operations"."credits_charged" >= 0)
);
--> statement-breakpoint
CREATE TABLE "document_tool_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"tool" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"title" text DEFAULT 'Untitled' NOT NULL,
	"source_document_id" uuid,
	"inputs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"draft" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb,
	"saved_document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_saved_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "document_tool_sessions_status" CHECK ("document_tool_sessions"."status" in ('active', 'completed', 'abandoned')),
	CONSTRAINT "document_tool_sessions_title_len" CHECK (char_length("document_tool_sessions"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD CONSTRAINT "document_tool_operations_session_id_document_tool_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."document_tool_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD CONSTRAINT "document_tool_operations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD CONSTRAINT "document_tool_operations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" ADD CONSTRAINT "document_tool_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" ADD CONSTRAINT "document_tool_sessions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" ADD CONSTRAINT "document_tool_sessions_source_document_id_documents_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" ADD CONSTRAINT "document_tool_sessions_saved_document_id_documents_id_fk" FOREIGN KEY ("saved_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "document_tool_operations_session_idx" ON "document_tool_operations" USING btree ("session_id","created_at");
--> statement-breakpoint
CREATE INDEX "document_tool_operations_ws_idx" ON "document_tool_operations" USING btree ("workspace_id","created_by","created_at");
--> statement-breakpoint
CREATE INDEX "document_tool_operations_tool_idx" ON "document_tool_operations" USING btree ("tool","created_at");
--> statement-breakpoint
CREATE INDEX "document_tool_sessions_owner_idx" ON "document_tool_sessions" USING btree ("workspace_id","created_by","updated_at");
--> statement-breakpoint
CREATE INDEX "document_tool_sessions_expiry_idx" ON "document_tool_sessions" USING btree ("expires_at");
--> statement-breakpoint
-- Row-level security: a session and its runs are visible only to the person who created them,
-- while they can still create documents in that workspace. No delete grant: sessions are
-- soft-deleted and their working files removed by the cleanup job.
GRANT SELECT, INSERT, UPDATE ON "document_tool_sessions" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "document_tool_operations" TO st_app;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_tool_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_tool_sessions_owner ON "document_tool_sessions" FOR ALL TO st_app
  USING (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'))
  WITH CHECK (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'));
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_tool_operations_select ON "document_tool_operations" FOR SELECT TO st_app
  USING (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'));
--> statement-breakpoint
CREATE POLICY document_tool_operations_insert ON "document_tool_operations" FOR INSERT TO st_app
  WITH CHECK (
    created_by = st_current_user()
    AND st_has_permission(workspace_id, 'documents.create')
    AND EXISTS (
      SELECT 1 FROM document_tool_sessions s
      WHERE s.id = document_tool_operations.session_id AND s.created_by = st_current_user() AND s.workspace_id = document_tool_operations.workspace_id
    )
  );
