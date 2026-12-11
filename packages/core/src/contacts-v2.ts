import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type Database, type ActorContext, type Tx } from '@st/db';
import { AppError } from './errors';
import { recordAudit } from './audit';
import { logContactActivity } from './contacts';

/**
 * Contacts v2 (staging): groups, tags, external organizations, favorites, notes, related records
 * and activity. Row-level security decides which contacts a person sees; every child record
 * follows its contact. A contact relationship never grants access to a document: related
 * documents come from queries that the documents' own policies filter.
 */

const uuid = z.string().uuid();
const isUuid = (v: unknown): v is string => uuid.safeParse(v).success;

async function canManage(tx: Tx, ws: string) {
  const [r] = (await tx.execute(
    sql`select st_has_permission(${ws}::uuid, 'contacts.manage') as ok`,
  )) as unknown as { ok: boolean }[];
  return Boolean(r?.ok);
}
async function requireManage(tx: Tx, ws: string) {
  if (!(await canManage(tx, ws)))
    throw new AppError('forbidden', 'Your role does not allow editing contacts.');
}
async function contactWorkspace(tx: Tx, contactId: string) {
  if (!isUuid(contactId)) throw new AppError('not_found', 'Contact not found');
  const [c] = await tx
    .select({ id: schema.contacts.id, workspaceId: schema.contacts.workspaceId })
    .from(schema.contacts)
    .where(eq(schema.contacts.id, contactId));
  if (!c) throw new AppError('not_found', 'Contact not found');
  return c.workspaceId;
}

// ---------------------------------------------------------------------------------------------
// Directory list

export const CONTACT_SORTS = [
  'name_asc',
  'name_desc',
  'recent',
  'updated',
  'last_used',
  'organization',
  'frequent',
] as const;

export const contactListQuery = z.object({
  q: z.string().trim().max(200).catch(''),
  group: z.string().catch(''),
  tag: z.string().trim().toLowerCase().max(30).catch(''),
  org: z.string().catch(''),
  type: z.string().max(20).catch(''),
  view: z.enum(['all', 'archived', 'favorites', 'mine', 'shared']).catch('all'),
  sort: z.enum(CONTACT_SORTS).catch('name_asc'),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
  size: z.coerce.number().int().min(5).max(100).catch(10),
});
export type ContactListQuery = z.input<typeof contactListQuery>;

export interface ContactRow {
  id: string;
  name: string;
  email: string;
  jobTitle: string | null;
  contactType: string;
  tags: string[];
  visibility: 'shared' | 'private';
  lastUsedAt: string | null;
  archivedAt: string | null;
  organization: { id: string; name: string } | null;
  groups: { id: string; name: string; color: string | null }[];
  favorite: boolean;
}

/** Contacts linked to a recipient row: the saved link, or (for older rows) the same address. */
const linkedTo = (alias: string) =>
  sql.raw(`(${alias}.contact_id = c.id or (${alias}.contact_id is null and ${alias}.workspace_id = c.workspace_id
    and lower(${alias}.email) = any(array[lower(c.email)] || c.extra_emails)))`);

export async function listContactsV2(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: Partial<ContactListQuery> = {},
) {
  if (!isUuid(workspaceId)) return { rows: [] as ContactRow[], total: 0, pages: 1, page: 1 };
  const q = contactListQuery.parse(raw);
  return withActor(db, actor, async (tx) => {
    const where: SQL[] = [
      sql`c.workspace_id = ${workspaceId}::uuid`,
      sql`c.merged_into_contact_id is null`,
    ];
    where.push(q.view === 'archived' ? sql`c.archived_at is not null` : sql`c.archived_at is null`);
    if (q.view === 'favorites')
      where.push(
        sql`exists (select 1 from contact_favorites f where f.contact_id = c.id and f.user_id = ${actor.userId})`,
      );
    if (q.view === 'mine') where.push(sql`c.owner_user_id = ${actor.userId}`);
    if (q.view === 'shared') where.push(sql`c.visibility = 'shared'`);
    if (isUuid(q.group))
      where.push(
        sql`exists (select 1 from contact_group_members m where m.contact_id = c.id and m.group_id = ${q.group}::uuid)`,
      );
    if (isUuid(q.org))
      where.push(
        sql`exists (select 1 from contact_organization_links l where l.contact_id = c.id and l.organization_id = ${q.org}::uuid)`,
      );
    if (q.tag) where.push(sql`${q.tag} = any(c.tags)`);
    if (q.type) where.push(sql`c.contact_type = ${q.type}`);
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      const email = q.q.trim().toLowerCase();
      where.push(sql`(
        c.name ilike ${like} or c.first_name ilike ${like} or c.last_name ilike ${like}
        or c.email ilike ${like} or ${email} = any(c.extra_emails) or c.phone ilike ${like}
        or c.company ilike ${like} or c.job_title ilike ${like}
        or exists (select 1 from unnest(c.tags) t where t ilike ${like})
        or exists (select 1 from contact_organization_links l join contact_organizations o on o.id = l.organization_id
                   where l.contact_id = c.id and o.name ilike ${like})
        or exists (select 1 from contact_group_members m join contact_groups g on g.id = m.group_id
                   where m.contact_id = c.id and g.name ilike ${like})
      )`);
    }
    const whereSql = sql.join(where, sql` and `);
    const order = {
      name_asc: sql`lower(c.name) asc`,
      name_desc: sql`lower(c.name) desc`,
      recent: sql`c.created_at desc`,
      updated: sql`c.updated_at desc`,
      last_used: sql`c.last_used_at desc nulls last`,
      organization: sql`lower(coalesce(po.name, c.company, '')) asc nulls last, lower(c.name) asc`,
      frequent: sql`(select count(*) from request_recipients rr where rr.contact_id = c.id) desc, lower(c.name) asc`,
    }[q.sort];
    const [cnt] = (await tx.execute(
      sql`select count(*)::int as n from contacts c where ${whereSql}`,
    )) as unknown as { n: number }[];
    const n = cnt?.n ?? 0;
    const pages = Math.max(1, Math.ceil(n / q.size));
    const page = Math.min(q.page, pages);
    const rows = (await tx.execute(sql`
      select c.id, c.name, c.email, c.job_title, c.contact_type, c.tags, c.visibility::text as visibility,
             c.last_used_at, c.archived_at, po.id as org_id, coalesce(po.name, c.company) as org_name,
             exists (select 1 from contact_favorites f where f.contact_id = c.id and f.user_id = ${actor.userId}) as favorite,
             coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color) order by g.name)
                       from contact_group_members m join contact_groups g on g.id = m.group_id
                       where m.contact_id = c.id and g.archived_at is null), '[]') as groups
      from contacts c
      left join lateral (
        select o.id, o.name from contact_organization_links l join contact_organizations o on o.id = l.organization_id
        where l.contact_id = c.id order by l.is_primary desc, l.created_at asc limit 1
      ) po on true
      where ${whereSql}
      order by ${order}, c.id
      limit ${q.size} offset ${(page - 1) * q.size}
    `)) as unknown as Record<string, unknown>[];
    return {
      rows: rows.map((r): ContactRow => ({
        id: r.id as string,
        name: r.name as string,
        email: r.email as string,
        jobTitle: (r.job_title as string) ?? null,
        contactType: r.contact_type as string,
        tags: (r.tags as string[]) ?? [],
        visibility: r.visibility as 'shared' | 'private',
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at as string).toISOString() : null,
        archivedAt: r.archived_at ? new Date(r.archived_at as string).toISOString() : null,
        organization: r.org_name
          ? { id: (r.org_id as string) ?? '', name: r.org_name as string }
          : null,
        groups: r.groups as ContactRow['groups'],
        favorite: Boolean(r.favorite),
      })),
      total: n,
      pages,
      page,
    };
  });
}

