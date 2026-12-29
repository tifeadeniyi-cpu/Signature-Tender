'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { Button, buttonClass } from '@/components/ui/button';
import { FormStatus } from '@/components/ui/form-status';
import { createTemplateFromDocumentAction, duplicateExistingTemplateAction } from '../actions';

const input = 'h-10 rounded-lg border border-border bg-white px-3 text-sm font-normal';
const label = 'flex flex-col gap-1 text-sm font-medium text-heading';

/** Create Template: the other ways to start, besides uploading a PDF. */
export function OtherStarts({
  documents,
  templates,
  categories,
  types,
}: {
  documents: { id: string; title: string }[];
  templates: { id: string; title: string }[];
  categories: string[];
  types: { value: string; label: string }[];
}) {
  const [docState, docAct, docPending] = useActionState(createTemplateFromDocumentAction, null);
  const [dupState, dupAct, dupPending] = useActionState(duplicateExistingTemplateAction, null);
  return (
    <div className="grid gap-4 md:grid-cols-3" data-testid="other-starts">
      <form
        action={docAct}
        className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 shadow-card"
        aria-label="Start from an existing document"
      >
        <h2 className="font-semibold text-heading">Start from an existing document</h2>
        {documents.length ? (
          <>
            <label className={label}>
              Document
              <select name="documentId" required className={input} defaultValue="">
                <option value="" disabled>
                  Choose a document
                </option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Template name
              <input name="title" required maxLength={200} className={input} />
            </label>
            <label className={label}>
              Category
              <select name="category" required className={input} defaultValue="Contracts">
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <input type="hidden" name="documentType" value={types[0]?.value ?? 'agreement'} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="shared" defaultChecked className="size-4" /> Share with
              my workspace
            </label>
            <FormStatus state={docState} />
            <Button type="submit" variant="secondary" loading={docPending}>
              Create from document
            </Button>
          </>
        ) : (
          <p className="text-sm text-slate-text">You have no documents yet.</p>
        )}
      </form>
      <form
        action={dupAct}
        className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 shadow-card"
        aria-label="Duplicate an existing template"
      >
        <h2 className="font-semibold text-heading">Duplicate an existing template</h2>
        {templates.length ? (
          <>
            <label className={label}>
              Template
              <select name="templateId" required className={input} defaultValue="">
                <option value="" disabled>
                  Choose a template
                </option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
            <FormStatus state={dupState} />
            <Button type="submit" variant="secondary" loading={dupPending}>
              Duplicate
            </Button>
          </>
        ) : (
          <p className="text-sm text-slate-text">There are no workspace templates to copy yet.</p>
        )}
      </form>
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 shadow-card">
        <h2 className="font-semibold text-heading">Start from the Signature Tender Library</h2>
        <p className="text-sm text-slate-text">
          Pick a ready-made template, then choose Customize Template to make your own copy.
        </p>
        <Link href="/app/templates" className={buttonClass('secondary', 'md')}>
          Browse Templates
        </Link>
      </div>
    </div>
  );
}
