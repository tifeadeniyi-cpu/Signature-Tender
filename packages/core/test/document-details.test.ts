import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDb } from '@st/db';
import { sql } from 'drizzle-orm';
import {
  MemoryStorage,
  createWorkspace,
  createDocumentFromUpload,
  saveRecipients,
  saveFields,
  getDocument,
  markReadyToSend,
  sendForSignature,
  createContact,
  documentDetails,
  updateDocumentMeta,
  addDocumentNote,
  listDocumentNotes,
  updateDocumentNote,
  deleteDocumentNote,
  linkDocuments,
  unlinkDocuments,
  searchDocumentsToLink,
  createEditableCopy,
  setStarred,
  contactRelatedTemplates,
  readDocumentFile,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { addMember, makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const storage = new MemoryStorage();
const limits = { maxBytes: 5 * 1024 * 1024, maxPages: 20 };
const TEST = { mode: 'test' as const, testSigningEnabled: true };
let owner: string, viewer: string, outsider: string, ws: string;

async function upload(title: string) {
  return (
    await createDocumentFromUpload(
      db,
      storage,
      { userId: owner },
      {
        workspaceId: ws,
        title,
        documentType: 'agreement',
        filename: `${title}.pdf`,
        bytes: await makePdf(3),
      },
      limits,
    )
  ).id;
}

beforeAll(async () => {
  owner = await makeUser('dd_owner');
  viewer = await makeUser('dd_viewer');
  outsider = await makeUser('dd_out');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Details Co' })).id;
  await addMember(ws, viewer, 'viewer');
  await createWorkspace(db, { userId: outsider }, { name: 'Other' });
});
afterAll(() => close());

describe('document details', () => {
  it('reports signers, related contacts, template and counts; denies others', async () => {
    const actor = { userId: owner };
    const c = await createContact(db, actor, ws, {
      name: 'Morgan Reed',
      email: 'morgan@reed.test',
    });
    const id = await upload('Consulting Agreement');
    // Mark it as made from a template (owner connection: template use itself is tested elsewhere).
    const own = createDb(OWNER_URL, { max: 1 });
    const [tpl] = (await own.db.execute(sql`
      insert into templates (workspace_id, created_by, title, category)
      values (${ws}::uuid, ${owner}, 'Consulting Template', 'Agreements') returning id`)) as unknown as {
      id: string;
    }[];
    await own.db.execute(
      sql`update documents set template_id = ${tpl!.id}::uuid where id = ${id}::uuid`,
    );
    await own.close();
    await saveRecipients(
      db,
      actor,
      id,
      {
        signingOrderEnabled: false,
        recipients: [
          {
            name: 'Morgan Reed',
            email: 'morgan@reed.test',
            role: 'signer',
            signingOrder: 1,
            authMethod: 'email_link',
            contactId: c.id,
          },
          {
            name: 'Copy Person',
            email: 'cc@x.test',
            role: 'cc',
            signingOrder: 1,
            authMethod: 'email_link',
          },
        ],
      },
      { maxSigners: 5 },
    );
    const d0 = await getDocument(db, actor, id);
    await saveFields(db, actor, id, [
      {
        recipientId: d0.recipients.find((r) => r.role === 'signer')!.id,
        type: 'signature',
        page: 1,
        x: 0.1,
        y: 0.7,
        width: 0.3,
        height: 0.06,
      },
    ]);
    expect(await markReadyToSend(db, actor, id)).toEqual([]);
    await sendForSignature(db, storage, actor, id, TEST);

    const d = await documentDetails(db, actor, id);
    expect(d.document.reference).toMatch(/^DOC-[0-9A-F]{8}$/);
    expect(d.signers.map((s) => [s.name, s.required])).toEqual([
      ['Morgan Reed', true],
      ['Copy Person', false],
    ]);
    expect(d.related.contacts.map((x) => [x.name, x.roles])).toEqual([['Morgan Reed', ['Signer']]]);
    expect(d.template).toMatchObject({ name: 'Consulting Template' });
    expect(d.versions[0]).toMatchObject({ kind: 'original', label: 'Original upload' });
    expect(d.finalized).toBe(false);
    // Templates used, seen from the contact side (bidirectional).
    expect((await contactRelatedTemplates(db, actor, c.id)).map((t) => t.name)).toEqual([
      'Consulting Template',
    ]);
    await expect(documentDetails(db, { userId: outsider }, id)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('edits details without touching the file; notes; links; star', async () => {
    const actor = { userId: owner };
    const a = await upload('Statement of Work');
    const b = await upload('Project Proposal');
    const before = await readDocumentFile(db, storage, actor, a);
    await updateDocumentMeta(db, actor, a, {
      title: 'SOW (final)',
      documentType: 'agreement',
      description: 'Phase one scope',
    });
    const after = await readDocumentFile(db, storage, actor, a);
    expect(Buffer.compare(Buffer.from(before.bytes), Buffer.from(after.bytes))).toBe(0);
    const d = await documentDetails(db, actor, a);
    expect([d.document.title, d.document.description]).toEqual(['SOW (final)', 'Phase one scope']);

    const n = await addDocumentNote(db, actor, a, 'Waiting on legal');
    await expect(updateDocumentNote(db, { userId: viewer }, n.id, 'x')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await updateDocumentNote(db, actor, n.id, 'Legal approved');
    expect((await listDocumentNotes(db, actor, a))[0]).toMatchObject({
      body: 'Legal approved',
      mine: true,
    });
    expect(await listDocumentNotes(db, { userId: outsider }, a)).toEqual([]);

    expect((await searchDocumentsToLink(db, actor, a, 'proposal')).map((x) => x.id)).toEqual([b]);
    await linkDocuments(db, actor, a, b);
    await linkDocuments(db, actor, b, a); // same pair: no duplicate
    const fromA = await documentDetails(db, actor, a);
    const fromB = await documentDetails(db, actor, b);
    expect(fromA.related.documents.map((x) => x.id)).toEqual([b]);
    expect(fromB.related.documents.map((x) => x.id)).toEqual([a]);
    await unlinkDocuments(db, actor, fromA.related.documents[0]!.linkId);
    expect((await documentDetails(db, actor, b)).related.documents).toEqual([]);

    await setStarred(db, actor, [a], true);
    expect((await documentDetails(db, actor, a)).starred).toBe(true);
    await deleteDocumentNote(db, actor, n.id);
    expect((await documentDetails(db, actor, a)).notesCount).toBe(0);
  });

  it('editable copy is a new unsigned draft linked to the source', async () => {
    const actor = { userId: owner };
    const src = await upload('NDA');
    const { id } = await createEditableCopy(db, storage, actor, src, limits);
    const copy = await documentDetails(db, actor, id);
    expect(copy.document.title).toBe('Copy of NDA');
    expect(copy.isDraft).toBe(true);
    expect(copy.request).toBeNull();
    expect(copy.related.documents.map((x) => x.id)).toEqual([src]);
  });
});
