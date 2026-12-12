import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  jsonb,
  index,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { workspaces } from './tenancy';
import { documents } from './documents';
import { documentToolSessions, type ToolFileRef } from './tools';

/**
 * Where a workflow step takes its files from: the workflow's source files, or the result of an
 * earlier step. `parts` picks outputs when the earlier step produced several (Split); absent
 * means "the one result" and is invalid when there are several.
 */
export interface WorkflowStepInput {
  from: 'source' | 'step';
  stepId?: string;
  parts?: number[];
}

/**
 * Document Workspace: one person's ordered chain of Document Tools on one document. The source
 * files are kept as uploaded (never overwritten); every step runs in its own tool session, so each
 * result stays available as a version until the workflow expires or is deleted.
 */
export const documentWorkflows = pgTable(
  'document_workflows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    title: text('title').notNull().default('Untitled'),
    status: text('status').notNull().default('draft'),
    /** Library document the workflow started from (read only; never changed). */
    sourceDocumentId: uuid('source_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    /** The uploaded originals. Bytes under `ws/<workspace>/workflows/<id>/src/`. */
    sources: jsonb('sources').$type<ToolFileRef[]>().notNull().default([]),
    /** Screen state that should survive a reload (active step, page, zoom). No document content. */
    uiState: jsonb('ui_state').$type<Record<string, unknown>>().notNull().default({}),
    /** Bumped on every saved change; a save with an older revision is refused (two tabs). */
    revision: integer('revision').notNull().default(1),
    /** Document created from the final result (Save to Documents / Send for Signature). */
    savedDocumentId: uuid('saved_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('document_workflows_owner_idx').on(t.workspaceId, t.createdBy, t.updatedAt),
    index('document_workflows_expiry_idx').on(t.expiresAt),
    check(
      'document_workflows_status',
      sql`${t.status} in ('draft', 'running', 'partial', 'completed', 'failed')`,
    ),
    check('document_workflows_title_len', sql`char_length(${t.title}) between 1 and 200`),
  ],
);

/**
 * One tool in a workflow. Settings are the tool's draft (never passwords). Run results live in
 * the step's tool session; `completedFingerprint` records the inputs and settings the result was
 * made from, so a later change marks it (and everything after it) as needing a new run.
 */
export const documentWorkflowSteps = pgTable(
  'document_workflow_steps',
  {
    id: uuid('id').primaryKey(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => documentWorkflows.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    position: integer('position').notNull(),
    tool: text('tool').notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    input: jsonb('input').$type<WorkflowStepInput>().notNull(),
    /** Extra files added to this step only (Merge: other PDFs). Bytes in the step session. */
    extraInputIds: jsonb('extra_input_ids').$type<string[]>().notNull().default([]),
    sessionId: uuid('session_id').references(() => documentToolSessions.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('pending'),
    completedFingerprint: text('completed_fingerprint'),
    lastOperationId: uuid('last_operation_id'),
    creditsQuoted: integer('credits_quoted').notNull().default(0),
    creditsCharged: integer('credits_charged').notNull().default(0),
    inputFiles: integer('input_files').notNull().default(0),
    inputPages: integer('input_pages').notNull().default(0),
    outputFiles: integer('output_files').notNull().default(0),
    errorCategory: text('error_category'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('document_workflow_steps_workflow_idx').on(t.workflowId, t.position),
    check(
      'document_workflow_steps_status',
      sql`${t.status} in ('pending', 'running', 'completed', 'failed')`,
    ),
    check('document_workflow_steps_position', sql`${t.position} between 0 and 99`),
  ],
);

/** A saved workflow configuration to reuse on another document. Never holds files. */
export const documentWorkflowPresets = pgTable(
  'document_workflow_presets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    /** personal: only the creator; workspace: everyone who can create documents there. */
    scope: text('scope').notNull().default('personal'),
    name: text('name').notNull(),
    steps: jsonb('steps')
      .$type<{ tool: string; settings: Record<string, unknown> }[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('document_workflow_presets_ws_idx').on(t.workspaceId, t.scope),
    uniqueIndex('document_workflow_presets_name_idx')
      .on(t.workspaceId, t.createdBy, t.name)
      .where(sql`${t.deletedAt} is null`),
    check('document_workflow_presets_scope', sql`${t.scope} in ('personal', 'workspace')`),
    check('document_workflow_presets_name_len', sql`char_length(${t.name}) between 1 and 80`),
  ],
);
