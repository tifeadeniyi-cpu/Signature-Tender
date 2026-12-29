import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { sql } from 'drizzle-orm';
import { createDb } from '@st/db';
import {
  MemoryStorage,
  createWorkspace,
  getDocument,
  LIBRARY,
  LIBRARY_BY_SLUG,
  generateLibraryPdf,
  browseTemplates,
  libraryTemplateDetails,
  toggleFavorite,
  createDocumentFromLibraryTemplate,
  customizeLibraryTemplate,
  readLibraryFile,
  createTemplateFromUpload,
  saveTemplateRecipients,
  saveTemplateFields,
  publishTemplate,
  createDocumentFromTemplate,
  setTemplateStatus,
} from '../src';
import { APP_URL, OWNER_URL } from './env';
import { addMember, makePdf, makeUser } from './helpers';

const { db, close } = createDb(APP_URL, { max: 4 });
const own = createDb(OWNER_URL, { max: 1 });
const storage = new MemoryStorage();
const LIMITS = { maxBytes: 5 * 1024 * 1024, maxPages: 50 };
let owner: string, viewer: string, editor: string, ws: string, otherWs: string, outsider: string;

beforeAll(async () => {
  owner = await makeUser('tl_owner');
  viewer = await makeUser('tl_viewer');
  editor = await makeUser('tl_editor');
  outsider = await makeUser('tl_out');
  ws = (await createWorkspace(db, { userId: owner }, { name: 'Library Co' })).id;
  otherWs = (await createWorkspace(db, { userId: outsider }, { name: 'Other Co' })).id;
  await addMember(ws, viewer, 'viewer');
  await addMember(ws, editor, 'editor');
});
afterAll(async () => {
  await close();
  await own.close();
});

const fill = (slug: string) =>
  Object.fromEntries(
    LIBRARY_BY_SLUG[slug]!.variables.map((v) => [
      v.key,
      v.type === 'date'
        ? '2027-03-01'
        : v.type === 'currency' || v.type === 'number'
          ? '1250'
          : v.type === 'email'
            ? 'jordan@example.test'
            : v.type === 'phone'
              ? '+1 555 0100'
              : v.type === 'dropdown'
                ? v.options![0]!
                : v.type === 'checkbox'
                  ? 'true'
                  : `Sample ${v.label}`,
    ]),
  );

describe('library content', () => {
  it('every template is a real PDF with fields for each signing role, inside the page, deterministically', async () => {
    expect(LIBRARY.length).toBeGreaterThanOrEqual(25);
    for (const e of LIBRARY) {
      const g = await generateLibraryPdf(e);
      const pdf = await PDFDocument.load(g.bytes);
      expect(pdf.getPageCount(), e.slug).toBe(g.pageCount);
      const signing = e.roles.filter((r) => r.role !== 'cc');
      for (const r of signing)
        expect(
          g.fields.filter((f) => f.roleKey === r.key && f.type === 'signature'),
          e.slug,
        ).toHaveLength(1);
      expect(g.variables.map((v) => v.key).sort(), e.slug).toEqual(
        e.variables.map((v) => v.key).sort(),
      );
      for (const p of [...g.fields, ...g.variables]) {
        expect(p.x + p.width, e.slug).toBeLessThanOrEqual(1);
        expect(p.y + p.height, e.slug).toBeLessThanOrEqual(1);
        expect(p.page, e.slug).toBeLessThanOrEqual(g.pageCount);
      }
      const again = await generateLibraryPdf(e);
      expect(Buffer.from(again.bytes).equals(Buffer.from(g.bytes)), e.slug).toBe(true);
    }
  });
});

describe('browsing', () => {
  it('lists the curated library with real category counts, search, filters, sort and paging', async () => {
    const all = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      pageSize: 60,
    });
    expect(all.total).toBe(LIBRARY.length);
    const contracts = all.categories.find((c) => c.name === 'Contracts')!;
    expect(contracts.count).toBe(LIBRARY.filter((e) => e.category === 'Contracts').length);
    expect(contracts.subcategories.find((s) => s.name === 'Sales Agreements')!.count).toBe(2);
    const nda = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      q: 'confidential',
    });
    expect(nda.items.map((i) => i.id)).toEqual(
      expect.arrayContaining(['mutual-nda', 'confidentiality-agreement']),
    );
    const seq = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      signers: ['sequential'],
      pageSize: 60,
    });
    expect(seq.items.every((i) => i.signingOrder && i.roles.length > 1)).toBe(true);
    expect(seq.items.some((i) => i.id === 'employment-offer-letter')).toBe(true);
    const az = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      sort: 'name_asc',
      pageSize: 6,
      page: 2,
    });
    expect(az.items).toHaveLength(6);
    const titles = (
      await browseTemplates(db, { userId: owner }, ws, {
        source: 'browse',
        sort: 'name_asc',
        pageSize: 60,
      })
    ).items.map((i) => i.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    // Nothing is labelled popular without real use.
    expect(all.tabCounts.popular).toBe(0);
  });

  it('favourites are per person', async () => {
    expect(await toggleFavorite(db, { userId: owner }, 'lib:sales-agreement')).toEqual({
      favorited: true,
    });
    const mine = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      tab: 'favorites',
    });
    expect(mine.items.map((i) => i.id)).toEqual(['sales-agreement']);
    const theirs = await browseTemplates(db, { userId: viewer }, ws, {
      source: 'browse',
      tab: 'favorites',
    });
    expect(theirs.total).toBe(0);
    expect(await toggleFavorite(db, { userId: owner }, 'lib:sales-agreement')).toEqual({
      favorited: false,
    });
  });
});

