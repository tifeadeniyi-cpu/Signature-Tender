'use server';
import { revalidatePath } from 'next/cache';
import {
  AppError,
  createContact,
  updateContact,
  mergeContacts,
  deleteContact,
  contactProfile,
  contactRelatedDocuments,
  contactRelatedRequests,
  contactRelatedTemplates,
  contactActivityFeed,
  listContactNotes,
  addContactNote,
  updateContactNote,
  deleteContactNote,
  setContactFavorite,
  setContactsArchived,
  setGroupMembership,
  setContactTags,
  renameContactTag,
  createContactGroup,
  updateContactGroup,
  removeContactGroup,
  saveContactOrganization,
  archiveContactOrganization,
  getContactOrganization,
  listContactOrganizations,
  linkContactOrganization,
  unlinkContactOrganization,
  searchContactsForPicker,
  seedDemoContacts,
  type ContactInput,
} from '@st/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { requireUser, requireWorkspace, requestMeta } from '@/lib/session';

export type Result<T = undefined> =
  { ok: true; data: T; message?: string } | { ok: false; message: string; code?: string };

const msg = (err: unknown) =>
  err instanceof AppError
    ? err.message
    : err && typeof err === 'object' && 'issues' in err
      ? ((err as { issues: { message: string }[] }).issues[0]?.message ?? 'Check the form.')
      : 'Something went wrong. Please try again.';

async function run<T>(fn: (actor: { userId: string }) => Promise<T>, message?: string) {
  const user = await requireUser();
  try {
    const data = await fn({ userId: user.id });
    return { ok: true, data, message } as Result<T>;
  } catch (err) {
    if (!(err instanceof AppError)) console.error('Contacts action failed', err);
    return {
      ok: false,
      message: msg(err),
      code: err instanceof AppError ? err.code : undefined,
    } as Result<T>;
  }
}
const refresh = () => revalidatePath('/app/contacts');

// ----- contact records -----------------------------------------------------------------------

export async function saveContactV2(
  contactId: string | null,
  input: ContactInput & { organizationId?: string | null; groupIds?: string[] },
) {
  const { membership } = await requireWorkspace();
  const meta = await requestMeta();
  const res = await run(
    async (actor) => {
      const { organizationId, groupIds, ...fields } = input;
      const c = contactId
        ? await updateContact(db(), actor, contactId, fields, meta)
        : await createContact(db(), actor, membership.workspace.id, fields, meta);
      if (organizationId) await linkContactOrganization(db(), actor, c.id, organizationId);
      if (!contactId && groupIds?.length)
        for (const g of groupIds) await setGroupMembership(db(), actor, g, [c.id], true);
      return { id: c.id, name: c.name, email: c.email, extraEmails: c.extraEmails };
    },
    contactId ? 'Contact saved.' : 'Contact added.',
  );
  refresh();
  return res;
}

export async function contactProfileAction(contactId: string) {
  return run((actor) => contactProfile(db(), actor, contactId));
}
export async function contactDocumentsAction(contactId: string) {
  return run((actor) => contactRelatedDocuments(db(), actor, contactId));
}
export async function contactRequestsAction(contactId: string) {
  return run((actor) => contactRelatedRequests(db(), actor, contactId));
}
export async function contactTemplatesAction(contactId: string) {
  return run((actor) => contactRelatedTemplates(db(), actor, contactId));
}
export async function contactActivityAction(contactId: string) {
  return run((actor) => contactActivityFeed(db(), actor, contactId));
}

export async function favoriteContactAction(contactId: string, on: boolean) {
  const res = await run((actor) => setContactFavorite(db(), actor, contactId, on));
  refresh();
  return res;
}

export async function archiveContactsAction(ids: string[], archived: boolean) {
  const res = await run(
    (actor) => setContactsArchived(db(), actor, ids, archived),
    archived ? 'Archived.' : 'Restored.',
  );
  refresh();
  return res;
}

export async function deleteContactAction(contactId: string) {
  const meta = await requestMeta();
  const res = await run(
    (actor) => deleteContact(db(), actor, contactId, meta),
    'Contact deleted. Documents sent to this person are not affected.',
  );
  refresh();
  return res;
}

export async function mergeContactsAction(keepId: string, otherId: string) {
  const meta = await requestMeta();
  const res = await run(
    async (actor) => (await mergeContacts(db(), actor, keepId, otherId, meta)).id,
    'Contacts merged.',
  );
  refresh();
  return res;
}

export async function duplicateContactAction(contactId: string) {
  const { membership } = await requireWorkspace();
  const res = await run(async (actor) => {
    const p = await contactProfile(db(), actor, contactId);
    // A copy needs its own address; the person types it in before saving.
    return {
      name: `${p.contact.name} (copy)`,
      jobTitle: p.contact.jobTitle,
      phone: p.contact.phone,
      contactType: p.contact.contactType,
      tags: p.contact.tags,
      organizationId: p.organizations.find((o) => o.isPrimary)?.id ?? null,
      workspaceId: membership.workspace.id,
    };
  });
  return res;
}

// ----- groups and tags -----------------------------------------------------------------------

