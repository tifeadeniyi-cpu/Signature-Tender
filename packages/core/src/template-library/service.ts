import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database, type Tx } from '@st/db';
import { AppError } from '../errors';
import { recordAudit } from '../audit';
import { documentSettingsSchema } from '../documents';
import { getConfigValue } from '../config';
import type { ObjectStorage } from '../storage';
import { sha256Hex } from '../signing-crypto';
import {
  LIBRARY_BY_SLUG,
  LIBRARY_CATEGORIES,
  LIBRARY_CONTENT_VERSION,
  REVIEW_NOTICE,
  type LibraryEntry,
  type TemplateVariable,
} from './content';
import {
  formatValue,
  generateLibraryPdf,
  stampValues,
  standardFontFor,
  unprintable,
  type GeneratedTemplate,
  type VariablePlacement,
} from './generate';

type Meta = { ipAddress?: string | null; userAgent?: string | null };
const uuid = z.string().uuid();

// ---------------------------------------------------------------------------------------------
// Library PDFs: generated from content, once per process.

const generated = new Map<string, Promise<GeneratedTemplate & { sha256: string }>>();

export function libraryPdf(slug: string) {
  const entry = LIBRARY_BY_SLUG[slug];
  if (!entry) throw new AppError('not_found', 'Template not found');
  let p = generated.get(slug);
  if (!p) {
    p = generateLibraryPdf(entry).then((g) => ({ ...g, sha256: sha256Hex(g.bytes) }));
    generated.set(slug, p);
  }
  return p;
}

async function libraryRow(tx: Tx, slug: string) {
  const [row] = await tx
    .select()
    .from(schema.templateLibrary)
    .where(eq(schema.templateLibrary.slug, slug));
  if (!row || !LIBRARY_BY_SLUG[slug]) throw new AppError('not_found', 'Template not found');
  return row;
}

/** Library template file, for previews. Only published entries (RLS) are readable. */
export async function readLibraryFile(db: Database, actor: ActorContext, slug: string) {
  await withActor(db, actor, (tx) => libraryRow(tx, slug));
  const g = await libraryPdf(slug);
  return { bytes: g.bytes, filename: `${slug}.pdf` };
}

// ---------------------------------------------------------------------------------------------
// Fill-in values

export function validateValues(
  variables: TemplateVariable[],
  raw: Record<string, unknown>,
  font?: { encodeText: (s: string) => unknown },
) {
  const values: Record<string, string> = {};
  const errors: Record<string, string> = {};
  for (const v of variables) {
    const s =
      typeof raw[v.key] === 'string'
        ? (raw[v.key] as string).trim()
        : raw[v.key] === true
          ? 'true'
          : '';
    const value = s || v.defaultValue || '';
    if (!value) {
      if (v.required) errors[v.key] = `${v.label} is required.`;
      continue;
    }
    if (value.length > (v.type === 'long_text' || v.type === 'address' ? 600 : 160))
      errors[v.key] = `${v.label} is too long.`;
    else if (v.type === 'email' && !z.string().email().safeParse(value).success)
      errors[v.key] = 'Enter a valid email address.';
    else if (
      (v.type === 'number' || v.type === 'currency') &&
      !Number.isFinite(Number(value.replace(/[,\s$£€]/g, '')))
    )
      errors[v.key] = 'Enter a number.';
    else if (v.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value))
      errors[v.key] = 'Choose a date.';
    else if (v.type === 'phone' && !/^[+()\d\s.-]{5,25}$/.test(value))
      errors[v.key] = 'Enter a phone number.';
    else if (v.type === 'dropdown' && v.options && !v.options.includes(value))
      errors[v.key] = 'Choose one of the options.';
    else values[v.key] = value;
    if (font && values[v.key]) {
      const bad = unprintable(values[v.key]!, font as never);
      if (bad.length) {
        delete values[v.key];
        errors[v.key] =
          `The document font cannot print ${bad.map((c) => `“${c}”`).join(' ')}. Use Latin letters for this value.`;
      }
    }
  }
  return { values, errors };
}

// ---------------------------------------------------------------------------------------------
// Catalogue