/** Counts for the left panel and the tabs. Only contacts the viewer can see are counted. */
export async function contactsNav(db: Database, actor: ActorContext, workspaceId: string) {
  if (!isUuid(workspaceId)) return null;
  return withActor(db, actor, async (tx) => {
    const [c] = (await tx.execute(sql`
      select count(*) filter (where archived_at is null)::int as all,
             count(*) filter (where archived_at is not null)::int as archived,
             count(*) filter (where archived_at is null and exists (select 1 from contact_favorites f
               where f.contact_id = contacts.id and f.user_id = ${actor.userId}))::int as favorites
      from contacts where workspace_id = ${workspaceId}::uuid and merged_into_contact_id is null
    `)) as unknown as { all: number; archived: number; favorites: number }[];
    const groups = (await tx.execute(sql`
      select g.id, g.name, g.description, g.color, g.visibility::text as visibility, g.owner_user_id,
             (select count(*)::int from contact_group_members m join contacts c on c.id = m.contact_id
              where m.group_id = g.id and c.archived_at is null) as count
      from contact_groups g where g.workspace_id = ${workspaceId}::uuid and g.archived_at is null
      order by lower(g.name)
    `)) as unknown as {
      id: string;
      name: string;
      description: string | null;
      color: string | null;
      visibility: string;
      owner_user_id: string;
      count: number;
    }[];
    const tags = (await tx.execute(sql`
      select t as tag, count(*)::int as count from contacts, unnest(tags) t
      where workspace_id = ${workspaceId}::uuid and archived_at is null and merged_into_contact_id is null
      group by t order by count(*) desc, t limit 40
    `)) as unknown as { tag: string; count: number }[];
    const [o] = (await tx.execute(
      sql`select count(*)::int as n from contact_organizations where workspace_id = ${workspaceId}::uuid and archived_at is null`,
    )) as unknown as { n: number }[];
    return {
      all: c?.all ?? 0,
      archived: c?.archived ?? 0,
      favorites: c?.favorites ?? 0,
      organizations: o?.n ?? 0,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        description: g.description,
        color: g.color,
        visibility: g.visibility,
        mine: g.owner_user_id === actor.userId,
        count: g.count,
      })),
      tags,
      canManage: await canManage(tx, workspaceId),
    };
  });
}

