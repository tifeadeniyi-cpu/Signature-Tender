'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileUp, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { sendUpload } from '@/lib/upload-client';

interface Impact {
  original: { filename: string; pages: number };
  replacement: { filename: string; pages: number };
  recipientsRetained?: number;
  rolesKept?: number;
  fieldsTotal: number;
  fieldsOnMissingPages: number;
  pagesWithNewSize?: number[];
  fieldsToReview?: number;
  variablesTotal?: number;
  variablesOnMissingPages?: number;
}

/**
 * Replace the PDF of a draft. The file is checked first and the sender sees what changes
 * before anything is saved. The old file is kept as an earlier version.
 */
export function ReplaceDocument({
  documentId,
  disabled,
  endpoint,
  afterHref,
}: {
  documentId: string;
  disabled?: boolean;
  /** Defaults to the document replace route; templates pass their own. */
  endpoint?: string;
  afterHref?: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(f: File, mode: 'preview' | 'confirm') {
    const res = await sendUpload(endpoint ?? `/api/documents/${documentId}/replace`, f, { mode });
    const body = (await res.json().catch(() => ({}))) as { impact?: Impact; error?: string };
    if (!res.ok || !body.impact)
      throw new Error(body.error ?? 'The document could not be replaced.');
    return body.impact;
  }

  async function choose(f: File | undefined) {
    if (!f) return;
    setError(null);
    setBusy(true);
    try {
      setImpact(await post(f, 'preview'));
      setFile(f);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function confirm() {
    if (!file) return;
    setBusy(true);
    try {
      await post(file, 'confirm');
      setImpact(null);
      setFile(null);
      router.push(afterHref ?? `/app/documents/${documentId}/prepare/document?replaced=1`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept="application/pdf"
        className="hidden"
        aria-label="Choose a replacement PDF"
        onChange={(e) => choose(e.target.files?.[0])}
      />
      <Button
        type="button"
        variant="secondary"
        disabled={disabled}
        loading={busy && !impact}
        onClick={() => input.current?.click()}
      >
        <FileUp className="size-4" aria-hidden /> Replace document
      </Button>
      {error && !impact ? <p className="text-xs text-error">{error}</p> : null}
      <Modal
        open={Boolean(impact)}
        onClose={() => setImpact(null)}
        title="Replace this document?"
        size="md"
      >
        {impact ? (
          <div className="flex flex-col gap-4 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-slate-text">Current</dt>
              <dd className="truncate text-heading">
                {impact.original.filename} · {impact.original.pages} pages
              </dd>
              <dt className="text-slate-text">New</dt>
              <dd className="truncate text-heading">
                {impact.replacement.filename} · {impact.replacement.pages} pages
              </dd>
            </dl>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                {impact.rolesKept !== undefined
                  ? `Signer roles (${impact.rolesKept}), fill-in details and settings stay as they are.`
                  : `Recipients (${impact.recipientsRetained}), your message and settings stay as they are.`}
              </li>
              <li>The current file is kept as an earlier version.</li>
              {impact.fieldsTotal ? (
                <li>
                  All {impact.fieldsTotal} fields are kept and marked to be checked. You confirm
                  their placement before you can{' '}
                  {impact.rolesKept !== undefined ? 'publish' : 'send'}.
                </li>
              ) : null}
              {impact.fieldsOnMissingPages ? (
                <li className="text-warning">
                  {impact.fieldsOnMissingPages} field
                  {impact.fieldsOnMissingPages === 1 ? ' is' : 's are'} on pages the new document
                  does not have and will move to its last page.
                </li>
              ) : null}
              {impact.variablesOnMissingPages ? (
                <li className="text-warning">
                  {impact.variablesOnMissingPages} fill-in detail
                  {impact.variablesOnMissingPages === 1 ? ' is' : 's are'} on missing pages and will
                  move to the last page.
                </li>
              ) : null}
              {impact.pagesWithNewSize?.length ? (
                <li className="text-warning">
                  Page size changed on page{impact.pagesWithNewSize.length === 1 ? '' : 's'}{' '}
                  {impact.pagesWithNewSize.join(', ')}.
                </li>
              ) : null}
            </ul>
            {error ? (
              <p className="flex items-center gap-1 text-xs text-error">
                <AlertTriangle className="size-4" aria-hidden /> {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setImpact(null)}>
                Keep current document
              </Button>
              <Button type="button" onClick={confirm} loading={busy}>
                Replace document
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