export const BROWSE_SOURCES = ['browse', 'mine', 'team', 'library'] as const;
export const BROWSE_TABS = ['all', 'popular', 'new', 'organization', 'favorites'] as const;
export const TEMPLATE_SORTS = [
  'most_used',
  'recent_added',
  'recent_updated',
  'name_asc',
  'name_desc',
  'most_favorited',
] as const;

export const browseQuery = z.object({
  source: z.enum(BROWSE_SOURCES).catch('browse'),
  tab: z.enum(BROWSE_TABS).catch('all'),
  category: z.string().max(60).catch(''),
  subcategory: z.string().max(60).catch(''),
  q: z.string().trim().max(200).catch(''),
  origin: z.array(z.enum(['library', 'mine', 'team'])).catch([]),
  signers: z.array(z.enum(['none', 'one', 'multiple', 'sequential', 'parallel'])).catch([]),
  availability: z.array(z.enum(['available', 'draft', 'archived'])).catch([]),
  updated: z.enum(['', '7', '30']).catch(''),
  sort: z.enum(TEMPLATE_SORTS).catch('most_used'),
  page: z.coerce.number().int().min(1).max(500).catch(1),
  pageSize: z.coerce.number().int().min(6).max(60).catch(24),
});
export type BrowseQuery = z.input<typeof browseQuery>;

export interface CatalogItem {
  key: string;
  kind: 'library' | 'workspace';
  id: string;
  title: string;
  description: string;
  category: string;
  subcategory: string | null;
  tags: string[];
  origin: 'library' | 'mine' | 'team';
  ownerName: string | null;
  status: 'published' | 'draft' | 'archived';
  pageCount: number;
  roles: string[];
  signingOrder: boolean;
  fieldCount: number;
  variableCount: number;
  jurisdiction: string | null;
  createdAt: string;
  updatedAt: string;
  uses: number;
  favorites: number;
  favorited: boolean;
  isNew: boolean;
  isPopular: boolean;
  canEdit: boolean;
  canUse: boolean;
  versionNumber: number | null;
}

async function can(tx: Tx, ws: string, perm: string) {
  const [r] = (await tx.execute(
    sql`select st_has_permission(${ws}::uuid, ${perm}) as ok`,
  )) as unknown as { ok: boolean }[];
  return Boolean(r?.ok);
}

/**
 * Everything the person may see: published library templates, plus their workspace's templates
 * that row-level security lets them read (shared ones, and their own private ones). Filtered,
 * counted and paged on the server.
 */