/** Up to eight matches for a signer or share picker: exact address first, then name or company. */
export async function searchContactsForPicker(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  term: string,
) {
  const t = term.trim().slice(0, 120);
  if (!isUuid(workspaceId) || t.length < 1) return [];
  const like = `%${t.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const exact = t.toLowerCase();
  return withActor(db, actor, async (tx) => {
    const rows = (await tx.execute(sql`
      select c.id, c.name, c.email, c.extra_emails, c.job_title,
             coalesce((select o.name from contact_organization_links l join contact_organizations o on o.id = l.organization_id
                       where l.contact_id = c.id order by l.is_primary desc limit 1), c.company) as org,
             (lower(c.email) = ${exact} or ${exact} = any(c.extra_emails)) as exact
      from contacts c
      where c.workspace_id = ${workspaceId}::uuid and c.archived_at is null and c.merged_into_contact_id is null
        and (c.name ilike ${like} or c.email ilike ${like} or c.company ilike ${like} or ${exact} = any(c.extra_emails))
      order by exact desc, c.last_used_at desc nulls last, lower(c.name)
      limit 8
    `)) as unknown as {
      id: string;
      name: string;
      email: string;
      extra_emails: string[];
      job_title: string | null;
      org: string | null;
      exact: boolean;
    }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      emails: [r.email, ...(r.extra_emails ?? [])],
      jobTitle: r.job_title,
      organization: r.org,
      exact: r.exact,
    }));
  });
}

// ---------------------------------------------------------------------------------------------
// Groups

const groupInput = z.object({
  name: z.string().trim().min(1, 'Name is required').max(60),
  description: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((v) => v || null),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .nullable()
    .catch(null),
  visibility: z.enum(['shared', 'private']).catch('shared'),
});

export async function createContactGroup(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  raw: z.input<typeof groupInput>,
) {
  const input = groupInput.parse(raw);
  if (!isUuid(workspaceId)) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    await requireManage(tx, workspaceId);
    const [dup] =
      (await tx.execute(sql`select 1 from contact_groups where workspace_id = ${workspaceId}::uuid
      and lower(name) = lower(${input.name}) and archived_at is null`)) as unknown as unknown[];
    if (dup) throw new AppError('conflict', `A group named ${input.name} already exists.`);
    const [g] = await tx
      .insert(schema.contactGroups)
      .values({ ...input, workspaceId, ownerUserId: actor.userId })
      .returning();
    return g!;
  });
}

export async function updateContactGroup(
  db: Database,
  actor: ActorContext,
  groupId: string,
  raw: z.input<typeof groupInput>,
) {
  const input = groupInput.parse(raw);
  if (!isUuid(groupId)) throw new AppError('not_found', 'Group not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .update(schema.contactGroups)
      .set(input)
      .where(eq(schema.contactGroups.id, groupId))
      .returning();
    if (!res.length) throw new AppError('not_found', 'Group not found');
    return res[0]!;
  });
}

/** Archives or deletes a group. Its contacts are never deleted. */
export async function removeContactGroup(
  db: Database,
  actor: ActorContext,
  groupId: string,
  mode: 'archive' | 'delete',
) {
  if (!isUuid(groupId)) throw new AppError('not_found', 'Group not found');
  return withActor(db, actor, async (tx) => {
    const res =
      mode === 'archive'
        ? await tx
            .update(schema.contactGroups)
            .set({ archivedAt: new Date() })
            .where(eq(schema.contactGroups.id, groupId))
            .returning({ id: schema.contactGroups.id })
        : await tx
            .delete(schema.contactGroups)
            .where(eq(schema.contactGroups.id, groupId))
            .returning({ id: schema.contactGroups.id });
    if (!res.length) throw new AppError('not_found', 'Group not found');
  });
}

export async function setGroupMembership(
  db: Database,
  actor: ActorContext,
  groupId: string,
  contactIds: string[],
  add: boolean,
) {
  const ids = contactIds.filter(isUuid).slice(0, 500);
  if (!isUuid(groupId) || !ids.length) return { changed: 0 };
  return withActor(db, actor, async (tx) => {
    const [g] = await tx
      .select()
      .from(schema.contactGroups)
      .where(eq(schema.contactGroups.id, groupId));
    if (!g) throw new AppError('not_found', 'Group not found');
    await requireManage(tx, g.workspaceId);
    let changed = 0;
    for (const id of ids) {
      if (add) {
        const r = await tx
          .insert(schema.contactGroupMembers)
          .values({ groupId, contactId: id })
          .onConflictDoNothing()
          .returning({ id: schema.contactGroupMembers.contactId });
        if (r.length) {
          changed++;
          await logContactActivity(tx, id, actor.userId, 'group_added', {
            type: 'group',
            id: groupId,
            detail: g.name,
          });
        }
      } else {
        const r = await tx
          .delete(schema.contactGroupMembers)
          .where(
            and(
              eq(schema.contactGroupMembers.groupId, groupId),
              eq(schema.contactGroupMembers.contactId, id),
            ),
          )
          .returning({ id: schema.contactGroupMembers.contactId });
        if (r.length) {
          changed++;
          await logContactActivity(tx, id, actor.userId, 'group_removed', {
            type: 'group',
            id: groupId,
            detail: g.name,
          });
        }
      }
    }
    return { changed };
  });
}

// ---------------------------------------------------------------------------------------------
// Tags (kept on the contact; these helpers rename, merge and remove them across the workspace)

const tagName = z.string().trim().toLowerCase().min(1).max(30);

export async function setContactTags(
  db: Database,
  actor: ActorContext,
  contactIds: string[],
  tags: string[],
  add: boolean,
) {
  const ids = contactIds.filter(isUuid).slice(0, 500);
  const list = [
    ...new Set(
      tags
        .map((t) => tagName.safeParse(t))
        .filter((t) => t.success)
        .map((t) => t.data!),
    ),
  ];
  if (!ids.length || !list.length) return { changed: 0 };
  return withActor(db, actor, async (tx) => {
    const ws = await contactWorkspace(tx, ids[0]!);
    await requireManage(tx, ws);
    const arr = sql`array[${sql.join(
      list.map((t) => sql`${t}`),
      sql`, `,
    )}]::text[]`;
    const res = (await tx.execute(
      add
        ? sql`update contacts set tags = (select array(select distinct unnest(tags || ${arr})))[1:20], updated_at = now()
            where id = any(${sql`array[${sql.join(
              ids.map((i) => sql`${i}::uuid`),
              sql`, `,
            )}]`}) and workspace_id = ${ws}::uuid and not (tags @> ${arr}) returning id`
        : sql`update contacts set tags = array(select t from unnest(tags) t where not t = any(${arr})), updated_at = now()
            where id = any(${sql`array[${sql.join(
              ids.map((i) => sql`${i}::uuid`),
              sql`, `,
            )}]`}) and workspace_id = ${ws}::uuid and tags && ${arr} returning id`,
    )) as unknown as { id: string }[];
    for (const r of res)
      await logContactActivity(tx, r.id, actor.userId, add ? 'tag_added' : 'tag_removed', {
        type: 'tag',
        id: list.join(','),
        detail: list.join(', '),
      });
    return { changed: res.length };
  });
}

/** Renames a tag everywhere in the workspace; renaming onto an existing tag merges the two. */
export async function renameContactTag(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  from: string,
  to: string | null,
) {
  const f = tagName.parse(from);
  const t = to === null ? null : tagName.parse(to);
  if (!isUuid(workspaceId)) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    await requireManage(tx, workspaceId);
    const res = (await tx.execute(
      t
        ? sql`update contacts set tags = array(select distinct case when x = ${f} then ${t} else x end from unnest(tags) x), updated_at = now()
            where workspace_id = ${workspaceId}::uuid and ${f} = any(tags) returning id`
        : sql`update contacts set tags = array_remove(tags, ${f}), updated_at = now()
            where workspace_id = ${workspaceId}::uuid and ${f} = any(tags) returning id`,
    )) as unknown as { id: string }[];
    return { changed: res.length };
  });
}

// ---------------------------------------------------------------------------------------------
// External organizations

const orgInput = z.object({
  name: z.string().trim().min(1, 'Name is required').max(160),
  industry: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => v || null),
  website: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => v || null),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .optional()
    .transform((v) => v || null)
    .refine((v) => !v || z.string().email().safeParse(v).success, 'Enter a valid email'),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => v || null),
  address: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((v) => v || null),
  country: z
    .string()
    .trim()
    .max(60)
    .optional()
    .transform((v) => v || null),
  notes: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((v) => v || null),
});

export async function listContactOrganizations(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  term = '',
) {
  if (!isUuid(workspaceId)) return [];
  const like = `%${term
    .trim()
    .slice(0, 100)
    .replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  return withActor(db, actor, async (tx) => {
    const rows = (await tx.execute(sql`
      select o.id, o.name, o.industry, o.website, o.email, o.phone, o.country,
             (select count(*)::int from contact_organization_links l join contacts c on c.id = l.contact_id
              where l.organization_id = o.id and c.archived_at is null) as contacts
      from contact_organizations o
      where o.workspace_id = ${workspaceId}::uuid and o.archived_at is null and o.name ilike ${like}
      order by lower(o.name) limit 200
    `)) as unknown as {
      id: string;
      name: string;
      industry: string | null;
      website: string | null;
      email: string | null;
      phone: string | null;
      country: string | null;
      contacts: number;
    }[];
    return rows;
  });
}

export async function getContactOrganization(db: Database, actor: ActorContext, orgId: string) {
  if (!isUuid(orgId)) throw new AppError('not_found', 'Organization not found');
  return withActor(db, actor, async (tx) => {
    const [o] = await tx
      .select()
      .from(schema.contactOrganizations)
      .where(eq(schema.contactOrganizations.id, orgId));
    if (!o) throw new AppError('not_found', 'Organization not found');
    const contacts = (await tx.execute(sql`
      select c.id, c.name, c.email, c.job_title, l.role, l.is_primary
      from contact_organization_links l join contacts c on c.id = l.contact_id
      where l.organization_id = ${orgId}::uuid order by l.is_primary desc, lower(c.name)
    `)) as unknown as {
      id: string;
      name: string;
      email: string;
      job_title: string | null;
      role: string | null;
      is_primary: boolean;
    }[];
    return { organization: o, contacts, canManage: await canManage(tx, o.workspaceId) };
  });
}

export async function saveContactOrganization(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  orgId: string | null,
  raw: z.input<typeof orgInput>,
) {
  const input = orgInput.parse(raw);
  if (!isUuid(workspaceId)) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    await requireManage(tx, workspaceId);
    const [dup] =
      (await tx.execute(sql`select id from contact_organizations where workspace_id = ${workspaceId}::uuid
      and lower(name) = lower(${input.name}) ${orgId ? sql`and id <> ${orgId}::uuid` : sql``}`)) as unknown as {
        id: string;
      }[];
    if (dup) throw new AppError('conflict', `An organization named ${input.name} already exists.`);
    if (orgId) {
      if (!isUuid(orgId)) throw new AppError('not_found', 'Organization not found');
      const res = await tx
        .update(schema.contactOrganizations)
        .set({ ...input, updatedAt: new Date() })
        .where(
          and(
            eq(schema.contactOrganizations.id, orgId),
            eq(schema.contactOrganizations.workspaceId, workspaceId),
          ),
        )
        .returning();
      if (!res.length) throw new AppError('not_found', 'Organization not found');
      return res[0]!;
    }
    const [o] = await tx
      .insert(schema.contactOrganizations)
      .values({ ...input, workspaceId, ownerUserId: actor.userId })
      .returning();
    return o!;
  });
}

