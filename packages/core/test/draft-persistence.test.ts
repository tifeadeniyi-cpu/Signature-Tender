import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, withActor, schema } from '@st/db';
import { and, eq } from 'drizzle-orm';
import {
  createWorkspace,
  createDocumentFromUpload,
  getDocument,
  updateDocumentDetails,
  saveRecipients,
  saveFields,
  saveSettings,
  documentSettingsSchema,
  MemoryStorage,
  StaleDraftError,
} from '../src';
import { APP_URL } from './env';
import { makeUser, makePdf } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const storage = new MemoryStorage();
const limits = { maxBytes: 5 * 1024 * 1024, maxPages: 100 };
let owner: string, ws: string;

async function newDraft(title = 'Service Agreement') {
  return (
    await createDocumentFromUpload(
      db,
      storage,
      { userId: owner },
      {
        workspaceId: ws,
        title,
        documentType: 'agreement',
        filename: 'a.pdf',
        bytes: await makePdf(2),
      },
      limits,
    )
  ).id;
}

const recipient = (id: string, name: string, email: string, order = 1) => ({
  id,
  name,
  email,
  role: 'signer' as const,
  signingOrder: order,
  authMethod: 'email_link' as const,
});
const field = (id: string, recipientId: string, y = 0.7) => ({
  id,
  recipientId,
  type: 'signature' as const,
  page: 1,
  x: 0.1,
  y,
  width: 0.3,
  height: 0.06,
});

beforeAll(async () => {
  owner = await makeUser('draft-owner');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Drafts WS' })).id;
});
afterAll(() => close());

describe('stable ids across saves', () => {
  it('keeps the recipient id chosen by the editor, so repeated autosaves never duplicate people', async () => {
    const id = await newDraft();
    const a = randomUUID();
    const input = { signingOrderEnabled: false, recipients: [recipient(a, 'Ann', 'ann@example.test')] };
    await saveRecipients(db, { userId: owner }, id, input, { maxSigners: 5 });
    await saveRecipients(db, { userId: owner }, id, input, { maxSigners: 5 });
    const d = await getDocument(db, { userId: owner }, id);
    expect(d.recipients.map((r) => r.id)).toEqual([a]);
  });

  it('keeps field ids and assignments when a signer’s email changes', async () => {
    const id = await newDraft();
    const a = randomUUID();
    const b = randomUUID();
    await saveRecipients(
      db,
      { userId: owner },
      id,
      {
        signingOrderEnabled: true,
        recipients: [recipient(a, 'Ann', 'ann@example.test', 1), recipient(b, 'Bo', 'bo@example.test', 2)],
      },
      { maxSigners: 5 },
    );
    const fa = randomUUID();
    const fb = randomUUID();
    await saveFields(db, { userId: owner }, id, [field(fa, a), field(fb, b, 0.8)]);
    // Correct Bo's email, as from the Signers step after everything else was done.
    await saveRecipients(
      db,
      { userId: owner },
      id,
      {
        signingOrderEnabled: true,
        recipients: [
          recipient(a, 'Ann', 'ann@example.test', 1),
          recipient(b, 'Bo', 'bo.fixed@example.test', 2),
        ],
      },
      { maxSigners: 5 },
    );
    const d = await getDocument(db, { userId: owner }, id);
    expect(d.recipients.find((r) => r.id === b)?.email).toBe('bo.fixed@example.test');
    expect(d.fields.map((f) => [f.id, f.recipientId]).sort()).toEqual(
      [
        [fa, a],
        [fb, b],
      ].sort(),
    );
  });

  it('updates fields in place: moving one field keeps every id, deleting one removes only it', async () => {
    const id = await newDraft();
    const a = randomUUID();
    await saveRecipients(
      db,
      { userId: owner },
      id,
      { signingOrderEnabled: false, recipients: [recipient(a, 'Ann', 'ann@example.test')] },
      { maxSigners: 5 },
    );
    const [f1, f2, f3] = [randomUUID(), randomUUID(), randomUUID()];
    await saveFields(db, { userId: owner }, id, [field(f1, a, 0.1), field(f2, a, 0.3), field(f3, a, 0.5)]);
    await saveFields(db, { userId: owner }, id, [field(f1, a, 0.15), field(f2, a, 0.3)]);
    const d = await getDocument(db, { userId: owner }, id);
    expect(d.fields.map((f) => f.id).sort()).toEqual([f1, f2].sort());
    expect(d.fields.find((f) => f.id === f1)?.y).toBeCloseTo(0.15);
  });

  it('cannot take over a field that belongs to another document', async () => {
    const one = await newDraft('One');
    const two = await newDraft('Two');
    const a = randomUUID();
    const b = randomUUID();
    await saveRecipients(
      db,
      { userId: owner },
      one,
      { signingOrderEnabled: false, recipients: [recipient(a, 'Ann', 'ann@example.test')] },
      { maxSigners: 5 },
    );
    await saveRecipients(
      db,
      { userId: owner },
      two,
      { signingOrderEnabled: false, recipients: [recipient(b, 'Bo', 'bo@example.test')] },
      { maxSigners: 5 },
    );
    const f = randomUUID();
    await saveFields(db, { userId: owner }, one, [field(f, a)]);
    await expect(saveFields(db, { userId: owner }, two, [field(f, b)])).rejects.toThrow();
    const d = await getDocument(db, { userId: owner }, one);
    expect(d.fields[0]?.recipientId).toBe(a);
  });
});

