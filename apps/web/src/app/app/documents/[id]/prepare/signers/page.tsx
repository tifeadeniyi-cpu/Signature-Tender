import { RECIPIENT_ROLES, getConfigValue, contactProfile, CONTACT_TYPES } from '@st/core';
import { appV2Enabled } from '@/lib/app-v2';
import { requireUser } from '@/lib/session';
import { db } from '@/lib/db';
import { loadPreparation } from '@/lib/documents';
import { PrepareHeader } from '@/components/documents/prepare-header';
import { SignersEditor } from './signers-editor';

export const metadata = { title: 'Signers' };

export default async function SignersStep({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ contact?: string; email?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const data = await loadPreparation(id);
  const maxSigners = await getConfigValue(db(), 'limits.max_signers_per_request', 5);
  const contactsEnabled = await appV2Enabled();
  // "Send Document" from Contacts: start with that contact as the first recipient (nothing is
  // sent until the person sends it). Only a contact the viewer can see is used.
  let prefill: {
    name: string;
    email: string;
    role: 'signer';
    signingOrder: number;
    authMethod: 'email_link';
    contactId: string;
    contactEmails: string[];
    contactName: string;
  } | null = null;
  if (contactsEnabled && sp.contact && data.recipients.length === 0) {
    const user = await requireUser();
    const p = await contactProfile(db(), { userId: user.id }, sp.contact).catch(() => null);
    if (p) {
      const emails = [p.contact.email, ...p.contact.extraEmails];
      const email =
        sp.email && emails.includes(sp.email.toLowerCase())
          ? sp.email.toLowerCase()
          : p.contact.email;
      prefill = {
        name: p.contact.name,
        email,
        role: 'signer',
        signingOrder: 1,
        authMethod: 'email_link',
        contactId: p.contact.id,
        contactEmails: emails,
        contactName: p.contact.name,
      };
    }
  }
  return (
    <>
      <PrepareHeader
        documentId={id}
        title={data.document.title}
        status={data.document.status}
        step="signers"
        canEdit={data.canEdit}
      />
      <SignersEditor
        documentId={id}
        disabled={!data.canEdit}
        maxSigners={maxSigners}
        roles={RECIPIENT_ROLES}
        initialOrderEnabled={data.document.signingOrderEnabled}
        contactsEnabled={contactsEnabled}
        documentTitle={data.document.title}
        contactTypes={[...CONTACT_TYPES]}
        initial={
          prefill
            ? [prefill]
            : data.recipients.map((r) => ({
                id: r.id,
                name: r.name,
                email: r.email,
                role: r.role,
                signingOrder: r.signingOrder,
                authMethod: r.authMethod,
                contactId: (r as { contactId?: string | null }).contactId ?? null,
              }))
        }
        fieldCounts={Object.fromEntries(
          data.recipients.map((r) => [
            r.id,
            data.fields.filter((f) => f.recipientId === r.id).length,
          ]),
        )}
      />
    </>
  );
}
