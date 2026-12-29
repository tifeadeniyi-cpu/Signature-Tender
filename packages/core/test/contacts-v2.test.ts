import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDb } from '@st/db';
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
  updateContact,
  mergeContacts,
  listContactsV2,
  contactsNav,
  searchContactsForPicker,
  createContactGroup,
  setGroupMembership,
  setContactTags,
  renameContactTag,
  saveContactOrganization,
  linkContactOrganization,
  setContactFavorite,
  addContactNote,
  listContactNotes,
  updateContactNote,
  contactProfile,
  contactRelatedDocuments,
  contactRelatedRequests,
  contactActivityFeed,
  setContactsArchived,
  seedDemoContacts,
} from '../src';
import { APP_URL } from './env';
import { addMember, makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const storage = new MemoryStorage();
const limits = { maxBytes: 5 * 1024 * 1024, maxPages: 20 };
const TEST = { mode: 'test' as const, testSigningEnabled: true };
let owner: string, mate: string, outsider: string;
let ws: string, otherWs: string;

async function sendTo(contactId: string | null, email: string, name: string, title: string) {
  const actor = { userId: owner };
  const { id } = await createDocumentFromUpload(
    db,
    storage,
    actor,
    {
      workspaceId: ws,
      title,
      documentType: 'contract',
      filename: 'a.pdf',
      bytes: await makePdf(1),
    },
    limits,
  );
  await saveRecipients(
    db,
    actor,
    id,
    {
      signingOrderEnabled: false,
      recipients: [
        { name, email, role: 'signer', signingOrder: 1, authMethod: 'email_link', contactId },
      ],
    },
    { maxSigners: 5 },
  );
  const d = await getDocument(db, actor, id);
  await saveFields(db, actor, id, [
    {
      recipientId: d.recipients[0]!.id,
      type: 'signature',
      page: 1,
      x: 0.1,
      y: 0.7,
      width: 0.3,
      height: 0.06,
    },
  ]);
  expect(await markReadyToSend(db, actor, id)).toEqual([]);
  const { requestId } = await sendForSignature(db, storage, actor, id, TEST);
  return { documentId: id, requestId };
}

beforeAll(async () => {
  owner = await makeUser('c2_owner');
  mate = await makeUser('c2_mate');
  outsider = await makeUser('c2_out');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Contacts Co' })).id;
  otherWs = (await createWorkspace(db, { userId: outsider }, { name: 'Elsewhere' })).id;
  await addMember(ws, mate, 'admin');
});
afterAll(() => close());

describe('contacts v2', () => {
  it('links a recipient to the contact without rewriting what was sent', async () => {
    const c = await createContact(db, { userId: owner }, ws, {
      name: 'Morgan Reed',
      email: 'morgan@reed.test',
    });
    const { requestId, documentId } = await sendTo(
      c.id,
      'morgan@reed.test',
      'Morgan Reed',
      'Consulting Agreement',
    );
    // Editing the contact later does not change the recipient snapshot.
    await updateContact(db, { userId: owner }, c.id, {
      name: 'Morgan R. Reed',
      email: 'morgan@newco.test',
    });
    const reqs = await contactRelatedRequests(db, { userId: owner }, c.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ requestId, emailUsed: 'morgan@reed.test' });
    const docs = await contactRelatedDocuments(db, { userId: owner }, c.id);
    expect(docs.map((d) => d.documentId)).toEqual([documentId]);
    const p = await contactProfile(db, { userId: owner }, c.id);
    expect(p.counts).toMatchObject({ documents: 1, signingRequests: 1 });
    const feed = await contactActivityFeed(db, { userId: owner }, c.id);
    expect(feed.map((f) => f.event)).toEqual(
      expect.arrayContaining(['contact_created', 'contact_updated', 'signing_invitation_sent']),
    );
  });

  it('private contacts stay private; other workspaces see nothing', async () => {
    const priv = await createContact(db, { userId: mate }, ws, {
      name: 'Secret Person',
      email: 'secret@x.test',
      visibility: 'private',
    });
    const mine = await listContactsV2(db, { userId: mate }, ws, { q: 'secret' });
    expect(mine.rows.map((r) => r.id)).toEqual([priv.id]);
    const theirs = await listContactsV2(db, { userId: owner }, ws, { q: 'secret@x.test' });
    expect(theirs.total).toBe(0);
    expect(await searchContactsForPicker(db, { userId: owner }, ws, 'secret@x.test')).toEqual([]);
    await expect(contactProfile(db, { userId: owner }, priv.id)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(contactProfile(db, { userId: outsider }, priv.id)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await listContactsV2(db, { userId: outsider }, ws, {})).total).toBe(0);
  });

  it('a recipient link to a contact the sender cannot see is dropped', async () => {
    const hidden = await createContact(db, { userId: outsider }, otherWs, {
      name: 'Other Org Person',
      email: 'o@other.test',
    });
    const { documentId } = await sendTo(hidden.id, 'o@other.test', 'O', 'Cross check');
    const d = await getDocument(db, { userId: owner }, documentId);
    expect((d.recipients[0] as { contactId?: string | null }).contactId ?? null).toBeNull();
  });

  it('groups, tags, organizations, favorites and notes', async () => {
    const a = await createContact(db, { userId: owner }, ws, {
      name: 'Alex Brooks',
      email: 'alex@brooks.test',
    });
    const b = await createContact(db, { userId: owner }, ws, {
      name: 'Casey Johnson',
      email: 'casey@hz.test',
    });
    const g = await createContactGroup(db, { userId: owner }, ws, { name: 'Vendors' });
    expect(
      (await setGroupMembership(db, { userId: owner }, g.id, [a.id, b.id], true)).changed,
    ).toBe(2);
    expect((await listContactsV2(db, { userId: owner }, ws, { group: g.id })).total).toBe(2);
    await setGroupMembership(db, { userId: owner }, g.id, [b.id], false);
    const nav = await contactsNav(db, { userId: owner }, ws);
    expect(nav!.groups.find((x) => x.id === g.id)!.count).toBe(1);

    await setContactTags(db, { userId: owner }, [a.id, b.id], ['Active', 'vendor'], true);
    await renameContactTag(db, { userId: owner }, ws, 'vendor', 'supplier');
    expect((await listContactsV2(db, { userId: owner }, ws, { tag: 'supplier' })).total).toBe(2);
    expect((await listContactsV2(db, { userId: owner }, ws, { tag: 'vendor' })).total).toBe(0);

    const org = await saveContactOrganization(db, { userId: owner }, ws, null, {
      name: 'Brooks Law Group',
    });
    await linkContactOrganization(db, { userId: owner }, a.id, org.id, { role: 'Attorney' });
    const rows = (await listContactsV2(db, { userId: owner }, ws, { q: 'brooks law' })).rows;
    expect(rows.map((r) => r.organization?.name)).toEqual(['Brooks Law Group']);

    await setContactFavorite(db, { userId: owner }, a.id, true);
    expect(
      (await listContactsV2(db, { userId: owner }, ws, { view: 'favorites' })).rows.map(
        (r) => r.id,
      ),
    ).toEqual([a.id]);
    // Favorites are per person.
    expect((await listContactsV2(db, { userId: mate }, ws, { view: 'favorites' })).total).toBe(0);

    const n = await addContactNote(db, { userId: owner }, a.id, 'Prefers morning calls');
    await expect(updateContactNote(db, { userId: mate }, n.id, 'changed')).rejects.toMatchObject({
      code: 'forbidden',
    });
    const notes = await listContactNotes(db, { userId: mate }, a.id);
    expect(notes[0]).toMatchObject({ body: 'Prefers morning calls', mine: false });
    const p = await contactProfile(db, { userId: owner }, a.id);
    expect(p.counts).toMatchObject({ organizations: 1, groups: 1 });
    expect(p.favorite).toBe(true);
  });

  it('merge moves links and keeps signing history on the surviving contact', async () => {
    const keep = await createContact(db, { userId: owner }, ws, {
      name: 'Jordan Ellis',
      email: 'jordan@a.test',
    });
    const dup = await createContact(db, { userId: owner }, ws, {
      name: 'J. Ellis',
      email: 'jordan@b.test',
    });
    const { requestId } = await sendTo(dup.id, 'jordan@b.test', 'J. Ellis', 'NDA');
    await mergeContacts(db, { userId: owner }, keep.id, dup.id);
    const reqs = await contactRelatedRequests(db, { userId: owner }, keep.id);
    expect(reqs.map((r) => [r.requestId, r.emailUsed])).toEqual([[requestId, 'jordan@b.test']]);
    // Name similarity alone never merges anything.
    expect((await listContactsV2(db, { userId: owner }, ws, { q: 'ellis' })).total).toBe(1);
  });

  it('archive keeps relationships; demo seed is idempotent', async () => {
    const c = await createContact(db, { userId: owner }, ws, {
      name: 'Riley Lane',
      email: 'riley@lane.test',
    });
    await sendTo(c.id, 'riley@lane.test', 'Riley Lane', 'Proposal');
    await setContactsArchived(db, { userId: owner }, [c.id], true);
    expect(
      (await listContactsV2(db, { userId: owner }, ws, { view: 'archived' })).rows.map((r) => r.id),
    ).toContain(c.id);
    expect((await contactRelatedRequests(db, { userId: owner }, c.id)).length).toBe(1);
    const seedWs = (await createWorkspace(db, { userId: owner }, { name: 'Demo' })).id;
    expect((await seedDemoContacts(db, { userId: owner }, seedWs)).added).toBe(10);
    expect((await seedDemoContacts(db, { userId: owner }, seedWs)).added).toBe(0);
    expect((await contactsNav(db, { userId: owner }, seedWs))!.organizations).toBe(10);
  });
});
