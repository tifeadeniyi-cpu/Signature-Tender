import { redirect } from 'next/navigation';
import { loadPreparation } from '@/lib/documents';

export default async function PrepareIndex({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // "Sign it yourself" has no review step: it signs from the page where you place your signature.
  const { selfSign } = await loadPreparation(id);
  redirect(`/app/documents/${id}/prepare/${selfSign ? 'fields' : 'review'}`);
}
