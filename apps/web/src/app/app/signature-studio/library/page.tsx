import Link from 'next/link';
import { redirect } from 'next/navigation';
import { appV2Enabled } from '@/lib/app-v2';
import { PageHeader } from '@/components/ui/page-header';
import { buttonClass } from '@/components/ui/button';
import { SignatureLibrary } from '@/components/studio/library';
import { requireWorkspace } from '@/lib/session';
import { libraryItems } from '@/lib/studio-library';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'My Signatures' };

export default async function AppLibraryPage() {
  if (await appV2Enabled()) redirect('/app/signature-studio?tab=library');
  const { user } = await requireWorkspace();
  const items = await libraryItems(user.id);
  return (
    <div>
      <PageHeader
        title="My Signatures"
        description="Your purchased signatures and saved drafts from Signature Studio."
        actions={
          <Link href="/app/signature-studio" className={buttonClass('primary', 'md')}>
            Create a New Signature
          </Link>
        }
      />
      <SignatureLibrary items={items} editHref="/app/signature-studio" />
    </div>
  );
}
