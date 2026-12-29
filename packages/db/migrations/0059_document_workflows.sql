-- Document Workspace (staging first): chain several Document Tools on one document. Workflows and
-- their steps belong to their creator; presets can be personal or shared with the workspace.
-- Renumber at merge time: production already used 0040-0043 for other work.
CREATE TABLE "document_workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE restrict,
	"created_by" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"title" text DEFAULT 'Untitled' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"source_document_id" uuid REFERENCES "documents"("id") ON DELETE set null,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ui_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"saved_document_id" uuid REFERENCES "documents"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "document_workflows_status" CHECK ("status" in ('draft', 'running', 'partial', 'completed', 'failed')),
	CONSTRAINT "document_workflows_title_len" CHECK (char_length("title") between 1 and 200)
);
--> statement-breakpoint
CREATE INDEX "document_workflows_owner_idx" ON "document_workflows" ("workspace_id","created_by","updated_at");
--> statement-breakpoint
CREATE INDEX "document_workflows_expiry_idx" ON "document_workflows" ("expires_at");
--> statement-breakpoint
CREATE TABLE "document_workflow_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL REFERENCES "document_workflows"("id") ON DELETE cascade,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE restrict,
	"created_by" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"position" integer NOT NULL,
	"tool" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"input" jsonb NOT NULL,
	"extra_input_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"session_id" uuid REFERENCES "document_tool_sessions"("id") ON DELETE set null,
	"status" text DEFAULT 'pending' NOT NULL,
	"completed_fingerprint" text,
	"last_operation_id" uuid,
	"credits_quoted" integer DEFAULT 0 NOT NULL,
	"credits_charged" integer DEFAULT 0 NOT NULL,
	"input_files" integer DEFAULT 0 NOT NULL,
	"input_pages" integer DEFAULT 0 NOT NULL,
	"output_files" integer DEFAULT 0 NOT NULL,
	"error_category" text,
	"error_message" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_workflow_steps_status" CHECK ("status" in ('pending', 'running', 'completed', 'failed')),
	CONSTRAINT "document_workflow_steps_position" CHECK ("position" between 0 and 99)
);
--> statement-breakpoint
CREATE INDEX "document_workflow_steps_workflow_idx" ON "document_workflow_steps" ("workflow_id","position");
--> statement-breakpoint
CREATE TABLE "document_workflow_presets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"created_by" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"scope" text DEFAULT 'personal' NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "document_workflow_presets_scope" CHECK ("scope" in ('personal', 'workspace')),
	CONSTRAINT "document_workflow_presets_name_len" CHECK (char_length("name") between 1 and 80)
);
--> statement-breakpoint
CREATE INDEX "document_workflow_presets_ws_idx" ON "document_workflow_presets" ("workspace_id","scope");
--> statement-breakpoint
CREATE UNIQUE INDEX "document_workflow_presets_name_idx" ON "document_workflow_presets" ("workspace_id","created_by","name") WHERE "deleted_at" is null;
--> statement-breakpoint
-- Usage records: tool runs made as workflow steps point back to the workflow and step.
ALTER TABLE "document_tool_operations" ADD COLUMN "workflow_id" uuid REFERENCES "document_workflows"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "document_tool_operations" ADD COLUMN "workflow_step_id" uuid REFERENCES "document_workflow_steps"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX "document_tool_operations_workflow_idx" ON "document_tool_operations" ("workflow_id");
--> statement-breakpoint
-- Row-level security. Workflows and steps: only the creator, while they can create documents in
-- the workspace (same rule as tool sessions). No delete grant on workflows: they are soft-deleted.
GRANT SELECT, INSERT, UPDATE ON "document_workflows" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "document_workflow_steps" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "document_workflow_presets" TO st_app;
--> statement-breakpoint
ALTER TABLE "document_workflows" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_workflows" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_workflows_owner ON "document_workflows" FOR ALL TO st_app
  USING (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'))
  WITH CHECK (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'));
--> statement-breakpoint
ALTER TABLE "document_workflow_steps" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_workflow_steps" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_workflow_steps_owner ON "document_workflow_steps" FOR ALL TO st_app
  USING (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'))
  WITH CHECK (
    created_by = st_current_user()
    AND st_has_permission(workspace_id, 'documents.create')
    AND EXISTS (
      SELECT 1 FROM document_workflows w
      WHERE w.id = document_workflow_steps.workflow_id AND w.created_by = st_current_user() AND w.workspace_id = document_workflow_steps.workspace_id
    )
  );
--> statement-breakpoint
ALTER TABLE "document_workflow_presets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_workflow_presets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_workflow_presets_read ON "document_workflow_presets" FOR SELECT TO st_app
  USING (
    st_has_permission(workspace_id, 'documents.create')
    AND (created_by = st_current_user() OR scope = 'workspace')
  );
--> statement-breakpoint
CREATE POLICY document_workflow_presets_insert ON "document_workflow_presets" FOR INSERT TO st_app
  WITH CHECK (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'));
--> statement-breakpoint
CREATE POLICY document_workflow_presets_update ON "document_workflow_presets" FOR UPDATE TO st_app
  USING (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'))
  WITH CHECK (created_by = st_current_user() AND st_has_permission(workspace_id, 'documents.create'));
--> statement-breakpoint
-- The Document Workspace switch: on outside production only (new databases get it from the seed).
INSERT INTO "feature_flags" ("key", "description", "enabled", "environments")
VALUES ('document_workspace_enabled', 'Document Workspace: chain several Document Tools on one upload (workflows, presets). Staging only.', true, '{development,test,staging}'::text[])
ON CONFLICT ("key") DO NOTHING;