export async function browseTemplates(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: Partial<BrowseQuery> = {},
) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const f = browseQuery.parse(raw);
  const newDays = await getConfigValue(db, 'templates.new_days', 30);
  const popularMin = await getConfigValue(db, 'templates.popular_min_uses', 5);
  return withActor(db, actor, async (tx) => {
    const canView = await can(tx, workspaceId, 'templates.view');
    const canManage = await can(tx, workspaceId, 'templates.manage');
    const canCreateDocs = await can(tx, workspaceId, 'documents.create');
    const lib = await tx.select().from(schema.templateLibrary);
    const ws = canView
      ? ((await tx.execute(sql`
          select t.id, t.title, t.description, t.category, t.subcategory, t.tags, t.status::text as status,
                 t.shared, t.created_by, u.name as owner_name, t.created_at, t.updated_at, t.published_version,
                 v.page_count, v.recipients, v.fields, v.variables, v.signing_order_enabled, v.version
          from templates t
          join "user" u on u.id = t.created_by
          join lateral (
            select * from template_versions x where x.template_id = t.id order by x.version desc limit 1
          ) v on true
          where t.workspace_id = ${workspaceId}::uuid and t.deleted_at is null
          limit 500`)) as unknown as {
          id: string;
          title: string;
          description: string;
          category: string;
          subcategory: string | null;
          tags: string[] | null;
          status: 'draft' | 'active' | 'archived';
          shared: boolean;
          created_by: string;
          owner_name: string;
          created_at: string;
          updated_at: string;
          published_version: number;
          page_count: number;
          recipients: { label: string; role: string }[];
          fields: unknown[];
          variables: unknown[];
          signing_order_enabled: boolean;
          version: number;
        }[])
      : [];
    const pop = (await tx.execute(
      sql`select * from st_template_popularity(${workspaceId}::uuid)`,
    )) as unknown as {
      library_slug: string | null;
      template_id: string | null;
      uses: number;
    }[];
    const uses = new Map(
      pop.map((p) => [p.library_slug ? `lib:${p.library_slug}` : p.template_id!, p.uses]),
    );
    const favs = await tx
      .select({ t: schema.templateFavorites.templateId, l: schema.templateFavorites.librarySlug })
      .from(schema.templateFavorites)
      .where(eq(schema.templateFavorites.userId, actor.userId));
    const favSet = new Set(favs.map((x) => (x.l ? `lib:${x.l}` : x.t!)));
    const now = Date.now();
    const recent = (d: string | Date) => now - new Date(d).getTime() < newDays * 86_400_000;

    const items: CatalogItem[] = [];
    for (const r of lib) {
      const e = LIBRARY_BY_SLUG[r.slug];
      if (!e) continue;
      const key = `lib:${r.slug}`;
      const signers = e.roles.filter((x) => x.role !== 'cc');
      items.push({
        key,
        kind: 'library',
        id: r.slug,
        title: e.title,
        description: e.description,
        category: r.category,
        subcategory: r.subcategory,
        tags: r.tags,
        origin: 'library',
        ownerName: 'Signature Tender',
        status:
          r.status === 'published' ? 'published' : r.status === 'draft' ? 'draft' : 'archived',
        pageCount: 0,
        roles: e.roles.map((x) => x.label),
        signingOrder: e.signingOrder && signers.length > 1,
        fieldCount: signers.length * 3,
        variableCount: e.variables.length,
        jurisdiction: r.jurisdiction || null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        uses: uses.get(key) ?? 0,
        favorites: 0,
        favorited: favSet.has(key),
        isNew: recent(r.createdAt),
        isPopular: (uses.get(key) ?? 0) >= popularMin,
        canEdit: false,
        canUse: canCreateDocs && r.status === 'published',
        versionNumber: LIBRARY_CONTENT_VERSION,
      });
    }
    for (const t of ws) {
      const signers = (t.recipients ?? []).filter((x) => x.role !== 'cc');
      const mine = t.created_by === actor.userId;
      items.push({
        key: t.id,
        kind: 'workspace',
        id: t.id,
        title: t.title,
        description: t.description,
        category: t.category,
        subcategory: t.subcategory,
        tags: t.tags ?? [],
        origin: mine ? 'mine' : 'team',
        ownerName: mine ? 'You' : t.owner_name,
        status: t.status === 'active' ? 'published' : t.status,
        pageCount: t.page_count,
        roles: (t.recipients ?? []).map((x) => x.label),
        signingOrder: t.signing_order_enabled && signers.length > 1,
        fieldCount: (t.fields ?? []).length,
        variableCount: (t.variables ?? []).length,
        jurisdiction: null,
        createdAt: new Date(t.created_at).toISOString(),
        updatedAt: new Date(t.updated_at).toISOString(),
        uses: uses.get(t.id) ?? 0,
        favorites: 0,
        favorited: favSet.has(t.id),
        isNew: recent(t.created_at),
        isPopular: (uses.get(t.id) ?? 0) >= popularMin,
        canEdit: canManage && (mine || t.shared),
        canUse: canCreateDocs && t.status === 'active' && t.published_version > 0,
        versionNumber: t.version,
      });
    }

    // Source (the five action cards): Browse = curated library; My = mine; Team = shared by
    // teammates; Library = everything this person can use or manage.
    const bySource = items.filter((i) =>
      f.source === 'browse'
        ? i.origin === 'library'
        : f.source === 'mine'
          ? i.origin === 'mine'
          : f.source === 'team'
            ? i.origin === 'team'
            : true,
    );
    // Archived and drafts only show when asked for (or in My Templates).
    const visible = bySource.filter((i) =>
      f.availability.length
        ? f.availability.some((a) =>
            a === 'available' ? i.status === 'published' : i.status === a,
          )
        : f.source === 'mine'
          ? i.status !== 'archived'
          : i.status === 'published',
    );
    const q = f.q.toLowerCase();
    const matchesQ = (i: CatalogItem) =>
      !q ||
      [i.title, i.description, i.category, i.subcategory ?? '', ...i.tags, i.ownerName ?? ''].some(
        (s) => s.toLowerCase().includes(q),
      );
    const matchesFilters = (i: CatalogItem) => {
      if (f.origin.length && !f.origin.includes(i.origin)) return false;
      if (
        f.updated &&
        Date.now() - new Date(i.updatedAt).getTime() > Number(f.updated) * 86_400_000
      )
        return false;
      if (f.signers.length) {
        const n = i.roles.length;
        const ok = f.signers.some((s) =>
          s === 'none'
            ? n === 0
            : s === 'one'
              ? n === 1
              : s === 'multiple'
                ? n > 1
                : s === 'sequential'
                  ? n > 1 && i.signingOrder
                  : n > 1 && !i.signingOrder,
        );
        if (!ok) return false;
      }
      return true;
    };
    const tabOf = (i: CatalogItem, tab: (typeof BROWSE_TABS)[number]) =>
      tab === 'all'
        ? true
        : tab === 'popular'
          ? i.isPopular
          : tab === 'new'
            ? i.isNew
            : tab === 'organization'
              ? i.kind === 'workspace'
              : i.favorited;
    const base = visible.filter((i) => matchesQ(i) && matchesFilters(i));
    const tabCounts = Object.fromEntries(
      BROWSE_TABS.map((t) => [t, base.filter((i) => tabOf(i, t)).length]),
    ) as Record<(typeof BROWSE_TABS)[number], number>;
    const inTab = base.filter((i) => tabOf(i, f.tab));
    // Category counts reflect what this person can see with the current search and filters.
    const categoryCounts: Record<string, number> = {};
    for (const i of inTab) {
      categoryCounts[i.category] = (categoryCounts[i.category] ?? 0) + 1;
      if (i.subcategory)
        categoryCounts[`${i.category}/${i.subcategory}`] =
          (categoryCounts[`${i.category}/${i.subcategory}`] ?? 0) + 1;
    }
    const inCat = inTab.filter(
      (i) =>
        (!f.category || i.category === f.category) &&
        (!f.subcategory || i.subcategory === f.subcategory),
    );
    const sorted = [...inCat].sort((a, b) => {
      switch (f.sort) {
        case 'recent_added':
          return b.createdAt.localeCompare(a.createdAt);
        case 'recent_updated':
          return b.updatedAt.localeCompare(a.updatedAt);
        case 'name_asc':
          return a.title.localeCompare(b.title);
        case 'name_desc':
          return b.title.localeCompare(a.title);
        case 'most_favorited':
          return Number(b.favorited) - Number(a.favorited) || a.title.localeCompare(b.title);
        default:
          return b.uses - a.uses || a.title.localeCompare(b.title);
      }
    });
    const start = (f.page - 1) * f.pageSize;
    const libCats = await tx.select().from(schema.templateLibraryCategories);
    const tops = libCats
      .filter((c) => !c.parentName)
      .sort((a, b) => a.displayOrder - b.displayOrder);
    const extra = [...new Set(items.map((i) => i.category))].filter(
      (c) => !tops.some((t) => t.name === c),
    );
    return {
      query: f,
      items: sorted.slice(start, start + f.pageSize),
      total: sorted.length,
      tabCounts,
      allCount: inTab.length,
      categories: [
        ...tops.map((c) => ({
          name: c.name,
          icon: c.icon,
          count: categoryCounts[c.name] ?? 0,
          subcategories: libCats
            .filter((s) => s.parentName === c.name)
            .sort((a, b) => a.displayOrder - b.displayOrder)
            .map((s) => ({ name: s.name, count: categoryCounts[`${c.name}/${s.name}`] ?? 0 })),
        })),
        ...extra.map((name) => ({
          name,
          icon: null,
          count: categoryCounts[name] ?? 0,
          subcategories: [],
        })),
      ],
      canManage,
      canCreateDocs,
      canView,
    };
  });
}

