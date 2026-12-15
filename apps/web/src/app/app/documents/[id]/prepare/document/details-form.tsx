'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { TextField, SelectField } from '@/components/ui/field';
import { Button } from '@/components/ui/button';
import { useAutosave } from '@/components/documents/use-autosave';
import { SaveProblem, SaveStatus, RestoreBackup } from '@/components/documents/save-status';
import { saveDetailsDraft } from '../../../actions';

type Details = { title: string; documentType: string };

export function DetailsForm({
  documentId,
  version,
  title,
  documentType,
  types,
  disabled,
  nextHref,
}: {
  documentId: string;
  /** Version of the saved details, for the stale-copy check. */
  version: string;
  title: string;
  documentType: string;
  types: { value: string; label: string }[];
  disabled: boolean;
  nextHref: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState<Details>({ title, documentType });
  const [going, setGoing] = useState(false);
  const immediate = useRef(false);
  const auto = useAutosave<Details>({
    enabled: !disabled,
    storageKey: `st:draft:${documentId}:details`,
    initialValue: { title, documentType },
    initialVersion: version,
    validate: (v) =>
      !v.title.trim()
        ? 'Add a document name.'
        : !v.documentType
          ? 'Choose a document type.'
          : null,
    save: async (v, base) => {
      const r = await saveDetailsDraft(documentId, { title: v.title.trim(), documentType: v.documentType }, base);
      return r.ok ? { ok: true, version: r.versions.details } : r;
    },
  });
  const { update } = auto;
  useEffect(() => {
    update(value, { immediate: immediate.current });
    immediate.current = false;
  }, [value, update]);

  return (
    <div className="flex flex-col gap-4">
      <RestoreBackup auto={auto} onRestore={setValue} />
      <fieldset disabled={disabled} className="flex flex-col gap-4">
        <TextField
          label="Document name"
          name="title"
          value={value.title}
          onChange={(e) => setValue((v) => ({ ...v, title: e.target.value }))}
          required
          maxLength={200}
        />
        <SelectField
          label="Document type"
          name="documentType"
          value={value.documentType}
          onChange={(e) => {
            immediate.current = true;
            setValue((v) => ({ ...v, documentType: e.target.value }));
          }}
        >
          <option value="">Select type</option>
          {types.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </SelectField>
      </fieldset>
      <SaveProblem auto={auto} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!disabled ? <SaveStatus auto={auto} /> : <span />}
        <Button
          type="button"
          loading={going}
          onClick={async () => {
            setGoing(true);
            const ok = await auto.flush();
            // Stay busy until the next step loads, so a second click cannot land on this step again.
            if (ok) router.push(nextHref);
            else setGoing(false);
          }}
        >
          Next: Signers
        </Button>
      </div>
    </div>
  );
}
