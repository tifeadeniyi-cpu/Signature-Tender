import { redirect } from 'next/navigation';
import { loadWizard } from '../_components/load';

/** Opens a draft at the step it was left on. */
export default async function ResumeSelfSign({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { w } = await loadWizard(id, 0);
  redirect(
    `/app/sign/self/${id}/${w.session.status === 'completed' ? 'complete' : w.session.step}`,
  );
}
