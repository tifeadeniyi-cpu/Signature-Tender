import { cookies } from 'next/headers';
import {
  contactsNav,
  hasPermission,
  listContactOrganizations,
  listContactsV2,
  CONTACT_SORTS,
  CONTACT_TYPES,
} from '@st/core';
import type { AppContext } from '@/lib/session';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { Alert } from '@/components/ui/feedback';
import { ContactsClient, type ContactsTab } from './contacts-client';

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
export const CONTACTS_VIEW_COOKIE = 'st_contacts_v2_view';
const TABS: ContactsTab[] = ['contacts', 'organizations', 'groups', 'import', 'export'];

/**
 * Redesigned Contacts (staging): groups and tags on the left, the directory in the middle and the
 * selected contact on the right. Everything comes from RLS-checked services, so private contacts
 * and other workspaces never appear.
 */
export async function ContactsV2({ ctx, sp }: { ctx: AppContext; sp: Params }) {
  const actor = { userId: ctx.user.id };
  const ws = ctx.membership.workspace.id;
  if (!hasPermission(ctx.membership.permissions, 'contacts.view'))
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-4xl text-heading">Contacts</h1>
        <Alert tone="info">Your role does not include contacts.</Alert>
      </div>
    );
  const tabRaw = one(sp.tab) as ContactsTab;
  const tab = TABS.includes(tabRaw) ? tabRaw : 'contacts';
  const sortRaw = one(sp.sort);
  const sort = (CONTACT_SORTS as readonly string[]).includes(sortRaw)
    ? (sortRaw as (typeof CONTACT_SORTS)[number])
    : 'name_asc';
  const viewRaw = one(sp.view);
  const view = (['archived', 'favorites', 'mine', 'shared'].includes(viewRaw) ? viewRaw : 'all') as
    'all' | 'archived' | 'favorites' | 'mine' | 'shared';
  const query = {
    q: one(sp.q).slice(0, 200),
    group: one(sp.group),
    tag: one(sp.tag),
    org: one(sp.org),
    type: one(sp.type),
    view,
    sort,
    page: Number(one(sp.page) || 1) || 1,
    size: 10,
  };
  const layout =
    (one(sp.layout) || (await cookies()).get(CONTACTS_VIEW_COOKIE)?.value) === 'grid'
      ? 'grid'
      : 'list';
  const [list, nav, orgs] = await Promise.all([
    listContactsV2(db(), actor, ws, query).catch(() => null),
    contactsNav(db(), actor, ws).catch(() => null),
    listContactOrganizations(db(), actor, ws).catch(() => []),
  ]);
  return (
    <ContactsClient
      tab={tab}
      query={query}
      layout={layout}
      list={list}
      nav={nav}
      organizations={orgs}
      types={[...CONTACT_TYPES]}
      selectedId={one(sp.selected) || null}
      openId={one(sp.open) || null}
      canSeedDemo={env().APP_ENV === 'staging' || env().APP_ENV === 'development'}
      workspaceName={ctx.membership.workspace.name}
    />
  );
}
