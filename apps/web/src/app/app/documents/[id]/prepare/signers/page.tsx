import { redirect } from 'next/navigation';
import { appV2Enabled } from '@/lib/app-v2';
import { loadPreparation } from '@/lib/documents';
import { PrepareHeader } from '@/components/documents/prepare-header';
import { SignersEditor } from './signers-editor';
import { signersEditorProps } from './editor-props';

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
  // In the Send for Signature pop-up, recipients are part of Step 1 (Prepare Document).
  if (await appV2Enabled()) {
    const q = new URLSearchParams(
      Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === 'string'),
    ).toString();
    redirect(`/app/documents/${id}/prepare/document${q ? `?${q}` : ''}`);
  }
  const data = await loadPreparation(id);
  return (
    <>
      <PrepareHeader
        documentId={id}
        title={data.document.title}
        status={data.document.status}
        step="signers"
        canEdit={data.canEdit}
      />
      <SignersEditor {...await signersEditorProps(id, data, sp)} />
    </>
  );
}