export async function archiveContactOrganization(db: Database, actor: ActorContext, orgId: string) {
  if (!isUuid(orgId)) throw new AppError('not_found', 'Organization not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .update(schema.contactOrganizations)
      .set({ archivedAt: new Date() })
      .where(eq(schema.contactOrganizations.id, orgId))
      .returning({ id: schema.contactOrganizations.id });
    if (!res.length) throw new AppError('not_found', 'Organization not found');
  });
}

/** Links (or relinks with a new role) a contact to an organization in the same workspace. */
export async function linkContactOrganization(
  db: Database,
  actor: ActorContext,
  contactId: string,
  orgId: string,
  opts: { role?: string | null; isPrimary?: boolean } = {},
) {
  if (!isUuid(orgId)) throw new AppError('not_found', 'Organization not found');
  return withActor(db, actor, async (tx) => {
    const ws = await contactWorkspace(tx, contactId);
    await requireManage(tx, ws);
    const [o] = await tx
      .select({ name: schema.contactOrganizations.name })
      .from(schema.contactOrganizations)
      .where(
        and(
          eq(schema.contactOrganizations.id, orgId),
          eq(schema.contactOrganizations.workspaceId, ws),
        ),
      );
    if (!o) throw new AppError('not_found', 'Organization not found');
    const role = opts.role?.trim().slice(0, 80) || null;
    const [cnt] = (await tx.execute(
      sql`select count(*)::int as n from contact_organization_links where contact_id = ${contactId}::uuid`,
    )) as unknown as { n: number }[];
    const n = cnt?.n ?? 0;
    const primary = opts.isPrimary ?? n === 0;
    if (primary)
      await tx
        .update(schema.contactOrganizationLinks)
        .set({ isPrimary: false })
        .where(eq(schema.contactOrganizationLinks.contactId, contactId));
    await tx
      .insert(schema.contactOrganizationLinks)
      .values({ contactId, organizationId: orgId, role, isPrimary: primary })
      .onConflictDoUpdate({
        target: [
          schema.contactOrganizationLinks.contactId,
          schema.contactOrganizationLinks.organizationId,
        ],
        set: { role, isPrimary: primary },
      });
    await logContactActivity(tx, contactId, actor.userId, 'organization_linked', {
      type: 'organization',
      id: orgId,
      detail: o.name,
    });
  });
}