/** Full details for the preview panel and the Use flow. */
export async function libraryTemplateDetails(db: Database, actor: ActorContext, slug: string) {
  const row = await withActor(db, actor, (tx) => libraryRow(tx, slug));
  const e = LIBRARY_BY_SLUG[slug]!;
  const g = await libraryPdf(slug);
  return {
    slug,
    title: e.title,
    description: e.description,
    category: row.category,
    subcategory: row.subcategory,
    tags: row.tags,
    jurisdiction: row.jurisdiction,
    reviewNotice: REVIEW_NOTICE,
    roles: e.roles,
    signingOrder: e.signingOrder,
    variables: e.variables,
    pageCount: g.pageCount,
    fields: g.fields.map((x) => ({ roleKey: x.roleKey, type: x.type })),
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    contentVersion: LIBRARY_CONTENT_VERSION,
  };
}

// ---------------------------------------------------------------------------------------------
// Favourites and usage

export async function toggleFavorite(db: Database, actor: ActorContext, key: string) {
  const lib = key.startsWith('lib:') ? key.slice(4) : null;
  if (!lib && !uuid.safeParse(key).success) throw new AppError('not_found', 'Template not found');
  return withActor(db, actor, async (tx) => {
    const where = and(
      eq(schema.templateFavorites.userId, actor.userId),
      lib
        ? eq(schema.templateFavorites.librarySlug, lib)
        : eq(schema.templateFavorites.templateId, key),
    );
    const [existing] = await tx
      .select({ id: schema.templateFavorites.id })
      .from(schema.templateFavorites)
      .where(where);
    if (existing) {
      await tx.delete(schema.templateFavorites).where(eq(schema.templateFavorites.id, existing.id));
      return { favorited: false };
    }
    if (lib) await libraryRow(tx, lib);
    else {
      // Only templates this person can see (RLS) can be favourited.
      const [t] = await tx
        .select({ id: schema.templates.id })
        .from(schema.templates)
        .where(eq(schema.templates.id, key));
      if (!t) throw new AppError('not_found', 'Template not found');
    }
    await tx
      .insert(schema.templateFavorites)
      .values({ userId: actor.userId, librarySlug: lib, templateId: lib ? null : key });
    return { favorited: true };
  });
}

