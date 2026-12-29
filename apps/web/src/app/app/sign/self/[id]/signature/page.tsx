import { redirect } from 'next/navigation';
import { purchasedForSigner } from '@/lib/studio';
import { SIGNATURE_FONTS } from '@/app/sign/fonts';
import { SignHeader } from '../../_components/header';
import { loadWizard } from '../../_components/load';
import { SignatureWorkspace } from '../../_components/signature-workspace';

export const metadata = { title: 'Add Signature' };

const size = (b: number) =>
  b > 1024 * 1024
    ? `${(b / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(b / 1024))} KB`;

export default async function AddSignaturePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { w, states } = await loadWizard(id, 1);
  if (w.session.status !== 'draft')
    redirect(`/app/sign/self/${id}/${w.session.status === 'completed' ? 'complete' : 'review'}`);
  if (!w.file) redirect(`/app/sign/self/${id}/upload`);
  const purchased = await purchasedForSigner(w.me.email).catch(() => ({
    signature: [],
    initials: [],
  }));
  return (
    <div className="mx-auto max-w-[1500px]">
      <SignHeader documentId={id} states={states} />
      {/* Loads the signature fonts used by the typed-signature styles. */}
      <div aria-hidden className="sr-only">
        {SIGNATURE_FONTS.map((f) => (
          <span key={f.id} className={f.className}>
            {f.id}
          </span>
        ))}
      </div>
      <SignatureWorkspace
        documentId={id}
        filename={w.file.filename}
        pageCount={w.file.pageCount}
        sizeLabel={size(w.file.sizeBytes)}
        name={w.me.name || w.me.email}
        fonts={SIGNATURE_FONTS.map((f) => ({ id: f.id, family: f.family }))}
        purchased={purchased}
        initial={{
          revision: w.session.revision,
          fields: w.session.fields,
          signature: w.session.signature ?? null,
          initials: w.session.initials ?? null,
        }}
      />
    </div>
  );
}
