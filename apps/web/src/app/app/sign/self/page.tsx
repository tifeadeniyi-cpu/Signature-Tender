import { redirect } from 'next/navigation';
import Link from 'next/link';
import {
  findDriveConnection,
  getConfigValue,
  hasPermission,
  LIBRARY_BY_SLUG,
  listSelfSignCandidates,
  listSelfSignDrafts,
  listSelfSignTemplates,
} from '@st/core';
import { db } from '@/lib/db';
import { appV2Enabled } from '@/lib/app-v2';
import { pickerConfig } from '@/lib/integrations';
import { requireWorkspace } from '@/lib/session';
import { selfSignPriceLabel } from '@/lib/self-sign';
import { PermissionDenied } from '@/components/ui/feedback';
import { SignHeader } from './_components/header';
import { SelfSignGuide } from './_components/guide';
import { UploadStep } from './_components/upload-step';

export const metadata = { title: 'Sign for Yourself' };
const STEP_SLUG: Record<string, string> = {
  upload: 'upload',
  signature: 'signature',
  review: 'review',
  complete: 'complete',
};

export default async function SelfSignStart() {
  if (!(await appV2Enabled())) redirect('/app/documents/new?self=1');
  const { user, membership } = await requireWorkspace();
  if (!hasPermission(membership.permissions, 'documents.create'))
    return <PermissionDenied what="create documents" />;
  const actor = { userId: user.id };
  const [maxMb, drafts, docs, tpls, drive] = await Promise.all([
    getConfigValue(db(), 'limits.max_upload_mb', 25),
    listSelfSignDrafts(db(), actor),
    listSelfSignCandidates(db(), actor, membership.workspace.id),
    listSelfSignTemplates(db(), actor),
    pickerConfig()
      ? findDriveConnection(db(), actor, membership.workspace.id).catch(() => null)
      : Promise.resolve(null),
  ]);
  return (
    <div className="mx-auto max-w-7xl">
      <SignHeader states={['current', 'not_started', 'not_started', 'not_started']} />
      {drafts.length ? (
        <section
          aria-labelledby="resume-title"
          className="mb-5 rounded-2xl border border-border bg-white p-4 shadow-card"
        >
          <h2 id="resume-title" className="text-sm font-semibold text-heading">
            Resume an unfinished document
          </h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {drafts.map((d) => (
              <li key={d.documentId}>
                <Link
                  href={`/app/sign/self/${d.documentId}/${STEP_SLUG[d.step] ?? 'upload'}`}
                  className="inline-flex rounded-full border border-border px-3 py-1 text-sm hover:border-gold"
                >
                  {d.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <UploadStep
          maxMb={maxMb}
          documents={docs.map((d) => ({ ...d, updatedAt: d.updatedAt.toISOString() }))}
          templates={tpls
            .filter((t) => LIBRARY_BY_SLUG[t.slug])
            .map((t) => ({
              slug: t.slug,
              category: t.category,
              title: LIBRARY_BY_SLUG[t.slug]!.title,
            }))}
          drive={drive ? 'connected' : pickerConfig() ? 'available' : 'unavailable'}
        />
        <SelfSignGuide
          priceNote={`${await selfSignPriceLabel()} per document, or Document Credits where enabled. You see the cost before you sign.`}
        />
      </div>
    </div>
  );
}
