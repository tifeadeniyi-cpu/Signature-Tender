'use client';
import { useState } from 'react';
import { PenLine, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FieldEditor } from './field-editor';
import { sendLiveAction, sendTestAction } from '../../../actions';

type EditorProps = Omit<React.ComponentProps<typeof FieldEditor>, 'selfSign' | 'finish'>;

/**
 * "Sign it yourself": the field editor with the signing button beside it, so the path is upload,
 * place your signature, then pay (if needed) and sign. No signers, settings or review steps.
 * Uses the same send actions as Review: they open checkout or go straight to signing.
 */
export function SelfSignEditor({
  documentId,
  mode,
  price,
  blockedReason,
  notice,
  ...editor
}: EditorProps & {
  documentId: string;
  /** live: real signing (paid unless free); test: a free TEST copy only. */
  mode: 'live' | 'test' | null;
  /** The price label, or null when this workspace signs for free. */
  price: string | null;
  /** Why signing can't start here (role, or signing switched off). */
  blockedReason: string | null;
  /** Specialized-documents notice from configuration; it must be confirmed to sign. */
  notice: { intro: string; categories: string[]; confirm: string } | null;
}) {
  const [ack, setAck] = useState(false);
  return (
    <FieldEditor
      {...editor}
      selfSign
      finish={({ saveThen, pending, missingSignature }) => {
        if (blockedReason || !mode)
          return (
            <>
              <Button type="button" disabled className="w-full" aria-describedby="sign-blocked">
                <PenLine className="size-4" aria-hidden /> Sign now
              </Button>
              <p id="sign-blocked" className="mt-2 text-xs">
                {blockedReason ?? 'Signing is not available yet.'}
              </p>
            </>
          );
        const label =
          mode === 'test' ? 'Sign a test copy' : price ? `Pay ${price} and sign` : 'Sign now';
        const note =
          mode === 'test'
            ? 'Test copies are free and marked TEST on every page.'
            : price
              ? `${price} for this document, paid at checkout. You sign straight after. No credit is used.`
              : 'Free: this workspace has unlimited signing.';
        return (
          <div className="flex flex-col gap-3">
            {notice ? (
              <div
                role="group"
                aria-labelledby="self-doc-type-title"
                className="rounded-xl border-2 border-warning bg-warning-bg p-3 text-sm text-heading"
              >
                <p
                  id="self-doc-type-title"
                  className="flex items-center gap-2 font-semibold text-warning"
                >
                  <TriangleAlert className="size-4 shrink-0" aria-hidden /> Check the document type
                </p>
                <p className="mt-2 text-xs">{notice.intro}</p>
                {/* Kept short beside the page: the list opens on request. */}
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer font-semibold">
                    See the {notice.categories.length} kinds of documents
                  </summary>
                  <ul className="mt-2 list-disc space-y-0.5 pl-5">
                    {notice.categories.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </details>
                <label className="mt-3 flex items-start gap-2 border-t border-warning/30 pt-3 text-xs font-medium">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    checked={ack}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  <span>{notice.confirm}</span>
                </label>
              </div>
            ) : null}
            <Button
              type="button"
              className="w-full"
              disabled={pending || missingSignature || (notice !== null && !ack)}
              loading={pending}
              aria-describedby="self-sign-note"
              onClick={() =>
                saveThen(() =>
                  mode === 'test'
                    ? sendTestAction(documentId, ack)
                    : sendLiveAction(documentId, ack),
                )
              }
            >
              <PenLine className="size-4" aria-hidden /> {label}
            </Button>
            <p id="self-sign-note" className="text-xs">
              {missingSignature ? 'Click on the page where your signature goes first.' : note}
            </p>
          </div>
        );
      }}
    />
  );
}
