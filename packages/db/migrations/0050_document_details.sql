-- Document Details (staging first): an optional description, internal document notes, and
-- durable links between related documents. Notes and links are visible only to people who can
-- view the document(s); linking never changes who can open either document.
ALTER TABLE "documents" ADD COLUMN "description" text;
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_description_len" CHECK ("description" IS NULL OR char_length("description") <= 500);
--> statement-breakpoint
CREATE TABLE "document_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"author_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_notes_len" CHECK (char_length("body") between 1 and 4000)
);
--> statement-breakpoint
CREATE INDEX "document_notes_doc_idx" ON "document_notes" USING btree ("document_id", "created_at");
--> statement-breakpoint
CREATE TABLE "document_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"related_document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"created_by" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_links_not_self" CHECK ("document_id" <> "related_document_id")
);
--> statement-breakpoint
-- One link per pair, whichever side created it.
CREATE UNIQUE INDEX "document_links_pair_uq" ON "document_links" USING btree (least("document_id", "related_document_id"), greatest("document_id", "related_document_id"));
--> statement-breakpoint
CREATE INDEX "document_links_related_idx" ON "document_links" USING btree ("related_document_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "document_notes" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "document_links" TO st_app;
--> statement-breakpoint
ALTER TABLE "document_notes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_notes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_notes_select ON "document_notes" FOR SELECT TO st_app
  USING (st_can_view_document(document_id));
--> statement-breakpoint
CREATE POLICY document_notes_insert ON "document_notes" FOR INSERT TO st_app
  WITH CHECK (author_user_id = st_current_user() AND st_can_view_document(document_id));
--> statement-breakpoint
CREATE POLICY document_notes_update ON "document_notes" FOR UPDATE TO st_app
  USING (author_user_id = st_current_user()) WITH CHECK (author_user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY document_notes_delete ON "document_notes" FOR DELETE TO st_app
  USING (author_user_id = st_current_user());
--> statement-breakpoint
ALTER TABLE "document_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "document_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_links_select ON "document_links" FOR SELECT TO st_app
  USING (st_can_view_document(document_id) AND st_can_view_document(related_document_id));
--> statement-breakpoint
CREATE POLICY document_links_insert ON "document_links" FOR INSERT TO st_app
  WITH CHECK (created_by = st_current_user() AND st_can_view_document(document_id)
    AND st_can_view_document(related_document_id));
--> statement-breakpoint
CREATE POLICY document_links_delete ON "document_links" FOR DELETE TO st_app
  USING (st_can_view_document(document_id) AND st_can_view_document(related_document_id));
