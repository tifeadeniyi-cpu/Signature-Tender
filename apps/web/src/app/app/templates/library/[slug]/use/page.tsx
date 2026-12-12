import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  AppError,
  hasPermission,
  libraryTemplateDetails,
  RECIPIENT_ROLES,
  suggestContacts,
} from '@st/core';
import { db } from '@/lib/db';
import { requireWorkspace } from '@/lib/session';
import { getVisitorCountry } from '@/lib/market';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/feedback';
import { UseTemplateForm } from '../../../[id]/use/use-form';

export const metadata = { title: 'Use template' };

export default async function UseLibraryTemplatePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { user, membership } = await requireWorkspace();
  const t = await libraryTemplateDetails(db(), { userId: user.id }, slug).catch((e) => {
    if (e instanceof AppError && e.code === 'not_found') notFound();
    throw e;
  });
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <Alert tone="info">Your role does not allow creating documents.</Alert>;
  const contacts = await suggestContacts(db(), { userId: user.id }, membership.workspace.id).catch(
    () => [],
  );
  const { country } = await getVisitorCountry();
  const symbol = country === 'GB' ? '£' : '$';
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <Link
        href={`/app/templates?sel=lib:${slug}`}
        className="text-sm font-semibold text-primary hover:underline"
      >
        ← Back to Templates
      </Link>
      <Card>
        <CardHeader
          title={`Use “${t.title}”`}
          description="Fill in the details and who plays each role. Signing fields and signing order come from the template, and you review everything before anything is sent."
        />
        <Alert tone="info">
          {t.jurisdiction ? `${t.jurisdiction} ` : ''}
          {t.reviewNotice}
        </Alert>
        <div className="mt-4">
          <UseTemplateForm
            librarySlug={slug}
            defaultTitle={t.title}
            roles={t.roles.map((r) => ({
              id: r.key,
              label: r.label,
              action: RECIPIENT_ROLES.find((x) => x.value === r.role)?.label ?? r.role,
            }))}
            contacts={contacts.map((c) => ({ name: c.name, email: c.email }))}
            variables={t.variables}
            currencySymbol={symbol}
          />
        </div>
      </Card>
    </div>
  );
}