export async function unlinkContactOrganization(
  db: Database,
  actor: ActorContext,
  contactId: string,
  orgId: string,
) {
  if (!isUuid(orgId)) throw new AppError('not_found', 'Organization not found');
  return withActor(db, actor, async (tx) => {
    const ws = await contactWorkspace(tx, contactId);
    await requireManage(tx, ws);
    const res = await tx
      .delete(schema.contactOrganizationLinks)
      .where(
        and(
          eq(schema.contactOrganizationLinks.contactId, contactId),
          eq(schema.contactOrganizationLinks.organizationId, orgId),
        ),
      )
      .returning({ id: schema.contactOrganizationLinks.organizationId });
    if (res.length)
      await logContactActivity(tx, contactId, actor.userId, 'organization_unlinked', {
        type: 'organization',
        id: orgId,
      });
  });
}

// ---------------------------------------------------------------------------------------------
// Favorites and notes

export async function setContactFavorite(
  db: Database,
  actor: ActorContext,
  contactId: string,
  on: boolean,
) {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    if (on)
      await tx
        .insert(schema.contactFavorites)
        .values({ userId: actor.userId, contactId })
        .onConflictDoNothing();
    else
      await tx
        .delete(schema.contactFavorites)
        .where(
          and(
            eq(schema.contactFavorites.userId, actor.userId),
            eq(schema.contactFavorites.contactId, contactId),
          ),
        );
    return on;
  });
}

const noteBody = z.string().trim().min(1, 'Write a note first.').max(4000);

export async function listContactNotes(db: Database, actor: ActorContext, contactId: string) {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    const rows = (await tx.execute(sql`
      select n.id, n.body, n.created_at, n.updated_at, n.author_user_id, u.name as author
      from contact_notes n join "user" u on u.id = n.author_user_id
      where n.contact_id = ${contactId}::uuid order by n.created_at desc limit 200
    `)) as unknown as {
      id: string;
      body: string;
      created_at: string;
      updated_at: string;
      author_user_id: string;
      author: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      body: r.body,
      author: r.author,
      mine: r.author_user_id === actor.userId,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  });
}

export async function addContactNote(
  db: Database,
  actor: ActorContext,
  contactId: string,
  body: string,
) {
  const text = noteBody.parse(body);
  return withActor(db, actor, async (tx) => {
    const ws = await contactWorkspace(tx, contactId);
    await requireManage(tx, ws);
    const [n] = await tx
      .insert(schema.contactNotes)
      .values({ contactId, authorUserId: actor.userId, body: text })
      .returning();
    // The log records that a note was added, never what it says.
    await logContactActivity(tx, contactId, actor.userId, 'note_added');
    return n!;
  });
}

export async function updateContactNote(
  db: Database,
  actor: ActorContext,
  noteId: string,
  body: string,
) {
  const text = noteBody.parse(body);
  if (!isUuid(noteId)) throw new AppError('not_found', 'Note not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .update(schema.contactNotes)
      .set({ body: text, updatedAt: new Date() })
      .where(eq(schema.contactNotes.id, noteId))
      .returning();
    if (!res.length) throw new AppError('forbidden', 'Only the author can edit this note.');
    return res[0]!;
  });
}

export async function deleteContactNote(db: Database, actor: ActorContext, noteId: string) {
  if (!isUuid(noteId)) throw new AppError('not_found', 'Note not found');
  return withActor(db, actor, async (tx) => {
    const res = await tx
      .delete(schema.contactNotes)
      .where(eq(schema.contactNotes.id, noteId))
      .returning({ id: schema.contactNotes.id });
    if (!res.length) throw new AppError('forbidden', 'This note can no longer be deleted.');
  });
}

// ---------------------------------------------------------------------------------------------
// Profile, counts and related records

export interface RelatedDocument {
  documentId: string;
  title: string;
  relationship: string;
  status: string;
  requestId: string | null;
  date: string;
  templateId: string | null;
}
export interface RelatedRequest {
  requestId: string;
  documentId: string;
  title: string;
  role: string;
  emailUsed: string;
  requestStatus: string;
  recipientStatus: string;
  sentAt: string | null;
  signedAt: string | null;
}

