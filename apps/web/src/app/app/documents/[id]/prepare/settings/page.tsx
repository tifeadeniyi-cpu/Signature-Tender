import { getEffectiveSigningRewardPolicy } from '@st/core';
import { appV2Enabled } from '@/lib/app-v2';
import { db } from '@/lib/db';
import { loadPreparation } from '@/lib/documents';
import { rewardFor } from '@/components/documents/reward-preview';
import { PrepareHeader } from '@/components/documents/prepare-header';
import { SettingsForm } from './settings-form';
import { saveSettingsAction } from '../../../actions';

export const metadata = { title: 'Signing settings' };

export default async function SettingsStep({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadPreparation(id);
  const popup = await appV2Enabled();
  const sendPopup = popup
    ? {
        reward: rewardFor(
          await getEffectiveSigningRewardPolicy(db()),
          data.recipients,
          data.user.email,
        ),
        defaultSubject: `Please sign: ${data.document.title}`,
      }
    : undefined;
  return (
    <>
      <PrepareHeader
        documentId={id}
        title={data.document.title}
        status={data.document.status}
        step="settings"
        canEdit={data.canEdit}
      />
      <SettingsForm
        nav={{
          onSave: saveSettingsAction.bind(null, id),
          backHref: `/app/documents/${id}/prepare/fields`,
          nextHref: `/app/documents/${id}/prepare/review`,
          nextLabel: popup ? 'Continue to Review & Send' : 'Next: Review',
        }}
        disabled={!data.canEdit}
        initial={data.document.settings}
        initialMessage={data.document.emailMessage ?? ''}
        sendPopup={sendPopup}
      />
    </>
  );
}