describe('use a library template', () => {
  it('creates a draft with values printed, people mapped and fields placed; the template is unchanged', async () => {
    const before = await readLibraryFile(db, { userId: owner }, 'sales-agreement');
    const { documentId } = await createDocumentFromLibraryTemplate(
      db,
      storage,
      { userId: owner },
      ws,
      'sales-agreement',
      {
        title: 'Sale to Morgan Reed',
        recipients: [
          { roleKey: 'seller', name: 'Jordan Ellis', email: 'jordan@example.test' },
          { roleKey: 'buyer', name: 'Morgan Reed', email: 'morgan@example.test' },
        ],
        values: {
          ...fill('sales-agreement'),
          seller_name: 'Jordan Ellis',
          buyer_name: 'Morgan Reed',
        },
      },
    );
    const d = await getDocument(db, { userId: owner }, documentId);
    expect(d.document.status).toBe('preparing');
    expect(d.recipients.map((r) => r.name).sort()).toEqual(['Jordan Ellis', 'Morgan Reed']);
    expect(d.fields.filter((f) => f.type === 'signature')).toHaveLength(2);
    expect((await libraryTemplateDetails(db, { userId: owner }, 'sales-agreement')).pageCount).toBe(
      d.file!.pageCount,
    );
    const after = await readLibraryFile(db, { userId: owner }, 'sales-agreement');
    expect(Buffer.from(after.bytes).equals(Buffer.from(before.bytes))).toBe(true);
    const stamped = await storage.get(d.file!.storageKey);
    expect(Buffer.from(stamped).equals(Buffer.from(before.bytes))).toBe(false);
  });

  it('refuses missing required values, bad emails, unprintable text and missing people', async () => {
    const base = {
      title: 'X',
      recipients: [
        { roleKey: 'seller', name: 'A', email: 'a@example.test' },
        { roleKey: 'buyer', name: 'B', email: 'b@example.test' },
      ],
    };
    await expect(
      createDocumentFromLibraryTemplate(db, storage, { userId: owner }, ws, 'sales-agreement', {
        ...base,
        values: {},
      }),
    ).rejects.toMatchObject({ code: 'invalid', message: /Seller Name is required/ });
    await expect(
      createDocumentFromLibraryTemplate(db, storage, { userId: owner }, ws, 'sales-agreement', {
        ...base,
        values: { ...fill('sales-agreement'), seller_name: '张伟' },
      }),
    ).rejects.toMatchObject({ code: 'invalid', message: /cannot print/ });
    await expect(
      createDocumentFromLibraryTemplate(db, storage, { userId: owner }, ws, 'sales-agreement', {
        ...base,
        recipients: [base.recipients[0]!],
        values: fill('sales-agreement'),
      }),
    ).rejects.toMatchObject({ message: /Add a person for Buyer/ });
  });

  it('only people who can create documents can use templates, and records count towards popularity', async () => {
    await expect(
      createDocumentFromLibraryTemplate(db, storage, { userId: viewer }, ws, 'mutual-nda', {
        title: 'NDA',
        recipients: [
          { roleKey: 'first_party', name: 'A', email: 'a@example.test' },
          { roleKey: 'second_party', name: 'B', email: 'b@example.test' },
        ],
        values: fill('mutual-nda'),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      createDocumentFromLibraryTemplate(db, storage, { userId: outsider }, ws, 'mutual-nda', {
        title: 'NDA',
        recipients: [
          { roleKey: 'first_party', name: 'A', email: 'a@example.test' },
          { roleKey: 'second_party', name: 'B', email: 'b@example.test' },
        ],
        values: fill('mutual-nda'),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const list = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      sort: 'most_used',
    });
    expect(list.items[0]!.id).toBe('sales-agreement');
    expect(list.items[0]!.uses).toBeGreaterThanOrEqual(1);
  });
});

describe('customize and workspace templates', () => {
  it('Customize makes a private workspace copy with roles, fields and variables; viewers cannot', async () => {
    await expect(
      customizeLibraryTemplate(db, storage, { userId: viewer }, ws, 'service-agreement'),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
    const { id } = await customizeLibraryTemplate(
      db,
      storage,
      { userId: owner },
      ws,
      'service-agreement',
    );
    const mine = await browseTemplates(db, { userId: owner }, ws, { source: 'mine' });
    const item = mine.items.find((i) => i.id === id)!;
    expect(item).toMatchObject({
      status: 'draft',
      origin: 'mine',
      canEdit: true,
      roles: ['Customer', 'Provider'],
    });
    expect(item.variableCount).toBe(LIBRARY_BY_SLUG['service-agreement']!.variables.length);
    // A private copy is invisible to teammates.
    const team = await browseTemplates(db, { userId: viewer }, ws, {
      source: 'library',
      availability: ['draft', 'available'],
    });
    expect(team.items.some((i) => i.id === id)).toBe(false);
    // Publish, then use it with fill-in values; older documents keep their version.
    expect(await publishTemplate(db, { userId: owner }, id)).toEqual({ ok: true, version: 1 });
    const [r] = (await own.db.execute(
      sql`select recipients from template_versions where template_id = ${id}::uuid`,
    )) as unknown as {
      recipients: { id: string; label: string }[];
    }[];
    const people = r!.recipients.map((p, i) => ({
      placeholderId: p.id,
      name: `Person ${i}`,
      email: `p${i}@example.test`,
    }));
    const { documentId } = await createDocumentFromTemplate(db, storage, { userId: owner }, id, {
      title: 'Services for Taylor Brooks',
      recipients: people,
      values: fill('service-agreement'),
    });
    const d = await getDocument(db, { userId: owner }, documentId);
    expect(d.document.templateVersionId).toBeTruthy();
    expect(d.fields.length).toBeGreaterThanOrEqual(6);
    await expect(
      createDocumentFromTemplate(db, storage, { userId: owner }, id, {
        title: 'x',
        recipients: people,
        values: {},
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a teammate can use a shared template but only managers can change it, and other workspaces see nothing', async () => {
    const tpl = await createTemplateFromUpload(
      db,
      storage,
      { userId: owner },
      {
        workspaceId: ws,
        title: 'Team Brief',
        category: 'Business',
        documentType: 'agreement',
        filename: 'b.pdf',
        bytes: await makePdf(1),
        shared: true,
      },
      LIMITS,
    );
    const ROLE = crypto.randomUUID();
    await saveTemplateRecipients(
      db,
      { userId: owner },
      tpl.id,
      {
        signingOrderEnabled: false,
        recipients: [{ id: ROLE, label: 'Client', role: 'signer', signingOrder: 1 }],
      },
      { maxSigners: 10 },
    );
    await saveTemplateFields(db, { userId: owner }, tpl.id, [
      { recipientId: ROLE, type: 'signature', page: 1, x: 0.1, y: 0.8, width: 0.2, height: 0.05 },
    ]);
    await publishTemplate(db, { userId: owner }, tpl.id);
    const team = await browseTemplates(db, { userId: editor }, ws, { source: 'team' });
    const item = team.items.find((i) => i.id === tpl.id)!;
    expect(item).toMatchObject({ canUse: true, canEdit: false });
    await expect(
      setTemplateStatus(db, { userId: editor }, tpl.id, 'archive'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await setTemplateStatus(db, { userId: owner }, tpl.id, 'archive');
    expect(
      (await browseTemplates(db, { userId: editor }, ws, { source: 'team' })).items.some(
        (i) => i.id === tpl.id,
      ),
    ).toBe(false);
    const other = await browseTemplates(db, { userId: outsider }, otherWs, { source: 'library' });
    expect(other.items.some((i) => i.kind === 'workspace')).toBe(false);
    await expect(
      browseTemplates(db, { userId: outsider }, ws, { source: 'team' }),
    ).resolves.toMatchObject({ total: 0 });
  });
});

describe('founder admin library management', () => {
  it('platform admins can hide a template and edit its notes; others cannot; customers stop seeing it', async () => {
    const { adminLibrary, updateLibraryEntry, saveLibraryCategory } = await import('../src');
    const { schema } = await import('@st/db');
    const staff = await makeUser('tl_staff');
    await own.db.insert(schema.platformAdmins).values({ userId: staff, role: 'founder' });
    await expect(adminLibrary(db, owner)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      updateLibraryEntry(db, owner, 'quote-acceptance', { status: 'archived' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const lib = await adminLibrary(db, staff);
    expect(lib.entries.length).toBe(LIBRARY.length);
    await updateLibraryEntry(db, staff, 'quote-acceptance', {
      status: 'archived',
      jurisdiction: 'Reviewed for US use only.',
      qualityReviewed: true,
    });
    const seen = await browseTemplates(db, { userId: owner }, ws, {
      source: 'browse',
      pageSize: 60,
    });
    expect(seen.items.some((i) => i.id === 'quote-acceptance')).toBe(false);
    await expect(readLibraryFile(db, { userId: owner }, 'quote-acceptance')).rejects.toMatchObject({
      code: 'not_found',
    });
    await saveLibraryCategory(db, staff, { name: 'Healthcare', displayOrder: 50 });
    const cats = await browseTemplates(db, { userId: owner }, ws, { source: 'browse' });
    expect(cats.categories.some((c) => c.name === 'Healthcare')).toBe(true);
    await updateLibraryEntry(db, staff, 'quote-acceptance', { status: 'published' });
  });
});
