import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDb } from '@st/db';
import {
  AppError,
  MemoryStorage,
  createWorkspace,
  createDocumentFromUpload,
  createFolder,
  renameFolder,
  deleteFolder,
  listFolders,
  setStarred,
  moveToFolder,
  documentStates,
  libraryNavCounts,
  searchLibrary,
} from '../src';
import { APP_URL } from './env';
import { addMember, makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const storage = new MemoryStorage();
const LIMITS = { maxBytes: 5 * 1024 * 1024, maxPages: 20 };
let owner: string;
let mate: string;
let outsider: string;
let ws: string;
let docA: string;
let docB: string;

beforeAll(async () => {
  owner = await makeUser('lib_owner');
  mate = await makeUser('lib_mate');
  outsider = await makeUser('lib_out');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Library Co' })).id;
  await addMember(ws, mate, 'admin');
  const up = async (title: string) =>
    (
      await createDocumentFromUpload(
        db,
        storage,
        { userId: owner },
        {
          workspaceId: ws,
          title,
          documentType: 'contract',
          filename: `${title}.pdf`,
          bytes: await makePdf(1),
        },
        LIMITS,
      )
    ).id;
  docA = await up('Alpha contract');
  docB = await up('Beta contract');
});
afterAll(() => close());

describe('documents library', () => {
  it('folders are private, named once, and deleting keeps documents', async () => {
    const f = await createFolder(db, { userId: owner }, ws, 'Contracts');
    await expect(createFolder(db, { userId: owner }, ws, 'contracts')).rejects.toThrow(
      /already have/,
    );
    await expect(createFolder(db, { userId: owner }, ws, '  ')).rejects.toThrow();
    expect(await listFolders(db, { userId: mate }, ws)).toEqual([]);
    await expect(renameFolder(db, { userId: mate }, f.id, 'Mine now')).rejects.toThrow(AppError);
    await expect(createFolder(db, { userId: outsider }, ws, 'x')).rejects.toThrow(AppError);

    const moved = await moveToFolder(db, { userId: owner }, [docA], f.id);
    expect(moved).toEqual({ updated: 1, failed: [] });
    expect((await listFolders(db, { userId: owner }, ws))[0]).toMatchObject({
      name: 'Contracts',
      count: 1,
    });
    const inFolder = await searchLibrary(db, { userId: owner }, ws, { folder: f.id });
    expect(inFolder.rows.map((r) => r.id)).toEqual([docA]);
    // A teammate cannot put a document into someone else's folder.
    expect((await moveToFolder(db, { userId: mate }, [docB], f.id)).failed).toEqual([docB]);

    await renameFolder(db, { userId: owner }, f.id, 'Signed contracts');
    await deleteFolder(db, { userId: owner }, f.id);
    expect(await listFolders(db, { userId: owner }, ws)).toEqual([]);
    expect((await documentStates(db, { userId: owner }, [docA]))[docA]?.folderId).toBeNull();
  });

  it('stars belong to one person', async () => {
    await setStarred(db, { userId: owner }, [docB], true);
    expect((await documentStates(db, { userId: owner }, [docB]))[docB]?.starred).toBe(true);
    expect(await documentStates(db, { userId: mate }, [docB])).toEqual({});
    const starred = await searchLibrary(db, { userId: owner }, ws, { starred: true });
    expect(starred.rows.map((r) => r.id)).toEqual([docB]);
    expect((await searchLibrary(db, { userId: mate }, ws, { starred: true })).rows).toEqual([]);
    expect((await libraryNavCounts(db, { userId: owner }, ws)).starred).toBe(1);
    // Outsiders cannot star documents they cannot see.
    expect((await setStarred(db, { userId: outsider }, [docB], true)).failed).toEqual([docB]);
  });

  it('shared with me lists documents created by others; stage filters work', async () => {
    const shared = await searchLibrary(db, { userId: mate }, ws, { scope: 'shared' });
    expect(shared.rows.map((r) => r.id).sort()).toEqual([docA, docB].sort());
    expect((await searchLibrary(db, { userId: owner }, ws, { scope: 'shared' })).rows).toEqual([]);
    expect((await searchLibrary(db, { userId: owner }, ws, { stage: 'draft' })).total).toBe(2);
    expect((await searchLibrary(db, { userId: owner }, ws, { stage: 'completed' })).total).toBe(0);
    expect((await searchLibrary(db, { userId: owner }, ws, { pageSize: 5, page: 1 })).pages).toBe(
      1,
    );
  });
});
