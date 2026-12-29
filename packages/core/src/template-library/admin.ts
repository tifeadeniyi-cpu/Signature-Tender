import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type Database } from '@st/db';
import { AppError } from '../errors';
import { recordAudit } from '../audit';
import { LIBRARY_BY_SLUG } from './content';

/**
 * Founder Admin: manage the curated Signature Tender Library only. Customer and workspace
 * templates are not listed or readable here. Row-level security limits every write to platform
 * admins; each change is audited.
 */

export async function adminLibrary(db: Database, staffUserId: string) {
  return withActor(db, { userId: staffUserId }, async (tx) => {
    const [ok] = (await tx.execute(sql`select st_is_platform_admin() as ok`)) as unknown as {
      ok: boolean;
    }[];
    if (!ok?.ok) throw new AppError('forbidden', 'Platform admins only.');
    const rows = await tx
      .select()
      .from(schema.templateLibrary)
      .orderBy(schema.templateLibrary.displayOrder);
    const cats = await tx
      .select()
      .from(schema.templateLibraryCategories)
      .orderBy(schema.templateLibraryCategories.displayOrder);
    const usage = (await tx.execute(
      sql`select * from st_template_library_report()`,
    )) as unknown as {
      library_slug: string;
      views: number;
      uses: number;
      customizes: number;
      favorites: number;
    }[];
    const u = new Map(usage.map((x) => [x.library_slug, x]));
    return {
      entries: rows.map((r) => ({
        ...r,
        title: LIBRARY_BY_SLUG[r.slug]?.title ?? r.slug,
        roles: LIBRARY_BY_SLUG[r.slug]?.roles.map((x) => x.label) ?? [],
        usage: u.get(r.slug) ?? { views: 0, uses: 0, customizes: 0, favorites: 0 },
      })),
      categories: cats,
    };
  });
}

const entryPatch = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  subcategory: z.string().trim().max(60).nullable().optional(),
  jurisdiction: z.string().trim().max(240).optional(),
  featured: z.boolean().optional(),
  qualityReviewed: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(12).optional(),
});

export async function updateLibraryEntry(
  db: Database,
  staffUserId: string,
  slug: string,
  raw: z.input<typeof entryPatch>,
) {
  const p = entryPatch.parse(raw);
  if (!LIBRARY_BY_SLUG[slug]) throw new AppError('not_found', 'Template not found');
  await withActor(db, { userId: staffUserId }, async (tx) => {
    const { qualityReviewed, ...rest } = p;
    const res = await tx
      .update(schema.templateLibrary)
      .set({
        ...rest,
        ...(qualityReviewed === undefined
          ? {}
          : { qualityReviewedAt: qualityReviewed ? new Date() : null }),
        updatedAt: new Date(),
      })
      .where(eq(schema.templateLibrary.slug, slug))
      .returning({ slug: schema.templateLibrary.slug });
    if (!res.length) throw new AppError('forbidden', 'Platform admins only.');
    await recordAudit(tx, {
      workspaceId: null,
      actorUserId: staffUserId,
      action: 'template_library.updated',
      targetType: 'template_library',
      targetId: slug,
      metadata: p,
    });
  });
}

export async function saveLibraryCategory(
  db: Database,
  staffUserId: string,
  raw: {
    name: string;
    parentName?: string | null;
    icon?: string | null;
    status?: 'active' | 'hidden';
    displayOrder?: number;
  },
) {
  const v = z
    .object({
      name: z.string().trim().min(1).max(60),
      parentName: z.string().trim().max(60).nullable().optional(),
      icon: z.string().trim().max(40).nullable().optional(),
      status: z.enum(['active', 'hidden']).default('active'),
      displayOrder: z.number().int().min(0).max(999).default(100),
    })
    .parse(raw);
  await withActor(db, { userId: staffUserId }, async (tx) => {
    const [ok] = (await tx.execute(sql`select st_is_platform_admin() as ok`)) as unknown as {
      ok: boolean;
    }[];
    if (!ok?.ok) throw new AppError('forbidden', 'Platform admins only.');
    const existing = (await tx.execute(
      sql`select id from template_library_categories where name = ${v.name} and coalesce(parent_name, '') = ${v.parentName ?? ''}`,
    )) as unknown as { id: string }[];
    if (existing[0])
      await tx
        .update(schema.templateLibraryCategories)
        .set({ icon: v.icon ?? null, status: v.status, displayOrder: v.displayOrder })
        .where(eq(schema.templateLibraryCategories.id, existing[0].id));
    else
      await tx.insert(schema.templateLibraryCategories).values({
        name: v.name,
        parentName: v.parentName ?? null,
        icon: v.icon ?? null,
        status: v.status,
        displayOrder: v.displayOrder,
      });
    await recordAudit(tx, {
      workspaceId: null,
      actorUserId: staffUserId,
      action: 'template_library.category_saved',
      targetType: 'template_library_category',
      targetId: v.name,
      metadata: v,
    });
  });
}