export async function groupMembershipAction(groupId: string, ids: string[], add: boolean) {
  const res = await run(
    (actor) => setGroupMembership(db(), actor, groupId, ids, add),
    add ? 'Added to the group.' : 'Removed from the group.',
  );
  refresh();
  return res;
}

export async function tagsAction(ids: string[], tags: string[], add: boolean) {
  const res = await run(
    (actor) => setContactTags(db(), actor, ids, tags, add),
    add ? 'Tag added.' : 'Tag removed.',
  );
  refresh();
  return res;
}

export async function renameTagAction(from: string, to: string | null) {
  const { membership } = await requireWorkspace();
  const res = await run(
    (actor) => renameContactTag(db(), actor, membership.workspace.id, from, to),
    to ? 'Tag renamed.' : 'Tag removed from every contact.',
  );
  refresh();
  return res;
}

export async function saveGroupAction(
  groupId: string | null,
  input: { name: string; description?: string; color?: string | null; visibility?: string },
) {
  const { membership } = await requireWorkspace();
  const data = {
    name: input.name,
    description: input.description,
    color: input.color ?? null,
    visibility: input.visibility === 'private' ? ('private' as const) : ('shared' as const),
  };
  const res = await run(
    async (actor) =>
      (groupId
        ? await updateContactGroup(db(), actor, groupId, data)
        : await createContactGroup(db(), actor, membership.workspace.id, data)
      ).id,
    groupId ? 'Group saved.' : 'Group created.',
  );
  refresh();
  return res;
}

export async function removeGroupAction(groupId: string, mode: 'archive' | 'delete') {
  const res = await run(
    (actor) => removeContactGroup(db(), actor, groupId, mode),
    mode === 'archive'
      ? 'Group archived. Its contacts are unchanged.'
      : 'Group deleted. Its contacts are unchanged.',
  );
  refresh();
  return res;
}

// ----- organizations -------------------------------------------------------------------------

export async function listOrganizationsAction(term = '') {
  const { membership } = await requireWorkspace();
  return run((actor) => listContactOrganizations(db(), actor, membership.workspace.id, term));
}
export async function organizationAction(orgId: string) {
  return run((actor) => getContactOrganization(db(), actor, orgId));
}
export async function saveOrganizationAction(orgId: string | null, input: Record<string, string>) {
  const { membership } = await requireWorkspace();
  const res = await run(
    async (actor) =>
      (
        await saveContactOrganization(db(), actor, membership.workspace.id, orgId, {
          name: input.name ?? '',
          industry: input.industry,
          website: input.website,
          email: input.email,
          phone: input.phone,
          address: input.address,
          country: input.country,
          notes: input.notes,
        })
      ).id,
    orgId ? 'Organization saved.' : 'Organization added.',
  );
  refresh();
  return res;
}
export async function archiveOrganizationAction(orgId: string) {
  const res = await run(
    (actor) => archiveContactOrganization(db(), actor, orgId),
    'Organization archived. Its contacts and documents are unchanged.',
  );
  refresh();
  return res;
}
export async function linkOrganizationAction(
  contactId: string,
  orgId: string,
  opts: { role?: string | null; isPrimary?: boolean } = {},
) {
  const res = await run(
    (actor) => linkContactOrganization(db(), actor, contactId, orgId, opts),
    'Organization linked.',
  );
  refresh();
  return res;
}
export async function unlinkOrganizationAction(contactId: string, orgId: string) {
  const res = await run(
    (actor) => unlinkContactOrganization(db(), actor, contactId, orgId),
    'Association removed. Signing history is unchanged.',
  );
  refresh();
  return res;
}

// ----- notes ---------------------------------------------------------------------------------

export async function notesAction(contactId: string) {
  return run((actor) => listContactNotes(db(), actor, contactId));
}
export async function addNoteAction(contactId: string, body: string) {
  return run(
    async (actor) => (await addContactNote(db(), actor, contactId, body)).id,
    'Note added.',
  );
}
export async function updateNoteAction(noteId: string, body: string) {
  return run(
    async (actor) => (await updateContactNote(db(), actor, noteId, body)).id,
    'Note saved.',
  );
}
export async function deleteNoteAction(noteId: string) {
  return run((actor) => deleteContactNote(db(), actor, noteId), 'Note deleted.');
}

// ----- picker and staging demo -----------------------------------------------------------------

/** Targeted search for signer and share pickers (never loads the whole directory). */
export async function pickContactsAction(term: string) {
  const { membership } = await requireWorkspace();
  return run((actor) => searchContactsForPicker(db(), actor, membership.workspace.id, term));
}

/** Staging only: adds fictional demo contacts to the current workspace. */
export async function seedDemoContactsAction() {
  if (env().APP_ENV !== 'staging' && env().APP_ENV !== 'development')
    return { ok: false, message: 'Sample contacts are only available on staging.' } as Result<{
      added: number;
    }>;
  const { membership } = await requireWorkspace();
  const res = await run(
    (actor) => seedDemoContacts(db(), actor, membership.workspace.id),
    'Sample contacts added.',
  );
  refresh();
  return res;
}
