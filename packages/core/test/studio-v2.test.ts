import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createDb, schema } from '@st/db';
import { sql } from 'drizzle-orm';
import {
  SIGNATURE_TEMPLATES,
  TEMPLATE_CATEGORIES,
  STUDIO_FONTS,
  FONT_BY_ID,
  FONT_CATEGORIES,
} from '../src/studio/index';
import {
  createSavedStyle,
  listSavedStyles,
  renameSavedStyle,
  duplicateSavedStyle,
  removeSavedStyle,
  setDefaultSavedStyle,
  studioReconciliation,
  toPdf,
  renderDesign,
  emptyDesign,
  nodeFontLoader,
  availableFormats,
  studioPriceFor,
  resolveStudioSettings,
} from '../src/studio/server';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';
import path from 'node:path';

const { db, close } = createDb(APP_URL, { max: 3 });
const own = createDb(OWNER_URL, { max: 1 });
const fontDir = path.resolve(__dirname, '../../../apps/web/public/studio-fonts');

afterAll(async () => {
  await close();
  await own.close();
});

describe('font library', () => {
  it('lists exactly the 48 curated fonts in four categories, 12 each, with 12 featured', () => {
    const listed = STUDIO_FONTS.filter((f) => f.listed);
    expect(listed).toHaveLength(48);
    for (const c of FONT_CATEGORIES)
      expect(listed.filter((f) => f.category === c.id)).toHaveLength(12);
    expect(
      listed
        .filter((f) => f.featured)
        .map((f) => f.name)
        .sort(),
    ).toEqual(
      [
        'Mrs Saint Delafield',
        'Herr Von Muellerhoff',
        'Allura',
        'Alex Brush',
        'Sacramento',
        'Mr Dafoe',
        'Great Vibes',
        'Arizonia',
        'Qwigley',
        'Pinyon Script',
        'MonteCarlo',
        'Corinthia',
      ].sort(),
    );
    expect(STUDIO_FONTS.every((f) => f.license === 'OFL-1.1' || f.license === 'Apache-2.0')).toBe(
      true,
    );
  });

  it('every listed font file loads and renders an accented name', async () => {
    const load = nodeFontLoader(fontDir);
    for (const f of STUDIO_FONTS.filter((x) => x.listed)) {
      const fonts = await load([f.id]);
      const d = emptyDesign('signature');
      d.text = { ...d.text!, value: 'Zoë Brontë-Núñez', font: f.id };
      const r = renderDesign(d, fonts);
      expect(r.missingFonts, f.id).toEqual([]);
      expect(r.paths.length, f.id).toBeGreaterThan(0);
    }
  });

  it('templates use real listed fonts and cover all eight categories', () => {
    for (const t of SIGNATURE_TEMPLATES) expect(FONT_BY_ID[t.font]?.listed, t.id).toBe(true);
    for (const c of TEMPLATE_CATEGORIES)
      expect(
        SIGNATURE_TEMPLATES.some((t) => t.category === c.id),
        c.id,
      ).toBe(true);
  });
});

describe('PDF artwork export', () => {
  it('produces a one-page vector PDF labelled as artwork', async () => {
    const fonts = await nodeFontLoader(fontDir)(['great-vibes']);
    const d = emptyDesign('signature');
    d.text = { ...d.text!, value: 'Jordan Ellis', font: 'great-vibes' };
    const bytes = await toPdf(renderDesign(d, fonts));
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getSubject()).toMatch(/not a signed agreement/);
    expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/\/Subtype\s*\/Image/);
    expect(availableFormats(d)).toContain('pdf');
  });
});

describe('local Studio price', () => {
  it('uses the settings price unless local checkout is on and the country has an approved price', async () => {
    const s = resolveStudioSettings({});
    expect(await studioPriceFor(db, s, 'US')).toMatchObject({
      amountCents: s.priceCents,
      currency: 'USD',
    });
    expect(await studioPriceFor(db, s, null)).toMatchObject({ local: false });
  });
});

describe('saved styles', () => {
  let a: string, b: string;
  beforeAll(async () => {
    a = await makeUser('ss_a');
    b = await makeUser('ss_b');
  });

  it('are private to their owner and support rename, duplicate, default and remove', async () => {
    const s = await createSavedStyle(
      db,
      { userId: a },
      {
        name: 'Formal navy',
        kind: 'preset',
        config: {
          font: 'great-vibes',
          ink: '#0D1B33',
          params: { slant: 4 },
          elements: [{ type: 'u-straight', curve: 20, thickness: 1 }],
        },
      },
    );
    await expect(
      createSavedStyle(
        db,
        { userId: a },
        { name: 'x', kind: 'font', config: { font: '../etc/passwd' } },
      ),
    ).rejects.toThrow();
    expect(await listSavedStyles(db, { userId: b })).toHaveLength(0);
    await expect(renameSavedStyle(db, { userId: b }, s.id, 'Mine now')).rejects.toMatchObject({
      code: 'not_found',
    });
    await renameSavedStyle(db, { userId: a }, s.id, 'Formal');
    const copy = await duplicateSavedStyle(db, { userId: a }, s.id);
    await setDefaultSavedStyle(db, { userId: a }, copy.id);
    await setDefaultSavedStyle(db, { userId: a }, s.id);
    const list = await listSavedStyles(db, { userId: a });
    expect(list.map((x) => [x.name, x.isDefault])).toEqual([
      ['Formal', true],
      ['Formal (copy)', false],
    ]);
    await removeSavedStyle(db, { userId: a }, copy.id);
    expect(await listSavedStyles(db, { userId: a })).toHaveLength(1);
  });
});

describe('reconciliation', () => {
  it('is for platform admins only', async () => {
    const staff = await makeUser('rc_staff');
    const user = await makeUser('rc_user');
    await own.db.insert(schema.platformAdmins).values({ userId: staff, role: 'founder' });
    expect(Array.isArray(await studioReconciliation(db, staff))).toBe(true);
    await expect(studioReconciliation(db, user)).rejects.toThrow();
    void sql;
  });
});

describe('staging demo data', () => {
  it('refuses outside staging, and is idempotent and clearly synthetic', async () => {
    const { seedStudioDemo } = await import('../src/studio/demo-seed');
    await expect(seedStudioDemo(own.db, { APP_ENV: 'production' })).rejects.toThrow(/staging only/);
    await seedStudioDemo(own.db, { APP_ENV: 'test' });
    await seedStudioDemo(own.db, { APP_ENV: 'test' });
    const rows = (await own.db.execute(
      sql`select d.display_name, d.status, u.email from signature_designs d join "user" u on u.id = d.owner_user_id where u.email like '%@example.test' and d.display_name like '%(demo)'`,
    )) as unknown as { display_name: string; status: string; email: string }[];
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.status === 'purchased')).toHaveLength(1);
  });
});