async function relatedRequestRows(tx: Tx, contactId: string) {
  return (await tx.execute(sql`
    select sr.id as request_id, d.id as document_id, d.title, d.template_id, rr.role::text as role,
           rr.email as email_used, sr.status::text as request_status, rr.status::text as recipient_status,
           sr.sent_at, rr.signed_at, rr.viewed_at, rr.declined_at, rr.notified_at, sr.completed_at, sr.created_at
    from contacts c
    join request_recipients rr on ${linkedTo('rr')}
    join signing_requests sr on sr.id = rr.request_id
    join documents d on d.id = sr.document_id
    where c.id = ${contactId}::uuid
    order by sr.created_at desc limit 500
  `)) as unknown as Record<string, string | null>[];
}

async function relatedDraftRows(tx: Tx, contactId: string) {
  return (await tx.execute(sql`
    select d.id as document_id, d.title, d.template_id, dr.role::text as role, d.status::text as status, d.updated_at
    from contacts c
    join document_recipients dr on ${linkedTo('dr')}
    join documents d on d.id = dr.document_id
    where c.id = ${contactId}::uuid and d.deleted_at is null
    order by d.updated_at desc limit 500
  `)) as unknown as Record<string, string | null>[];
}

const ROLE_LABEL: Record<string, string> = {
  signer: 'Signer',
  approver: 'Approver',
  cc: 'Recipient',
  viewer: 'Recipient',
};

async function relatedSets(tx: Tx, contactId: string) {
  const requests = await relatedRequestRows(tx, contactId);
  const drafts = await relatedDraftRows(tx, contactId);
  const docs = new Map<string, RelatedDocument>();
  for (const r of requests) {
    if (docs.has(r.document_id!)) continue;
    docs.set(r.document_id!, {
      documentId: r.document_id!,
      title: r.title!,
      relationship: ROLE_LABEL[r.role!] ?? 'Recipient',
      status: r.request_status!,
      requestId: r.request_id ?? null,
      date: new Date(r.sent_at ?? r.created_at!).toISOString(),
      templateId: r.template_id ?? null,
    });
  }
  for (const d of drafts) {
    if (docs.has(d.document_id!)) continue;
    docs.set(d.document_id!, {
      documentId: d.document_id!,
      title: d.title!,
      relationship: ROLE_LABEL[d.role!] ?? 'Recipient',
      status: d.status!,
      requestId: null,
      date: new Date(d.updated_at!).toISOString(),
      templateId: d.template_id ?? null,
    });
  }
  return { requests, documents: [...docs.values()] };
}

/** Contact details plus authorised counts. Counts match what each tab lists. */
export async function contactProfile(db: Database, actor: ActorContext, contactId: string) {
  return withActor(db, actor, async (tx) => {
    if (!isUuid(contactId)) throw new AppError('not_found', 'Contact not found');
    const [c] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
    if (!c) throw new AppError('not_found', 'Contact not found');
    const people = (await tx.execute(
      sql`select id, name from "user" where id in (${c.ownerUserId}, ${
        c.createdBy ?? c.ownerUserId
      })`,
    )) as unknown as { id: string; name: string }[];
    const nameOf = (id: string | null) =>
      id === actor.userId ? 'You' : (people.find((p) => p.id === id)?.name ?? null);
    const orgs = (await tx.execute(sql`
      select o.id, o.name, l.role, l.is_primary from contact_organization_links l
      join contact_organizations o on o.id = l.organization_id
      where l.contact_id = ${contactId}::uuid order by l.is_primary desc, lower(o.name)
    `)) as unknown as { id: string; name: string; role: string | null; is_primary: boolean }[];
    const groups = (await tx.execute(sql`
      select g.id, g.name, g.color from contact_group_members m join contact_groups g on g.id = m.group_id
      where m.contact_id = ${contactId}::uuid and g.archived_at is null order by lower(g.name)
    `)) as unknown as { id: string; name: string; color: string | null }[];
    const [fav] = await tx
      .select({ id: schema.contactFavorites.contactId })
      .from(schema.contactFavorites)
      .where(
        and(
          eq(schema.contactFavorites.userId, actor.userId),
          eq(schema.contactFavorites.contactId, contactId),
        ),
      );
    const rel = await relatedSets(tx, contactId);
    const templateIds = [
      ...new Set(rel.documents.map((d) => d.templateId).filter(Boolean)),
    ] as string[];
    const visibleTemplates = templateIds.length
      ? await tx
          .select({ id: schema.templates.id })
          .from(schema.templates)
          .where(inArray(schema.templates.id, templateIds))
      : [];
    const [act] = (await tx.execute(
      sql`select count(*)::int as n from contact_activity where contact_id = ${contactId}::uuid`,
    )) as unknown as { n: number }[];
    const signingEvents = rel.requests.reduce(
      (n, r) => n + [r.notified_at, r.viewed_at, r.signed_at, r.declined_at].filter(Boolean).length,
      0,
    );
    const lastUsed = [c.lastUsedAt?.toISOString(), ...rel.requests.map((r) => r.sent_at)]
      .filter(Boolean)
      .map((d) => new Date(d!).getTime())
      .sort((a, b) => b - a)[0];
    return {
      contact: {
        ...c,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        lastUsedAt: lastUsed ? new Date(lastUsed).toISOString() : null,
        archivedAt: c.archivedAt?.toISOString() ?? null,
      },
      ownerName: nameOf(c.ownerUserId),
      addedBy: nameOf(c.createdBy ?? c.ownerUserId),
      organizations: orgs.map((o) => ({
        id: o.id,
        name: o.name,
        role: o.role,
        isPrimary: o.is_primary,
      })),
      groups,
      favorite: Boolean(fav),
      canManage: await canManage(tx, c.workspaceId),
      counts: {
        documents: rel.documents.length,
        signingRequests: rel.requests.length,
        templates: visibleTemplates.length,
        organizations: orgs.length,
        groups: groups.length,
        activity: (act?.n ?? 0) + signingEvents,
      },
    };
  });
}

