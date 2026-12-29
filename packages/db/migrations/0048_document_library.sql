-- Documents library (staging): personal folders and per-person document state (starred,
-- folder, last opened). Rows belong to one person and are never visible to anyone else.
CREATE TABLE "document_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_folders_name_len" CHECK (char_length("name") between 1 and 80)
);
--> statement-breakpoint
CREATE INDEX "document_folders_owner_idx" ON "document_folders" USING btree ("workspace_id","owner_user_id");
--> statement-breakpoint
CREATE TABLE "document_user_state" (
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"starred" boolean DEFAULT false NOT NULL,
	"folder_id" uuid REFERENCES "document_folders"("id") ON DELETE set null,
	"last_viewed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "document_user_state_pk" ON "document_user_state" USING btree ("user_id","document_id");
--> statement-breakpoint
CREATE INDEX "document_user_state_folder_idx" ON "document_user_state" USING btree ("user_id","folder_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "document_folders", "document_user_state" TO st_app;
--> statement-breakpoint
ALTER TABLE "document_folders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_folders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_folders_owner ON "document_folders" FOR ALL TO st_app
  USING (owner_user_id = st_current_user() AND st_is_member(workspace_id))
  WITH CHECK (owner_user_id = st_current_user() AND st_is_member(workspace_id));
--> statement-breakpoint
ALTER TABLE "document_user_state" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_user_state" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_user_state_owner ON "document_user_state" FOR ALL TO st_app
  USING (user_id = st_current_user())
  WITH CHECK (
    user_id = st_current_user()
    AND st_can_view_document(document_id)
    AND (folder_id IS NULL OR EXISTS (
      SELECT 1 FROM document_folders f
      WHERE f.id = document_user_state.folder_id AND f.owner_user_id = st_current_user()
    ))
  );
