'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Share2 } from 'lucide-react';
import { Button, buttonClass } from '@/components/ui/button';
import { retryFinalizeAction } from '@/app/app/documents/actions';

/** Copies the in-app link (opening it still requires access to the document). Never emails anyone. */
export function ShareCopy({ documentId }: { documentId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={buttonClass('secondary', 'md')}
      aria-live="polite"
      onClick={() => {
        void navigator.clipboard?.writeText(
          `${window.location.origin}/app/documents/${documentId}`,
        );
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      }}
    >
      <Share2 className="size-4" aria-hidden /> {copied ? 'Link copied' : 'Share Copy'}
    </button>
  );
}

export function RetryFinalize({
  documentId,
  requestId,
}: {
  documentId: string;
  requestId: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        loading={pending}
        onClick={() =>
          start(async () => {
            const r = await retryFinalizeAction(documentId, requestId);
            setMsg(r?.message ?? null);
            router.refresh();
          })
        }
      >
        Finish the signed document
      </Button>
      {msg ? <p className="text-sm">{msg}</p> : null}
    </div>
  );
}
