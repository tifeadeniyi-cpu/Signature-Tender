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
  patchDocumentSettings,
  previewDraftReplacement,
  replaceDraftSource,
} from '../src';
import { APP_URL } from './env';
import { makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const storage = new MemoryStorage();
const limits = { maxBytes: 5 * 1024 * 1024, maxPages: 20 };
const TEST = { mode: 'test' as const, testSigningEnabled: true };
let owner: string, ws: string;
const actor = () => ({ userId: owner });

const person = (name: string, email: string, order = 1) => ({
  name,
  email,
  role: 'signer' as const,
  signingOrder: order,
  authMethod: 'email_link' as const,
});
const box = (recipientId: string, page: number) => ({
  recipientId,
  type: 'signature' as const,
  page,
  x: 0.1,
  y: 0.7,
  width: 0.3,
  height: 0.06,
});

async function prepared(pages = 3) {
  const id = (
    await createDocumentFromUpload(
      db,
      storage,
      actor(),
      {
        workspaceId: ws,
        title: 'Lease',
        documentType: 'agreement',
        filename: 'lease.pdf',
        bytes: await makePdf(pages),
      },
      limits,
    )
  ).id;
  await saveRecipients(
    db,
    actor(),
    id,
    {
      signingOrderEnabled: false,
      recipients: [person('Ann Lee', 'ann@x.test'), person('Bo Ray', 'bo@x.test')],
    },
    { maxSigners: 5 },
  );
  const d = await getDocument(db, actor(), id);
  const [a, b] = d.recipients;
  await saveFields(db, actor(), id, [box(a!.id, 1), box(b!.id, 3)]);
  return { id, a: a!, b: b! };
}

beforeAll(async () => {
  owner = await makeUser('sp_owner');
  ws = (await createWorkspace(db, actor(), { name: 'Send Co' })).id;
});
afterAll(() => close());

describe('send for signature: preparing', () => {
  it('moves a removed recipient’s fields to the chosen recipient', async () => {
    const { id, a, b } = await prepared();
    await saveRecipients(
      db,
      actor(),
      id,
      {
        signingOrderEnabled: false,
        recipients: [{ ...person('Ann Lee', 'ann@x.test'), id: a.id }],
        reassign: { [b.id]: a.id },
      },
      { maxSigners: 5 },
    );
    const d = await getDocument(db, actor(), id);
    expect(d.recipients).toHaveLength(1);
    expect(d.fields.map((f) => [f.recipientId, f.page])).toEqual(
      expect.arrayContaining([
        [a.id, 1],
        [a.id, 3],
      ]),
    );
  });

  it('saves some settings without resetting the others', async () => {
    const { id } = await prepared();
    await patchDocumentSettings(db, actor(), id, { requireAccountSignIn: true }, 'Please sign');
    await patchDocumentSettings(db, actor(), id, { emailSubject: 'Lease to sign' });
    const d = await getDocument(db, actor(), id);
    expect(d.document.settings).toMatchObject({
      requireAccountSignIn: true,
      emailSubject: 'Lease to sign',
    });
    expect(d.document.emailMessage).toBe('Please sign');
  });

  it('replacing the document keeps everything, flags fields and blocks sending until reviewed', async () => {
    const { id, a, b } = await prepared(3);
    const bytes = await makePdf(2);
    const impact = await previewDraftReplacement(
      db,
      storage,
      actor(),
      id,
      'lease-v2.pdf',
      bytes,
      limits,
    );
    expect(impact).toMatchObject({
      original: { pages: 3 },
      replacement: { pages: 2, filename: 'lease-v2.pdf' },
      recipientsRetained: 2,
      fieldsTotal: 2,
      fieldsOnMissingPages: 1,
      fieldsToReview: 2,
    });
    // The preview stores nothing.
    expect((await getDocument(db, actor(), id)).file!.pageCount).toBe(3);

    await replaceDraftSource(db, storage, actor(), id, 'lease-v2.pdf', bytes, limits);
    const d = await getDocument(db, actor(), id);
    expect(d.file).toMatchObject({ pageCount: 2, originalFilename: 'lease-v2.pdf' });
    expect(d.recipients).toHaveLength(2);
    expect(d.fields.every((f) => f.reviewRequired)).toBe(true);
    expect(d.fields.find((f) => f.recipientId === b.id)!.page).toBe(2);
    const issues = await markReadyToSend(db, actor(), id);
    expect(issues.some((i) => /placement checked/.test(i.message))).toBe(true);

    // Confirming placements in the field editor clears the review flag.
    await saveFields(db, actor(), id, [box(a.id, 1), box(b.id, 2)]);
    expect(await markReadyToSend(db, actor(), id)).toEqual([]);
    await sendForSignature(db, storage, actor(), id, TEST);
    await expect(
      replaceDraftSource(db, storage, actor(), id, 'x.pdf', bytes, limits),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
});
