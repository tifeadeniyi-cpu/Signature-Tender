import { loadTemplatePage } from '@/lib/templates';
import { VariablesEditor } from './variables-editor';

export const metadata = { title: 'Fill-in details' };

export default async function TemplateVariables({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadTemplatePage(id);
  return (
    <VariablesEditor
      templateId={id}
      disabled={!data.canEdit || data.template.status === 'archived'}
      pageCount={data.working.pageCount}
      initial={data.working.variables.map((v) => ({ ...v, placement: v.placement ?? null }))}
    />
  );
}
