'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { deleteWorkflow } from '../_components/api';

/** Deletes a workflow and its working files. Saved documents and charges stay as they are. */
export function DeleteWorkflowButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={`Delete ${title}`}
      className="rounded p-1.5 text-slate-500 hover:bg-blush hover:text-red-700 disabled:opacity-40"
      onClick={async () => {
        if (
          !window.confirm(
            `Delete “${title}”? Its working files are removed. Documents you saved stay.`,
          )
        )
          return;
        setBusy(true);
        try {
          await deleteWorkflow(id);
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      <Trash2 className="size-4" />
    </button>
  );
}