export async function contactRelatedDocuments(
  db: Database,
  actor: ActorContext,
  contactId: string,
) {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    return (await relatedSets(tx, contactId)).documents;
  });
}

export async function contactRelatedRequests(
  db: Database,
  actor: ActorContext,
  contactId: string,
): Promise<RelatedRequest[]> {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    return (await relatedRequestRows(tx, contactId)).map((r) => ({
      requestId: r.request_id!,
      documentId: r.document_id!,
      title: r.title!,
      role: ROLE_LABEL[r.role!] ?? 'Recipient',
      emailUsed: r.email_used!,
      requestStatus: r.request_status!,
      recipientStatus: r.recipient_status!,
      sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
      signedAt: r.signed_at ? new Date(r.signed_at).toISOString() : null,
    }));
  });
}

/** Templates used for documents involving this contact, limited to templates the viewer can see. */
export async function contactRelatedTemplates(
  db: Database,
  actor: ActorContext,
  contactId: string,
) {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    const docs = (await relatedSets(tx, contactId)).documents.filter((d) => d.templateId);
    if (!docs.length) return [];
    const ids = [...new Set(docs.map((d) => d.templateId!))];
    const rows = (await tx.execute(sql`
      select t.id, t.name, tc.name as category from templates t
      left join template_categories tc on tc.id = t.category_id
      where t.id = any(${sql`array[${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )}]`})
    `)) as unknown as { id: string; name: string; category: string | null }[];
    return rows.map((t) => {
      const used = docs.filter((d) => d.templateId === t.id);
      return {
        templateId: t.id,
        name: t.name,
        category: t.category,
        usageCount: used.length,
        lastUsed:
          used
            .map((d) => d.date)
            .sort()
            .at(-1) ?? null,
        documents: used.map((d) => ({ id: d.documentId, title: d.title })),
      };
    });
  });
}

export interface ContactActivityItem {
  id: string;
  kind: 'contact' | 'documents' | 'signing' | 'organizations' | 'groups';
  event: string;
  label: string;
  at: string;
  actor: string | null;
  related: { type: string; id: string; label: string | null } | null;
}

const EVENT_LABEL: Record<string, [ContactActivityItem['kind'], string]> = {
  contact_created: ['contact', 'Contact created'],
  contact_updated: ['contact', 'Contact updated'],
  contact_merged: ['contact', 'Contact merged'],
  contact_archived: ['contact', 'Contact archived'],
  contact_restored: ['contact', 'Contact restored'],
  note_added: ['contact', 'Note added'],
  tag_added: ['groups', 'Tag added'],
  tag_removed: ['groups', 'Tag removed'],
  group_added: ['groups', 'Added to group'],
  group_removed: ['groups', 'Removed from group'],
  organization_linked: ['organizations', 'Organization linked'],
  organization_unlinked: ['organizations', 'Organization unlinked'],
  signing_invitation_sent: ['signing', 'Signing invitation sent'],
  document_shared: ['documents', 'Document shared'],
};

/**
 * Activity: the contact's own log plus real signing events from linked recipients (invitation
 * delivered, viewed, signed, declined). Nothing is inferred beyond what those records show.
 */
