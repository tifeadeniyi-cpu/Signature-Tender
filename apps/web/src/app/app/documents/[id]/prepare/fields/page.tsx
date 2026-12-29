import Link from 'next/link';
import { Users } from 'lucide-react';
import { loadPreparation } from '@/lib/documents';
import { PrepareHeader } from '@/components/documents/prepare-header';
import { Alert, EmptyState } from '@/components/ui/feedback';
import { buttonClass } from '@/components/ui/button';
import {
  signatureBlockSettings,
  documentSettingsSchema,
  getSendQuote,
  getSpecializedNotice,
  hasPermission,
  isFeatureEnabled,
} from '@st/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { liveSendingEnabled } from '@/lib/billing';
import { selfSignPriceLabel } from '@/lib/self-sign';
import { FieldEditor } from './field-editor';
import { SelfSignEditor } from './self-sign-editor';
import { saveFieldsAction } from '../../../actions';

export const metadata = { title: 'Place fields' };

export default async function FieldsStep({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadPreparation(id);
  const fillable = data.recipients.filter((r) => r.role === 'signer' || r.role === 'approver');
  const review = data.fields.filter((f) => f.reviewRequired);
  const reviewPages = [...new Set(review.map((f) => f.page))].sort((a, b) => a - b);
  const editorProps = {
    disabled: !data.canEdit,
    pageCount: data.file?.pageCount ?? 0,
    recipients: fillable.map((r) => ({
      id: r.id,
      name: r.name,
      colorIndex: r.colorIndex,
      role: r.role,
    })),
    signatureBlock: {
      format: signatureBlockSettings(data.document.settings).format,
      timeZone: documentSettingsSchema.parse(data.document.settings ?? {}).timeZone,
    },
    initial: data.fields.map((f) => ({
      id: f.id,
      recipientId: f.recipientId,
      type: f.type,
      page: f.page,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      required: f.required,
      label: f.label,
      options: f.options as string[] | null,
    })),
  };
  const nav = {
    onSave: saveFieldsAction.bind(null, id),
    fileSrc: `/api/documents/${id}/file`,
    backHref: `/app/documents/${id}/prepare/signers`,
    nextHref: `/app/documents/${id}/prepare/settings`,
    nextLabel: 'Next: Settings',
  };

  // "Sign it yourself": you place your signature here and sign from this page (pay first if
  // needed). Same send rules as Review: role, live/test switches and the specialized notice.
  if (data.selfSign) {
    const canSend = data.canEdit && hasPermission(data.membership.permissions, 'documents.send');
    const live = canSend && (await liveSendingEnabled());
    const test = canSend && (await isFeatureEnabled(db(), 'test_signing', env().APP_ENV));
    const quote = live
      ? await getSendQuote(db(), { userId: data.user.id }, data.document.workspaceId)
      : null;
    return (
      <>
        <PrepareHeader
          documentId={id}
          title={data.document.title}
          status={data.document.status}
          step="fields"
          canEdit={data.canEdit}
          selfSign
        />
        <SelfSignEditor
          {...editorProps}
          nav={{ ...nav, backHref: `/app/documents/${id}/prepare/document` }}
          documentId={id}
          mode={live ? 'live' : test ? 'test' : null}
          price={quote && !quote.balances.unlimited ? await selfSignPriceLabel() : null}
          blockedReason={
            !canSend
              ? 'Your role does not allow signing documents here.'
              : !live && !test
                ? 'Signing opens after security and legal review, and once checkout is switched on.'
                : null
          }
          notice={await getSpecializedNotice(db())}
        />
      </>
    );
  }

  return (
    <>
      <PrepareHeader
        documentId={id}
        title={data.document.title}
        status={data.document.status}
        step="fields"
        canEdit={data.canEdit}
      />
      {review.length ? (
        <div data-testid="fields-review">
          <Alert tone="warning" className="mb-4">
            The document was replaced. Check the {review.length} field
            {review.length === 1 ? '' : 's'} on page{reviewPages.length === 1 ? '' : 's'}{' '}
            {reviewPages.join(', ')}, move any that are out of place, then save to confirm.
          </Alert>
        </div>
      ) : null}
      {fillable.length === 0 ? (
        <EmptyState
          icon={<Users className="size-5" />}
          title="Add a signer first"
          action={
            <Link href={`/app/documents/${id}/prepare/signers`} className={buttonClass('primary')}>
              Add signers
            </Link>
          }
        >
          Fields are assigned to the people who sign or approve the document.
        </EmptyState>
      ) : (
        <FieldEditor nav={nav} {...editorProps} />
      )}
    </>
  );
}
