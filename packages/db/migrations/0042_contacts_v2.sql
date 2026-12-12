-- Contacts v2 (staging first): richer contact fields, external organizations, groups, per-person
-- favorites, internal notes, a contact activity log, and durable links from signing recipients to
-- the contact they came from. Every child row is visible only when its parent contact is (the
-- contacts policy decides), so private contacts stay private everywhere.
ALTER TABLE "contacts"
  ADD COLUMN "first_name" text,
  ADD COLUMN "last_name" text,
  ADD COLUMN "department" text,
  ADD COLUMN "address" text,
  ADD COLUMN "website" text,
  ADD COLUMN "preferred_language" text,
  ADD COLUMN "timezone" text,
  ADD COLUMN "preferred_method" text,
  ADD COLUMN "extra_emails" text[] DEFAULT '{}'::text[] NOT NULL,
  ADD COLUMN "extra_phones" text[] DEFAULT '{}'::text[] NOT NULL,
  ADD COLUMN "source" text DEFAULT 'manual' NOT NULL,
  ADD COLUMN "source_record_id" text,
  ADD COLUMN "created_by" text REFERENCES "user"("id") ON DELETE set null,
  ADD COLUMN "updated_by" text REFERENCES "user"("id") ON DELETE set null,
  ADD COLUMN "merged_into_contact_id" uuid REFERENCES "contacts"("id") ON DELETE set null;
--> statement-breakpoint
CREATE TABLE "contact_organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"name" text NOT NULL,
	"industry" text,
	"website" text,
	"email" text,
	"phone" text,
	"address" text,
	"country" text,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_organizations_name_len" CHECK (char_length("name") between 1 and 160)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "contact_organizations_name_uq" ON "contact_organizations" USING btree ("workspace_id", lower("name"));
--> statement-breakpoint
CREATE TABLE "contact_organization_links" (
	"contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE cascade,
	"organization_id" uuid NOT NULL REFERENCES "contact_organizations"("id") ON DELETE cascade,
	"role" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("contact_id", "organization_id")
);
--> statement-breakpoint
CREATE INDEX "contact_org_links_org_idx" ON "contact_organization_links" USING btree ("organization_id");
--> statement-breakpoint
CREATE TABLE "contact_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"name" text NOT NULL,
	"description" text,
	"color" text,
	"visibility" "contact_visibility" DEFAULT 'shared' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_groups_name_len" CHECK (char_length("name") between 1 and 60)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "contact_groups_name_uq" ON "contact_groups" USING btree ("workspace_id", (case when "visibility" = 'private' then "owner_user_id" else '' end), lower("name"));
--> statement-breakpoint
CREATE TABLE "contact_group_members" (
	"group_id" uuid NOT NULL REFERENCES "contact_groups"("id") ON DELETE cascade,
	"contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE cascade,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("group_id", "contact_id")
);
--> statement-breakpoint
CREATE INDEX "contact_group_members_contact_idx" ON "contact_group_members" USING btree ("contact_id");
--> statement-breakpoint
CREATE TABLE "contact_favorites" (
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
	"contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE cascade,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("user_id", "contact_id")
);
--> statement-breakpoint
CREATE TABLE "contact_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE cascade,
	"author_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE restrict,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_notes_len" CHECK (char_length("body") between 1 and 4000)
);
--> statement-breakpoint
CREATE INDEX "contact_notes_contact_idx" ON "contact_notes" USING btree ("contact_id", "created_at");
--> statement-breakpoint
CREATE TABLE "contact_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE cascade,
	"actor_user_id" text REFERENCES "user"("id") ON DELETE set null,
	"event" text NOT NULL,
	"related_type" text,
	"related_id" text,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "contact_activity_contact_idx" ON "contact_activity" USING btree ("contact_id", "created_at");
--> statement-breakpoint
-- Durable links from a recipient to the saved contact it was chosen from. The recipient keeps its
-- own name and email, so editing the contact later never rewrites what was sent or signed.
ALTER TABLE "document_recipients" ADD COLUMN "contact_id" uuid REFERENCES "contacts"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "request_recipients" ADD COLUMN "contact_id" uuid REFERENCES "contacts"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX "document_recipients_contact_idx" ON "document_recipients" USING btree ("contact_id") WHERE contact_id is not null;
--> statement-breakpoint
CREATE INDEX "request_recipients_contact_idx" ON "request_recipients" USING btree ("contact_id") WHERE contact_id is not null;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "contact_organizations", "contact_organization_links", "contact_groups", "contact_group_members", "contact_favorites", "contact_notes" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "contact_activity" TO st_app;
--> statement-breakpoint
-- Activity text is never edited; only a merge may move entries to the surviving contact.
GRANT UPDATE ("contact_id") ON "contact_activity" TO st_app;
--> statement-breakpoint
ALTER TABLE "contact_organizations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_organizations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_organizations_select ON "contact_organizations" FOR SELECT TO st_app
  USING (st_has_permission(workspace_id, 'contacts.view'));