describe('stale copies (two tabs)', () => {
  it('refuses a save based on an older copy of the same section, and writes nothing', async () => {
    const id = await newDraft();
    const a = randomUUID();
    const start = (await getDocument(db, { userId: owner }, id)).versions;
    // Tab 1 adds Ann.
    const after1 = await saveRecipients(
      db,
      { userId: owner },
      id,
      { signingOrderEnabled: false, recipients: [recipient(a, 'Ann', 'ann@example.test')] },
      { maxSigners: 5 },
      {},
      { base: start.recipients },
    );
    expect(after1.recipients).not.toBe(start.recipients);
    // Tab 2 still holds the empty list and tries to save a different signer over it.
    await expect(
      saveRecipients(
        db,
        { userId: owner },
        id,
        {
          signingOrderEnabled: false,
          recipients: [recipient(randomUUID(), 'Zed', 'zed@example.test')],
        },
        { maxSigners: 5 },
        {},
        { base: start.recipients },
      ),
    ).rejects.toBeInstanceOf(StaleDraftError);
    const d = await getDocument(db, { userId: owner }, id);
    expect(d.recipients.map((r) => r.name)).toEqual(['Ann']);
    expect(d.versions.recipients).toBe(after1.recipients);
  });

  it('lets a different section save even if another section changed meanwhile', async () => {
    const id = await newDraft();
    const start = (await getDocument(db, { userId: owner }, id)).versions;
    await updateDocumentDetails(
      db,
      { userId: owner },
      id,
      { title: 'Renamed', documentType: 'agreement' },
      {},
      { base: start.details },
    );
    const v = await saveSettings(
      db,
      { userId: owner },
      id,
      { settings: documentSettingsSchema.parse({ reminderEveryDays: 7 }), emailMessage: 'Hi' },
      {},
      new Date(),
      { base: start.settings },
    );
    const d = await getDocument(db, { userId: owner }, id);
    expect(d.document.title).toBe('Renamed');
    expect(d.document.settings.reminderEveryDays).toBe(7);
    expect(d.versions).toEqual(v);
  });

  it('gives the same version for the same content, so a no-op save does not look like a change', async () => {
    const id = await newDraft();
    const before = (await getDocument(db, { userId: owner }, id)).versions;
    const after = await updateDocumentDetails(
      db,
      { userId: owner },
      id,
      { title: 'Service Agreement', documentType: 'agreement' },
      {},
      { base: before.details },
    );
    expect(after).toEqual(before);
  });
});

describe('autosave and the audit log', () => {
  it('folds repeated autosaves of the same kind into one audit entry', async () => {
    const id = await newDraft();
    const a = randomUUID();
    await saveRecipients(
      db,
      { userId: owner },
      id,
      { signingOrderEnabled: false, recipients: [recipient(a, 'Ann', 'ann@example.test')] },
      { maxSigners: 5 },
    );
    for (const y of [0.1, 0.2, 0.3, 0.4]) await saveFields(db, { userId: owner }, id, [field(a, a, y)].map((f) => ({ ...f, id: undefined })));
    const f = randomUUID();
    for (const y of [0.1, 0.2, 0.3]) await saveFields(db, { userId: owner }, id, [field(f, a, y)]);
    const rows = await withActor(db, { userId: owner }, (tx) =>
      tx
        .select({ action: schema.auditEvents.action })
        .from(schema.auditEvents)
        .where(
          and(
            eq(schema.auditEvents.targetId, id),
            eq(schema.auditEvents.action, 'document.fields_updated'),
          ),
        ),
    );
    expect(rows).toHaveLength(1);
  });
});
