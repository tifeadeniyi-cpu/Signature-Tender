'use client';
import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { uploadWorkbookAction, type PricingResult } from './actions';

/** Upload a new version of the pricing workbook (.xlsx). Everything imports as drafts. */
export function UploadWorkbook() {
  const [state, action, pending] = useActionState<PricingResult | null, FormData>(
    uploadWorkbookAction,
    null,
  );
  return (
    <form action={action} className="rounded-2xl border border-border bg-white p-5">
      <h2 className="font-display text-xl text-heading">Upload a pricing workbook</h2>
      <p className="mt-1 text-sm">
        Use the same columns as the 249-market workbook. Prices import as drafts and replace earlier
        drafts; nothing goes live until you release it.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <span className="sr-only">Workbook file</span>
          <input type="file" name="file" accept=".xlsx" required />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="round" defaultChecked />
          Round local prices up to whole numbers (U.S. and dinar prices unchanged)
        </label>
        <Button type="submit" loading={pending}>
          Import as drafts
        </Button>
      </div>
      {state ? (
        <p
          role="status"
          className={state.ok ? 'mt-3 text-sm text-success' : 'mt-3 text-sm text-error'}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