--> statement-breakpoint
CREATE POLICY contact_organizations_write ON "contact_organizations" FOR ALL TO st_app
  USING (st_has_permission(workspace_id, 'contacts.manage'))
  WITH CHECK (st_has_permission(workspace_id, 'contacts.manage'));
--> statement-breakpoint
ALTER TABLE "contact_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_groups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_groups_select ON "contact_groups" FOR SELECT TO st_app
  USING (st_has_permission(workspace_id, 'contacts.view')
    AND (visibility = 'shared' OR owner_user_id = st_current_user()));
--> statement-breakpoint
CREATE POLICY contact_groups_write ON "contact_groups" FOR ALL TO st_app
  USING (st_has_permission(workspace_id, 'contacts.manage')
    AND (visibility = 'shared' OR owner_user_id = st_current_user()))
  WITH CHECK (st_has_permission(workspace_id, 'contacts.manage')
    AND (visibility = 'shared' OR owner_user_id = st_current_user()));
--> statement-breakpoint
-- Child rows follow their contact (and group/organization) visibility through the parent policies.
ALTER TABLE "contact_organization_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_organization_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_org_links_all ON "contact_organization_links" FOR ALL TO st_app
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id)
    AND EXISTS (SELECT 1 FROM contact_organizations o WHERE o.id = organization_id))
  WITH CHECK (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id
      AND st_has_permission(c.workspace_id, 'contacts.manage'))
    AND EXISTS (SELECT 1 FROM contact_organizations o JOIN contacts c ON c.id = contact_id
      WHERE o.id = organization_id AND o.workspace_id = c.workspace_id));
--> statement-breakpoint
ALTER TABLE "contact_group_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_group_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_group_members_all ON "contact_group_members" FOR ALL TO st_app
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id)
    AND EXISTS (SELECT 1 FROM contact_groups g WHERE g.id = group_id))
  WITH CHECK (EXISTS (SELECT 1 FROM contact_groups g JOIN contacts c ON c.id = contact_id
      WHERE g.id = group_id AND g.workspace_id = c.workspace_id
        AND st_has_permission(c.workspace_id, 'contacts.manage')));
--> statement-breakpoint
ALTER TABLE "contact_favorites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_favorites" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_favorites_owner ON "contact_favorites" FOR ALL TO st_app
  USING (user_id = st_current_user())
  WITH CHECK (user_id = st_current_user() AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id));
--> statement-breakpoint
ALTER TABLE "contact_notes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_notes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_notes_select ON "contact_notes" FOR SELECT TO st_app
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id));
--> statement-breakpoint
CREATE POLICY contact_notes_insert ON "contact_notes" FOR INSERT TO st_app
  WITH CHECK (author_user_id = st_current_user() AND EXISTS (SELECT 1 FROM contacts c
    WHERE c.id = contact_id AND st_has_permission(c.workspace_id, 'contacts.manage')));
--> statement-breakpoint
CREATE POLICY contact_notes_update ON "contact_notes" FOR UPDATE TO st_app
  USING (author_user_id = st_current_user()) WITH CHECK (author_user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY contact_notes_delete ON "contact_notes" FOR DELETE TO st_app
  USING (author_user_id = st_current_user() OR EXISTS (SELECT 1 FROM contacts c
    WHERE c.id = contact_id AND st_has_permission(c.workspace_id, 'contacts.manage')));
--> statement-breakpoint
ALTER TABLE "contact_activity" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_activity" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_activity_select ON "contact_activity" FOR SELECT TO st_app
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id));
--> statement-breakpoint
CREATE POLICY contact_activity_insert ON "contact_activity" FOR INSERT TO st_app
  WITH CHECK ((actor_user_id IS NULL OR actor_user_id = st_current_user())
    AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id));
--> statement-breakpoint
CREATE POLICY contact_activity_merge ON "contact_activity" FOR UPDATE TO st_app
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id
    AND st_has_permission(c.workspace_id, 'contacts.manage')))
  WITH CHECK (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_id
    AND st_has_permission(c.workspace_id, 'contacts.manage')));