export async function contactActivityFeed(db: Database, actor: ActorContext, contactId: string) {
  return withActor(db, actor, async (tx) => {
    await contactWorkspace(tx, contactId);
    const own = (await tx.execute(sql`
      select a.id, a.event, a.related_type, a.related_id, a.detail, a.created_at, a.actor_user_id, u.name as actor
      from contact_activity a left join "user" u on u.id = a.actor_user_id
      where a.contact_id = ${contactId}::uuid order by a.created_at desc limit 300
    `)) as unknown as Record<string, string | null>[];
    const items: ContactActivityItem[] = own.map((a) => {
      const [kind, label] = EVENT_LABEL[a.event!] ?? ['contact', a.event!];
      return {
        id: a.id!,
        kind,
        event: a.event!,
        label: a.detail && kind !== 'contact' ? `${label}: ${a.detail}` : label,
        at: new Date(a.created_at!).toISOString(),
        actor: a.actor_user_id === actor.userId ? 'You' : (a.actor ?? null),
        related:
          a.related_type && a.related_id
            ? { type: a.related_type, id: a.related_id, label: a.detail ?? null }
            : null,
      };
    });
    for (const r of await relatedRequestRows(tx, contactId)) {
      const rel = { type: 'signing_request', id: r.request_id!, label: r.title ?? null };
      const add = (key: string, at: string | null | undefined, label: string) => {
        if (at)
          items.push({
            id: `${r.request_id}:${key}`,
            kind: 'signing',
            event: key,
            label: `${label}: ${r.title}`,
            at: new Date(at).toISOString(),
            actor: null,
            related: rel,
          });
      };
      add('invitation_delivered', r.notified_at, 'Invitation emailed');
      add('document_viewed', r.viewed_at, 'Document viewed');
      add('document_signed', r.signed_at, 'Document signed');
      add('document_declined', r.declined_at, 'Signing declined');
      if (r.request_status === 'completed')
        add('request_completed', r.completed_at, 'Signing completed');
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  });
}

/** Archive or restore many contacts at once. */
export async function setContactsArchived(
  db: Database,
  actor: ActorContext,
  contactIds: string[],
  archived: boolean,
) {
  const ids = contactIds.filter(isUuid).slice(0, 500);
  if (!ids.length) return { changed: 0 };
  return withActor(db, actor, async (tx) => {
    const ws = await contactWorkspace(tx, ids[0]!);
    await requireManage(tx, ws);
    const res = await tx
      .update(schema.contacts)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(and(inArray(schema.contacts.id, ids), eq(schema.contacts.workspaceId, ws)))
      .returning({ id: schema.contacts.id });
    for (const r of res)
      await logContactActivity(
        tx,
        r.id,
        actor.userId,
        archived ? 'contact_archived' : 'contact_restored',
      );
    await recordAudit(tx, {
      workspaceId: ws,
      actorUserId: actor.userId,
      action: archived ? 'contact.archived' : 'contact.restored',
      targetType: 'contact',
      targetId: ids[0]!,
      metadata: { count: res.length },
    });
    return { changed: res.length };
  });
}

// ---------------------------------------------------------------------------------------------
// Staging demonstration data (the caller allows this only on staging)

const DEMO = [
  [
    'Morgan Reed',
    'morgan.reed@reedconsulting.example',
    'Reed Consulting',
    'client',
    'Managing Partner',
  ],
  ['Alex Brooks', 'alex.brooks@brookslaw.example', 'Brooks Law Group', 'legal', 'Attorney'],
  [
    'Casey Johnson',
    'casey.johnson@horizontech.example',
    'Horizon Tech',
    'vendor',
    'Account Manager',
  ],
  ['Drew Lawson', 'drew.lawson@lawsonbuild.example', 'Lawson Builders', 'contractor', 'Owner'],
  ['Emerson Tate', 'emerson.tate@tateventures.example', 'Tate Ventures', 'partner', 'Principal'],
  [
    'Jamie Parker',
    'jamie.parker@parkercreative.example',
    'Parker Creative',
    'client',
    'Creative Director',
  ],
  ['Riley Lane', 'riley.lane@lanecapital.example', 'Lane Capital', 'client', 'Analyst'],
  ['Skylar Kim', 'skylar.kim@kimsolutions.example', 'Kim Solutions', 'vendor', 'Founder'],
  [
    'Taylor Cole',
    'taylor.cole@colelogistics.example',
    'Cole Logistics',
    'vendor',
    'Operations Lead',
  ],
  ['Vivian White', 'vivian.white@whiteadvisors.example', 'White Advisors', 'partner', 'Advisor'],
] as const;
const DEMO_GROUPS: [string, string, string[]][] = [
  ['Clients', '#2563eb', ['client']],
  ['Vendors', '#7c3aed', ['vendor']],
  ['Partners', '#0d9488', ['partner']],
  ['Contractors', '#c2410c', ['contractor']],
];

/**
 * Adds ten fictional contacts (example.invalid-style addresses that cannot receive mail), their
 * organizations and four groups to one workspace. Running it again adds nothing new.
 */
export async function seedDemoContacts(db: Database, actor: ActorContext, workspaceId: string) {
  if (!isUuid(workspaceId)) throw new AppError('not_found', 'Workspace not found');
  return withActor(db, actor, async (tx) => {
    await requireManage(tx, workspaceId);
    let added = 0;
    const groupIds = new Map<string, string>();
    for (const [name, color] of DEMO_GROUPS) {
      const [g] = await tx
        .select({ id: schema.contactGroups.id })
        .from(schema.contactGroups)
        .where(
          and(
            eq(schema.contactGroups.workspaceId, workspaceId),
            sql`lower(${schema.contactGroups.name}) = lower(${name})`,
          ),
        );
      groupIds.set(
        name,
        g?.id ??
          (
            await tx
              .insert(schema.contactGroups)
              .values({ workspaceId, ownerUserId: actor.userId, name, color })
              .returning({ id: schema.contactGroups.id })
          )[0]!.id,
      );
    }
    for (const [name, email, org, type, title] of DEMO) {
      const [exists] = await tx
        .select({ id: schema.contacts.id })
        .from(schema.contacts)
        .where(
          and(
            eq(schema.contacts.workspaceId, workspaceId),
            sql`lower(${schema.contacts.email}) = ${email}`,
            isNull(schema.contacts.archivedAt),
          ),
        );
      if (exists) continue;
      const [first, last] = name.split(' ');
      const [c] = await tx
        .insert(schema.contacts)
        .values({
          workspaceId,
          ownerUserId: actor.userId,
          createdBy: actor.userId,
          name,
          firstName: first,
          lastName: last,
          email,
          company: org,
          jobTitle: title,
          contactType: type,
          tags: ['active', type],
          source: 'staging_demo',
          preferredMethod: 'email',
        })
        .returning({ id: schema.contacts.id });
      added++;
      let [o] = await tx
        .select({ id: schema.contactOrganizations.id })
        .from(schema.contactOrganizations)
        .where(
          and(
            eq(schema.contactOrganizations.workspaceId, workspaceId),
            sql`lower(${schema.contactOrganizations.name}) = lower(${org})`,
          ),
        );
      if (!o)
        [o] = await tx
          .insert(schema.contactOrganizations)
          .values({ workspaceId, ownerUserId: actor.userId, name: org })
          .returning({ id: schema.contactOrganizations.id });
      await tx
        .insert(schema.contactOrganizationLinks)
        .values({ contactId: c!.id, organizationId: o!.id, role: title, isPrimary: true })
        .onConflictDoNothing();
      const group = DEMO_GROUPS.find(([, , types]) => types.includes(type));
      if (group)
        await tx
          .insert(schema.contactGroupMembers)
          .values({ groupId: groupIds.get(group[0])!, contactId: c!.id })
          .onConflictDoNothing();
      await logContactActivity(tx, c!.id, actor.userId, 'contact_created');
    }
    return { added };
  });
}
