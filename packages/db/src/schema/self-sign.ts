import { pgTable, uuid, text, timestamp, integer, boolean, jsonb } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { workspaces } from './tenancy';
import { documents } from './documents';
import { signingRequests } from './signing';

/** A field the self-signer placed, kept in the draft until it is written to the document. */
export interface SelfSignField {
  key: string;
  type: 'signature' | 'initials' | 'date_signed' | 'name' | 'text' | 'checkbox';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  label: string | null;
  /** Text/name value, or 'true'/'false' for a checkmark. Signature fields use the adopted mark. */
  value: string | null;
  /** Set when a replaced document no longer fits this placement. */
  needsReview?: boolean;
}

/** A signature or initials appearance chosen in the wizard (not yet a signing act). */
export interface SelfSignMark {
  method: 'typed' | 'drawn' | 'uploaded' | 'saved';
  pngBase64: string;
  typedText?: string | null;
  font?: string | null;
  ink?: string | null;
  /** Signature Studio design owned by the signer, when "Saved Signatures" was used. */
  designId?: string | null;
}

/** Sign for Yourself wizard draft (migration 0049). One per document; visible to its signer only. */
export const selfSignSessions = pgTable('self_sign_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').references(() => signingRequests.id, { onDelete: 'set null' }),
  step: text('step').notNull().default('upload'),
  status: text('status').notNull().default('draft'),
  fields: jsonb('fields').$type<SelfSignField[]>().notNull().default([]),
  signature: jsonb('signature').$type<SelfSignMark | null>(),
  initials: jsonb('initials').$type<SelfSignMark | null>(),
  sourceSha256: text('source_sha256'),
  reviewRequired: boolean('review_required').notNull().default(false),
  paymentMethod: text('payment_method'),
  holdId: uuid('hold_id'),
  error: text('error'),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});