export async function recordTemplateUsage(
  tx: Tx,
  e: {
    userId: string;
    workspaceId?: string | null;
    librarySlug?: string | null;
    templateId?: string | null;
    templateVersionId?: string | null;
    documentId?: string | null;
    action: 'view' | 'use' | 'customize' | 'favorite' | 'duplicate';
  },
) {
  await tx.insert(schema.templateUsage).values({
    userId: e.userId,
    workspaceId: e.workspaceId ?? null,
    librarySlug: e.librarySlug ?? null,
    templateId: e.templateId ?? null,
    templateVersionId: e.templateVersionId ?? null,
    documentId: e.documentId ?? null,
    action: e.action,
  });
}

export async function recordTemplateView(db: Database, actor: ActorContext, key: string) {
  const lib = key.startsWith('lib:') ? key.slice(4) : null;
  if (!lib && !uuid.safeParse(key).success) return;
  await withActor(db, actor, (tx) =>
    recordTemplateUsage(tx, {
      userId: actor.userId,
      librarySlug: lib,
      templateId: lib ? null : key,
      action: 'view',
    }),
  ).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// Use a library template

export const useLibrarySchema = z.object({
  title: z.string().trim().min(1, 'Document name is required').max(200),
  recipients: z
    .array(
      z.object({
        roleKey: z.string().min(1).max(60),
        name: z.string().trim().min(1, 'Name is required').max(120),
        email: z.string().trim().toLowerCase().email('Enter a valid email'),
      }),
    )
    .min(1),
  values: z.record(z.string(), z.union([z.string(), z.boolean()])).default({}),
});

/**
 * Creates a new draft document in the workspace from a library template: the PDF with the
 * filled-in values printed on it, people for each role, and the signing fields in place. The
 * library template itself never changes. Nothing is sent; the draft goes on to the normal
 * Send for Signature steps (and any payment or credits happen there, once).
 */
export async function createDocumentFromLibraryTemplate(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workspaceId: string,
  slug: string,
  raw: z.input<typeof useLibrarySchema>,
  opts: { locale?: string; currency?: string } = {},
  meta: Meta = {},
): Promise<{ documentId: string }> {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const input = useLibrarySchema.parse(raw);
  const e = LIBRARY_BY_SLUG[slug];
  if (!e) throw new AppError('not_found', 'Template not found');
  await withActor(db, actor, async (tx) => {
    const row = await libraryRow(tx, slug);
    if (row.status !== 'published')
      throw new AppError('conflict', 'This template is not available right now.');
    if (!(await can(tx, workspaceId, 'documents.create')))
      throw new AppError('forbidden', 'Your role does not allow creating documents.');
  });
  const { values, errors } = validateValues(e.variables, input.values, await standardFontFor());
  const first = Object.values(errors)[0];
  if (first) throw new AppError('invalid', first);
  const emails = new Set<string>();
  const people = new Map(input.recipients.map((r) => [r.roleKey, r]));
  for (const role of e.roles) {
    const p = people.get(role.key);
    if (!p) throw new AppError('invalid', `Add a person for ${role.label}.`);
    if (emails.has(p.email))
      throw new AppError(
        'invalid',
        `${p.email} is listed more than once. Each person can appear once.`,
      );
    emails.add(p.email);
  }
  const g = await libraryPdf(slug);
  const printed = Object.fromEntries(
    e.variables
      .filter((v) => values[v.key])
      .map((v) => [v.key, formatValue(v, values[v.key]!, opts.locale, opts.currency)]),
  );
  const bytes = await stampValues(g.bytes, g.variables, printed);
  return createDraftFromBytes(db, storage, actor, workspaceId, {
    title: input.title,
    documentType: e.documentType,
    bytes,
    filename: `${slug}.pdf`,
    signingOrder: e.signingOrder,
    people: e.roles.map((r, i) => ({
      ...people.get(r.key)!,
      role: r.role,
      key: r.key,
      order: e.signingOrder ? i + 1 : 1,
      colorIndex: i,
    })),
    fields: g.fields.map((f) => ({ ...f, personKey: f.roleKey })),
    usage: { librarySlug: slug },
    audit: { from: 'library', slug, contentVersion: LIBRARY_CONTENT_VERSION },
    meta,
  });
}

/** Shared by library and workspace templates: stores the file and builds the draft. */
export async function createDraftFromBytes(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workspaceId: string,
  d: {
    title: string;
    documentType: string;
    bytes: Uint8Array;
    filename: string;
    signingOrder: boolean;
    settings?: unknown;
    emailMessage?: string | null;
    people: {
      key: string;
      name: string;
      email: string;
      role: 'signer' | 'approver' | 'cc';
      order: number;
      colorIndex: number;
      authMethod?: string;
    }[];
    fields: {
      personKey: string;
      type: string;
      page: number;
      x: number;
      y: number;
      width: number;
      height: number;
      required: boolean;
      label?: string | null;
      options?: string[] | null;
    }[];
    templateId?: string | null;
    templateVersionId?: string | null;
    usage: {
      librarySlug?: string | null;
      templateId?: string | null;
      templateVersionId?: string | null;
    };
    audit: Record<string, unknown>;
    meta: Meta;
  },
): Promise<{ documentId: string }> {
  const { PDFDocument } = await import('pdf-lib');
  const pageCount = (await PDFDocument.load(d.bytes, { updateMetadata: false })).getPageCount();
  const sha = sha256Hex(d.bytes);
  const documentId = crypto.randomUUID();
  const key = `ws/${workspaceId}/doc/${documentId}/v1/${crypto.randomUUID()}.pdf`;
  await storage.put(key, d.bytes, 'application/pdf');
  try {
    await withActor(db, actor, async (tx) => {
      await tx.insert(schema.documents).values({
        id: documentId,
        workspaceId,
        createdBy: actor.userId,
        title: d.title,
        documentType: d.documentType,
        status: 'preparing',
        pageCount,
        signingOrderEnabled: d.signingOrder,
        settings: documentSettingsSchema.parse(d.settings ?? {}),
        emailMessage: d.emailMessage ?? null,
        templateId: d.templateId ?? null,
        templateVersionId: d.templateVersionId ?? null,
      });
      await tx.insert(schema.documentFiles).values({
        workspaceId,
        documentId,
        version: 1,
        storageKey: key,
        originalFilename: d.filename,
        contentType: 'application/pdf',
        sizeBytes: d.bytes.byteLength,
        sha256: sha,
        pageCount,
        createdBy: actor.userId,
      });
      const ids = new Map<string, string>();
      for (const p of d.people) {
        const [row] = await tx
          .insert(schema.documentRecipients)
          .values({
            workspaceId,
            documentId,
            name: p.name,
            email: p.email,
            role: p.role,
            signingOrder: p.order,
            authMethod: (p.authMethod ?? 'email_link') as 'email_link',
            colorIndex: p.colorIndex,
          })
          .returning({ id: schema.documentRecipients.id });
        ids.set(p.key, row!.id);
      }
      const fields = d.fields.filter((f) => ids.has(f.personKey));
      if (fields.length)
        await tx.insert(schema.documentFields).values(
          fields.map((f) => ({
            workspaceId,
            documentId,
            recipientId: ids.get(f.personKey)!,
            type: f.type as 'signature',
            page: f.page,
            x: f.x,
            y: f.y,
            width: f.width,
            height: f.height,
            required: f.required,
            label: f.label ?? null,
            options: f.options ?? null,
          })),
        );
      await recordTemplateUsage(tx, {
        userId: actor.userId,
        workspaceId,
        documentId,
        action: 'use',
        ...d.usage,
      });
      await recordAudit(tx, {
        workspaceId,
        actorUserId: actor.userId,
        action: 'document.created_from_template',
        targetType: 'document',
        targetId: documentId,
        metadata: { ...d.audit, sha256: sha },
        ...d.meta,
      });
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
  return { documentId };
}

// ---------------------------------------------------------------------------------------------
// Customize: a workspace copy of a library template

export async function customizeLibraryTemplate(
  db: Database,
  storage: ObjectStorage,
  actor: ActorContext,
  workspaceId: string,
  slug: string,
  opts: { shared?: boolean } = {},
  meta: Meta = {},
): Promise<{ id: string }> {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const e = LIBRARY_BY_SLUG[slug];
  if (!e) throw new AppError('not_found', 'Template not found');
  const row = await withActor(db, actor, async (tx) => {
    const r = await libraryRow(tx, slug);
    if (!(await can(tx, workspaceId, 'templates.manage')))
      throw new AppError('forbidden', 'Your role does not allow creating templates.');
    return r;
  });
  const g = await libraryPdf(slug);
  const templateId = crypto.randomUUID();
  const key = `ws/${workspaceId}/tpl/${templateId}/${crypto.randomUUID()}.pdf`;
  await storage.put(key, g.bytes, 'application/pdf');
  const roles = e.roles.map((r, i) => ({
    id: crypto.randomUUID(),
    key: r.key,
    label: r.label,
    role: r.role,
    signingOrder: e.signingOrder ? i + 1 : 1,
    authMethod: 'email_link',
    colorIndex: i,
  }));
  const roleId = new Map(roles.map((r) => [r.key, r.id]));
  try {
    await withActor(db, actor, async (tx) => {
      await tx.insert(schema.templates).values({
        id: templateId,
        workspaceId,
        createdBy: actor.userId,
        title: e.title,
        description: e.description,
        category: row.category,
        subcategory: row.subcategory,
        tags: row.tags,
        documentType: e.documentType,
        shared: opts.shared ?? false,
        librarySlug: slug,
      });
      await tx.insert(schema.templateVersions).values({
        workspaceId,
        templateId,
        version: 1,
        storageKey: key,
        originalFilename: `${slug}.pdf`,
        sizeBytes: g.bytes.byteLength,
        sha256: g.sha256,
        pageCount: g.pageCount,
        recipients: roles.map(({ key: _k, ...r }) => r),
        fields: g.fields.map((f) => ({
          id: crypto.randomUUID(),
          recipientId: roleId.get(f.roleKey)!,
          type: f.type,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          required: f.required,
          label: null,
          options: null,
        })),
        variables: e.variables.map((v) => ({
          ...v,
          placement: g.variables.find((p) => p.key === v.key) ?? null,
        })),
        settings: documentSettingsSchema.parse({}),
        signingOrderEnabled: e.signingOrder,
        changeNotes: `Copied from the Signature Tender Library (${e.title}).`,
        createdBy: actor.userId,
      });
      await recordTemplateUsage(tx, {
        userId: actor.userId,
        workspaceId,
        librarySlug: slug,
        templateId,
        action: 'customize',
      });
      await recordAudit(tx, {
        workspaceId,
        actorUserId: actor.userId,
        action: 'template.created',
        targetType: 'template',
        targetId: templateId,
        metadata: { fromLibrary: slug, sha256: g.sha256 },
        ...meta,
      });
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
  return { id: templateId };
}

export const LIBRARY_CATEGORY_TREE = LIBRARY_CATEGORIES;
export type { LibraryEntry, TemplateVariable, VariablePlacement };
