import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  bigint,
  index,
  uniqueIndex,
  pgEnum,
  check,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { workspaces, workspaceMemberships, roles } from './tenancy';

/**
 * Phase 6 (spec Parts 18 to 20 and 24): groups, invitations, contacts and templates.
 * Group membership never grants document access by itself; access always comes from the role.
 */

export const workspaceGroups = pgTable(
  'workspace_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('workspace_groups_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    check('workspace_groups_name_len', sql`char_length(${t.name}) between 1 and 60`),
  ],
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => workspaceGroups.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => workspaceMemberships.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.membershipId] })],
);

/** The invitation token is only ever stored as a hash; the link in the email is the only copy. */
export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    groupId: uuid('group_id').references(() => workspaceGroups.id, { onDelete: 'set null' }),
    memberType: text('member_type').notNull().default('internal'),
    tokenHash: text('token_hash').notNull(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    sentCount: integer('sent_count').notNull().default(1),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: text('accepted_by').references(() => user.id, { onDelete: 'set null' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('workspace_invitations_member_type', sql`${t.memberType} in ('internal','external')`),
    uniqueIndex('workspace_invitations_token_uq').on(t.tokenHash),
    // One open invitation per address per workspace.
    uniqueIndex('workspace_invitations_open_uq')
      .on(t.workspaceId, sql`lower(${t.email})`)
      .where(sql`accepted_at is null and revoked_at is null`),
  ],
);

export const contactVisibility = pgEnum('contact_visibility', ['shared', 'private']);

/** Address book entries. Appearing here never gives anyone access to a document. */
export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    visibility: contactVisibility('visibility').notNull().default('shared'),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    company: text('company'),
    jobTitle: text('job_title'),
    contactType: text('contact_type').notNull().default('person'),
    notes: text('notes'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // Contacts v2 (migration 0042).
    firstName: text('first_name'),
    lastName: text('last_name'),
    department: text('department'),
    address: text('address'),
    website: text('website'),
    preferredLanguage: text('preferred_language'),
    timezone: text('timezone'),
    preferredMethod: text('preferred_method'),
    extraEmails: text('extra_emails')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    extraPhones: text('extra_phones')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    source: text('source').notNull().default('manual'),
    sourceRecordId: text('source_record_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    mergedIntoContactId: uuid('merged_into_contact_id'),
  },
  (t) => [
    // Shared contacts are unique per workspace; private ones per owner.
    uniqueIndex('contacts_email_uq').on(
      t.workspaceId,
      sql`(case when ${t.visibility} = 'private' then ${t.ownerUserId} else '' end)`,
      sql`lower(${t.email})`,
    ),
    index('contacts_ws_idx').on(t.workspaceId),
    check('contacts_name_len', sql`char_length(${t.name}) between 1 and 120`),
  ],
);

/** External organizations (clients, vendors). Not the customer's own Signature Tender workspace. */
export const contactOrganizations = pgTable(
  'contact_organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    industry: text('industry'),
    website: text('website'),
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    country: text('country'),
    notes: text('notes'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('contact_organizations_name_uq').on(t.workspaceId, sql`lower(${t.name})`)],
);

export const contactOrganizationLinks = pgTable(
  'contact_organization_links',
  {
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => contactOrganizations.id, { onDelete: 'cascade' }),
    role: text('role'),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.organizationId] })],
);

export const contactGroups = pgTable('contact_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  name: text('name').notNull(),
  description: text('description'),
  color: text('color'),
  visibility: contactVisibility('visibility').notNull().default('shared'),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const contactGroupMembers = pgTable(
  'contact_group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => contactGroups.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.contactId] })],
);

export const contactFavorites = pgTable(
  'contact_favorites',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.contactId] })],
);

export const contactNotes = pgTable('contact_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  contactId: uuid('contact_id')
    .notNull()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  authorUserId: text('author_user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const contactActivity = pgTable('contact_activity', {
  id: uuid('id').primaryKey().defaultRandom(),
  contactId: uuid('contact_id')
    .notNull()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
  event: text('event').notNull(),
  relatedType: text('related_type'),
  relatedId: text('related_id'),
  detail: text('detail'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const templateStatus = pgEnum('template_status', ['draft', 'active', 'archived']);

export const templateCategories = pgTable(
  'template_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('template_categories_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    check('template_categories_name_len', sql`char_length(${t.name}) between 1 and 40`),
  ],
);

export const templates = pgTable(
  'templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('Agreements'),
    documentType: text('document_type').notNull().default('agreement'),
    status: templateStatus('status').notNull().default('draft'),
    /** Shared templates are visible to everyone with templates.view; others only to the owner. */
    shared: boolean('shared').notNull().default(true),
    /** Latest published version number; 0 until first published. */
    publishedVersion: integer('published_version').notNull().default(0),
    subcategory: text('subcategory'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** Set when the template was copied from the Signature Tender Library. */
    librarySlug: text('library_slug'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('templates_ws_idx').on(t.workspaceId),
    check('templates_title_len', sql`char_length(${t.title}) between 1 and 200`),
  ],
);

/**
 * Each version holds the PDF and the placeholder recipients, fields and settings. A published
 * version never changes; editing an active template works on a new draft version.
 */
export const templateVersions = pgTable(
  'template_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    templateId: uuid('template_id')
      .notNull()
      .references(() => templates.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    storageKey: text('storage_key').notNull(),
    originalFilename: text('original_filename').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    pageCount: integer('page_count').notNull(),
    recipients: jsonb('recipients').$type<unknown[]>().notNull().default([]),
    fields: jsonb('fields').$type<unknown[]>().notNull().default([]),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    signingOrderEnabled: boolean('signing_order_enabled').notNull().default(false),
    emailMessage: text('email_message'),
    /** Fill-in values the sender completes when using the template, with where they print. */
    variables: jsonb('variables').$type<unknown[]>().notNull().default([]),
    changeNotes: text('change_notes'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: text('published_by').references(() => user.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('template_versions_uq').on(t.templateId, t.version),
    // At most one unpublished draft per template.
    uniqueIndex('template_versions_one_draft_uq')
      .on(t.templateId)
      .where(sql`published_at is null`),
  ],
);

/** Curated Signature Tender Library: admin-controlled metadata. Content comes from code. */
export const templateLibrary = pgTable('template_library', {
  slug: text('slug').primaryKey(),
  status: text('status').$type<'draft' | 'published' | 'archived'>().notNull().default('published'),
  category: text('category').notNull(),
  subcategory: text('subcategory'),
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
  jurisdiction: text('jurisdiction').notNull().default(''),
  featured: boolean('featured').notNull().default(false),
  displayOrder: integer('display_order').notNull().default(0),
  qualityReviewedAt: timestamp('quality_reviewed_at', { withTimezone: true }),
  synthetic: boolean('synthetic').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const templateLibraryCategories = pgTable('template_library_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  parentName: text('parent_name'),
  icon: text('icon'),
  displayOrder: integer('display_order').notNull().default(0),
  status: text('status').$type<'active' | 'hidden'>().notNull().default('active'),
});

export const templateFavorites = pgTable('template_favorites', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  templateId: uuid('template_id').references(() => templates.id, { onDelete: 'cascade' }),
  librarySlug: text('library_slug'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const templateUsage = pgTable('template_usage', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id'),
  templateId: uuid('template_id'),
  templateVersionId: uuid('template_version_id'),
  librarySlug: text('library_slug'),
  documentId: uuid('document_id'),
  action: text('action').$type<'view' | 'use' | 'customize' | 'favorite' | 'duplicate'>().notNull(),
  synthetic: boolean('synthetic').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
