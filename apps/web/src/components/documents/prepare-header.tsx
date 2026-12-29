import { PageHeader } from '@/components/ui/page-header';
import { Alert } from '@/components/ui/feedback';
import { Stepper, type StepKey } from './stepper';
import { StatusBadge } from './status-badge';
import type { DocumentStatus } from '@st/core';
import { appV2Enabled } from '@/lib/app-v2';

export async function PrepareHeader({
  documentId,
  title,
  status,
  step,
  canEdit,
  selfSign = false,
}: {
  documentId: string;
  title: string;
  status: DocumentStatus;
  step: StepKey;
  canEdit: boolean;
  /** "Sign it yourself": shows the short three-step path instead of the sender wizard. */
  selfSign?: boolean;
}) {
  const readOnly = !canEdit ? (
    <Alert tone="info" className="mb-4">
      You can view this document, but your role does not allow you to change it.
    </Alert>
  ) : null;
  // In the Send for Signature pop-up the title and tracker live in the pop-up header.
  if (await appV2Enabled())
    return (
      <>
        <p className="mb-4 flex items-center gap-3 text-sm text-slate-text">
          <span className="truncate font-semibold text-heading">{title}</span>
          <StatusBadge status={status} />
        </p>
        {readOnly}
      </>
    );
  return (
    <>
      <PageHeader title={title} actions={<StatusBadge status={status} />} />
      <Stepper current={step} documentId={documentId} selfSign={selfSign} />
      {!canEdit ? (
        <Alert tone="info" className="mb-4">
          You can view this document, but your role does not allow you to change it.
        </Alert>
      ) : null}
    </>
  );
}
