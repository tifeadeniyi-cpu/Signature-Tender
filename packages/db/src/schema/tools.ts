import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  bigint,
  jsonb,
  index,
  uniqueIndex,
  boolean,
  check,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { workspaces } from './tenancy';
import { documents } from './documents';

/**
 * Document Tools working files. One entry per file the person brought into a session. Bytes live
 * in private storage under `ws/<workspace>/tools/<session>/`; this holds only the key and hash.
 */
export interface ToolFileRef {
  id: string;
  key: string;
  name: string;
  sha256: string;
  sizeBytes: number;
  pageCount: number;
  /** Set when the file was copied from an existing document (provenance only; never edited). */
  sourceDocumentId?: string;
  /** MIME type when the file is not a PDF (images, Office files, ZIP, text). */
  contentType?: string;
}

/** The latest result of a session. A new run replaces the reference, never the stored bytes. */
export interface ToolOutputRef extends ToolFileRef {
  operationId: string;
  /** Split produces several files; the first is also the preview. */
  parts?: ToolFileRef[];
}

/**
 * A person's work in one Document Tool. Sessions belong to their creator inside a workspace and
 * never modify existing documents: results are saved as new documents.
 */
export const documentToolSessions = pgTable(
  'document_tool_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    tool: text('tool').notNull(),
    status: text('status').notNull().default('active'),
    title: text('title').notNull().default('Untitled'),
    /** Optional document the session started from. Read only; the document is never changed. */
    sourceDocumentId: uuid('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    inputs: jsonb('inputs').$type<ToolFileRef[]>().notNull().default([]),
    /** Tool-specific draft settings (page order, ranges, level). No document content. */
    draft: jsonb('draft').$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb('output').$type<ToolOutputRef | null>(),
    /** Document created from the result with "Save to Documents" or "Send for Signature". */
    savedDocumentId: uuid('saved_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    lastSavedAt: timestamp('last_saved_at', { withTimezone: true }),
    /** Working files are removed after this time by the cleanup job. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('document_tool_sessions_owner_idx').on(t.workspaceId, t.createdBy, t.updatedAt),
    index('document_tool_sessions_expiry_idx').on(t.expiresAt),
    check(
      'document_tool_sessions_status',
      sql`${t.status} in ('active', 'completed', 'abandoned')`,
    ),
    check('document_tool_sessions_title_len', sql`char_length(${t.title}) between 1 and 200`),
  ],
);

/**
 * One processing run. Holds operational metadata only (sizes, pages, timings, cost), never
 * document text. Credits stay 0 until Document Credits are switched on.
 */
export const documentToolOperations = pgTable(
  'document_tool_operations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => documentToolSessions.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    tool: text('tool').notNull(),
    operation: text('operation').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull(),
    inputFiles: integer('input_files').notNull().default(0),
    inputBytes: bigint('input_bytes', { mode: 'number' }).notNull().default(0),
    inputPages: integer('input_pages').notNull().default(0),
    outputBytes: bigint('output_bytes', { mode: 'number' }),
    outputPages: integer('output_pages'),
    outputFiles: integer('output_files'),
    durationMs: integer('duration_ms'),
    creditsQuoted: integer('credits_quoted').notNull().default(0),
    creditsCharged: integer('credits_charged').notNull().default(0),
    /** Estimated processing cost in millionths of a US dollar. Labelled as an estimate. */
    costEstimateMicros: integer('cost_estimate_micros'),
    provider: text('provider').notNull().default('built_in'),
    /** How the run was paid for: credits, pay_once, complimentary, free (mock) or none. 0050. */
    chargeMethod: text('charge_method'),
    paymentId: uuid('payment_id'),
    holdId: uuid('hold_id'),
    providerCostMicros: integer('provider_cost_micros'),
    /** The catalog tool (e.g. 'watermark', 'ai-summarize'); `tool` is the processing workspace. */
    slug: text('slug'),
    /** Set when the run was a step of a Document Workspace workflow (0052). */
    workflowId: uuid('workflow_id'),
    workflowStepId: uuid('workflow_step_id'),
    errorCategory: text('error_category'),
    /** Short reference for support; never contains document content. */
    errorRef: text('error_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('document_tool_operations_session_idx').on(t.sessionId, t.createdAt),
    index('document_tool_operations_ws_idx').on(t.workspaceId, t.createdBy, t.createdAt),
    index('document_tool_operations_tool_idx').on(t.tool, t.createdAt),
    check('document_tool_operations_status', sql`${t.status} in ('succeeded', 'failed')`),
    check('document_tool_operations_credits_nonneg', sql`${t.creditsCharged} >= 0`),
  ],
);

/**
 * Personal folders in the documents library. A folder belongs to one person in one workspace;
 * placing a document in it changes nothing for other members.
 */
export const documentFolders = pgTable(
  'document_folders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('document_folders_owner_idx').on(t.workspaceId, t.ownerUserId),
    check('document_folders_name_len', sql`char_length(${t.name}) between 1 and 80`),
  ],
);

/** One person's view of a document: starred, folder, last opened. Never shared. */
export const documentUserState = pgTable(
  'document_user_state',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    starred: boolean('starred').notNull().default(false),
    folderId: uuid('folder_id').references(() => documentFolders.id, { onDelete: 'set null' }),
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('document_user_state_pk').on(t.userId, t.documentId),
    index('document_user_state_folder_idx').on(t.userId, t.folderId),
  ],
);

/** Internal notes on a document (migration 0043). Never shown to signers or written into the PDF. */
export const documentNotes = pgTable('document_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  authorUserId: text('author_user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A relationship between two documents. Linking never changes who can open either one. */
export const documentLinks = pgTable('document_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  relatedDocumentId: uuid('related_document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Tools a person starred. Per person, never per organization. Migration 0050. */
export const toolFavorites = pgTable(
  'tool_favorites',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    toolSlug: text('tool_slug').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'tool_favorites_pk', columns: [t.userId, t.toolSlug] })],
);

/** One call to an external document/AI provider (or its mock). No document content. */
export const providerUsage = pgTable('provider_usage', {
  id: uuid('id').primaryKey().defaultRandom(),
  provider: text('provider').notNull(),
  mode: text('mode').notNull(),
  operation: text('operation').notNull(),
  toolSlug: text('tool_slug'),
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  status: text('status').notNull(),
  transactions: integer('transactions').notNull().default(1),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  costMicros: integer('cost_micros').notNull().default(0),
  durationMs: integer('duration_ms'),
  errorCode: text('error_code'),
  errorRef: text('error_ref'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const providerAlerts = pgTable('provider_alerts', {
  id: uuid('id').primaryKey().defaultRandom(),
  provider: text('provider').notNull(),
  period: text('period').notNull(),
  metric: text('metric').notNull(),
  threshold: integer('threshold').notNull(),
  value: bigint('value', { mode: 'number' }).notNull(),
  limitValue: bigint('limit_value', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
