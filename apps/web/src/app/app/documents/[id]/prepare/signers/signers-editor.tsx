'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, Plus, Trash2, UserRound } from 'lucide-react';
import type { RecipientRole } from '@st/core';
import { Card, CardHeader } from '@/components/ui/card';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { colorFor } from '@/components/documents/colors';
import { useAutosave } from '@/components/documents/use-autosave';
import { SaveProblem, SaveStatus, RestoreBackup } from '@/components/documents/save-status';
import { saveRecipientsDraft } from '../../../actions';
import Link from 'next/link';

type Row = {
  /** Stable id: the saved recipient's id, or one chosen here for a new person. */
  id: string;
  name: string;
  email: string;
  role: RecipientRole;
  signingOrder: number;
  authMethod: 'email_link' | 'email_code';
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const newId = () => crypto.randomUUID();
type Draft = { orderEnabled: boolean; rows: Row[] };

export function SignersEditor({
  documentId,
  version,
  disabled,
  maxSigners,
  roles,
  initial,
  initialOrderEnabled,
  fieldCounts,
}: {
  documentId: string;
  /** Version of the saved recipients, for the stale-copy check. */
  version: string;
  disabled: boolean;
  maxSigners: number;
  roles: { value: RecipientRole; label: string; description: string; canHaveFields: boolean }[];
  initial: Row[];
  initialOrderEnabled: boolean;
  fieldCounts: Record<string, number>;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>(() =>
    initial.length
      ? initial
      : [
          {
            id: newId(),
            name: '',
            email: '',
            role: 'signer',
            signingOrder: 1,
            authMethod: 'email_link',
          },
        ],
  );
  const [orderEnabled, setOrderEnabled] = useState(initialOrderEnabled);
  /** People removed here who had fields, kept so the removal can be undone before it is saved. */
  const [removed, setRemoved] = useState<Row[]>([]);
  /** Recipients whose field removal the sender has confirmed. */
  const [confirmedLoss, setConfirmedLoss] = useState<Set<string>>(new Set());
  const [going, setGoing] = useState(false);
  const immediate = useRef(false);
  const structural = (fn: () => void) => {
    immediate.current = true;
    fn();
  };

  const signerCount = rows.filter((r) => r.role === 'signer').length;
  const emails = rows.map((r) => r.email.trim().toLowerCase()).filter(Boolean);
  const dupes = new Set(emails.filter((e, i) => emails.indexOf(e) !== i));

  const patch = (id: string, p: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const move = (i: number, dir: -1 | 1) =>
    setRows((rs) => {
      const next = [...rs];
      const j = i + dir;
      if (j < 0 || j >= next.length) return rs;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });

  const canHaveFields = (role: RecipientRole) =>
    roles.find((x) => x.value === role)?.canHaveFields ?? false;
  // Saving these changes would delete fields: hold the save until the sender confirms.
  const losingFields = rows.filter(
    (r) => (fieldCounts[r.id] ?? 0) > 0 && !canHaveFields(r.role) && !confirmedLoss.has(r.id),
  );
  const pendingRemoval = removed.filter((r) => !confirmedLoss.has(r.id));

  function problems(d: Draft): string | null {
    const signers = d.rows.filter((r) => r.role === 'signer').length;
    if (signers === 0) return 'Add at least one signer.';
    if (signers > maxSigners) return `A signing request includes up to ${maxSigners} signers.`;
    for (const r of d.rows) {
      if (!r.name.trim()) return 'Every recipient needs a name.';
      if (!EMAIL_RE.test(r.email.trim()))
        return `Enter a valid email for ${r.name || 'each recipient'}.`;
    }
    const all = d.rows.map((r) => r.email.trim().toLowerCase());
    if (new Set(all).size !== all.length)
      return 'Each person can appear once. Remove the duplicate email.';
    return null;
  }

  const auto = useAutosave<Draft>({
    enabled: !disabled,
    storageKey: `st:draft:${documentId}:recipients`,
    initialValue: { orderEnabled: initialOrderEnabled, rows },
    initialVersion: version,
    validate: (d) =>
      problems(d) ??
      (losingFields.length || pendingRemoval.length
        ? 'Confirm the field changes below first.'
        : null),
    save: async (d, base) => {
      const r = await saveRecipientsDraft(
        documentId,
        {
          signingOrderEnabled: d.orderEnabled,
          recipients: d.rows.map((r, i) => ({
            id: r.id,
            name: r.name.trim(),
            email: r.email.trim(),
            role: r.role,
            signingOrder: d.orderEnabled ? i + 1 : 1,
            authMethod: r.authMethod,
          })),
        },
        base,
      );
      return r.ok ? { ok: true, version: r.versions.recipients } : r;
    },
  });
  const { update } = auto;
  useEffect(() => {
    update({ orderEnabled, rows }, { immediate: immediate.current });
    immediate.current = false;
    // Confirmations change what may be saved, so re-check after them too.
  }, [orderEnabled, rows, confirmedLoss, removed, update]);

  async function next(href: string) {
    setGoing(true);
    const ok = await auto.flush();
    // Stay busy until the next step loads, so a second click cannot land on this step again.
    if (ok) router.push(href);
    else setGoing(false);
  }

  function removeRow(r: Row) {
    structural(() => {
      if ((fieldCounts[r.id] ?? 0) > 0) setRemoved((rs) => [...rs, r]);
      setRows((rs) => rs.filter((x) => x.id !== r.id));
    });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <Card>
        <CardHeader
          title="Who needs to sign?"
          description={`Up to ${maxSigners} signers per request. Reviewers and people who receive a copy do not count toward that limit.`}
        />
        <RestoreBackup
          auto={auto}
          onRestore={(d) => {
            setOrderEnabled(d.orderEnabled);
            setRows(d.rows);
          }}
        />
        <fieldset disabled={disabled} className="mt-4 flex flex-col gap-4">
          <label className="flex items-center gap-3 text-sm text-heading">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-primary)]"
              checked={orderEnabled}
              onChange={(e) => {
                const on = e.target.checked;
                structural(() => setOrderEnabled(on));
              }}
            />
            Set signing order (people sign one after another, in the order listed)
          </label>
          <ol className="flex flex-col gap-3">
            {rows.map((r, i) => {
              const c = colorFor(i);
              const dup = dupes.has(r.email.trim().toLowerCase());
              return (
                <li
                  key={r.id}
                  className="rounded-xl border border-border p-4"
                  style={{ borderLeft: `4px solid ${c.border}` }}
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span
                      className="flex items-center gap-2 text-sm font-semibold"
                      style={{ color: c.text }}
                    >
                      <UserRound className="size-4" aria-hidden />
                      {orderEnabled ? `${i + 1}. ` : ''}
                      {r.name || `Recipient ${i + 1}`}
                    </span>
                    <span className="flex gap-1">
                      {orderEnabled ? (
                        <>
                          <button
                            type="button"
                            className="rounded p-1.5 hover:bg-blush disabled:opacity-30"
                            onClick={() => structural(() => move(i, -1))}
                            disabled={i === 0}
                            aria-label={`Move ${r.name || 'recipient'} up`}
                          >
                            <ArrowUp className="size-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="rounded p-1.5 hover:bg-blush disabled:opacity-30"
                            onClick={() => structural(() => move(i, 1))}
                            disabled={i === rows.length - 1}
                            aria-label={`Move ${r.name || 'recipient'} down`}
                          >
                            <ArrowDown className="size-4" aria-hidden />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="rounded p-1.5 text-error hover:bg-error-bg disabled:opacity-30"
                        onClick={() => removeRow(r)}
                        disabled={rows.length === 1}
                        aria-label={`Remove ${r.name || 'recipient'}`}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_160px_170px]">
                    <Input
                      label="Full name"
                      value={r.name}
                      onChange={(v) => patch(r.id, { name: v })}
                      autoComplete="off"
                    />
                    <Input
                      label="Email"
                      type="email"
                      value={r.email}
                      onChange={(v) => patch(r.id, { email: v })}
                      error={dup ? 'Already listed' : undefined}
                      autoComplete="off"
                    />
                    <Select
                      label="Role"
                      value={r.role}
                      onChange={(v) => structural(() => patch(r.id, { role: v as RecipientRole }))}
                    >
                      {roles.map((x) => (
                        <option key={x.value} value={x.value}>
                          {x.label}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label="Verification"
                      value={r.authMethod}
                      onChange={(v) =>
                        structural(() => patch(r.id, { authMethod: v as Row['authMethod'] }))
                      }
                    >
                      <option value="email_link">Email link</option>
                      <option value="email_code">Email link + code</option>
                    </Select>
                  </div>
                </li>
              );
            })}
          </ol>
          <div>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                setRows((rs) => [
                  ...rs,
                  {
                    id: newId(),
                    name: '',
                    email: '',
                    role: 'signer',
                    signingOrder: rs.length + 1,
                    authMethod: 'email_link',
                  },
                ])
              }
              disabled={rows.length >= 50}
            >
              <Plus className="size-4" aria-hidden /> Add recipient
            </Button>
          </div>
        </fieldset>
        {losingFields.length ? (
          <Alert tone="warning" className="mt-4">
            <span className="flex flex-col gap-2">
              <span>
                {losingFields.map((r) => r.name).join(', ')}{' '}
                {losingFields.length === 1 ? 'has' : 'have'} fields placed, but the new role does not
                sign. Changing the role removes{' '}
                {losingFields.reduce((n, r) => n + (fieldCounts[r.id] ?? 0), 0)} field(s).
              </span>
              <span className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  onClick={() =>
                    structural(() =>
                      setConfirmedLoss((s) => new Set([...s, ...losingFields.map((r) => r.id)])),
                    )
                  }
                >
                  Change role and remove fields
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    structural(() =>
                      setRows((rs) =>
                        rs.map((r) =>
                          losingFields.some((l) => l.id === r.id)
                            ? { ...r, role: initial.find((x) => x.id === r.id)?.role ?? 'signer' }
                            : r,
                        ),
                      ),
                    )
                  }
                >
                  Keep the fields
                </Button>
              </span>
            </span>
          </Alert>
        ) : null}
        {pendingRemoval.length ? (
          <Alert tone="warning" className="mt-4">
            <span className="flex flex-col gap-2">
              <span>
                Removing {pendingRemoval.map((r) => r.name || 'this recipient').join(', ')} also
                removes {pendingRemoval.reduce((n, r) => n + (fieldCounts[r.id] ?? 0), 0)} field(s)
                placed for them. You can reassign fields on the Fields step instead.
              </span>
              <span className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  onClick={() =>
                    structural(() =>
                      setConfirmedLoss((s) => new Set([...s, ...pendingRemoval.map((r) => r.id)])),
                    )
                  }
                >
                  Remove and delete their fields
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    structural(() => {
                      setRows((rs) => [...rs, ...pendingRemoval]);
                      setRemoved((rs) => rs.filter((r) => confirmedLoss.has(r.id)));
                    })
                  }
                >
                  Undo
                </Button>
              </span>
            </span>
          </Alert>
        ) : null}
        <div className="mt-4 flex flex-col gap-3">
          <SaveProblem auto={auto} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              href={`/app/documents/${documentId}/prepare/document`}
              className={buttonClass('ghost')}
            >
              Back
            </Link>
            <span className="flex flex-wrap items-center gap-3">
              {!disabled ? <SaveStatus auto={auto} /> : null}
              <Button
                type="button"
                loading={going}
                onClick={() => void next(`/app/documents/${documentId}/prepare/fields`)}
              >
                {disabled ? 'Next: Fields' : 'Save and continue'}
              </Button>
            </span>
          </div>
        </div>
      </Card>
      <Card className="h-fit">
        <h2 className="font-display text-lg">Roles</h2>
        <ul className="mt-3 flex flex-col gap-3 text-sm">
          {roles.map((x) => (
            <li key={x.value}>
              <p className="font-semibold text-heading">{x.label}</p>
              <p>{x.description}</p>
            </li>
          ))}
        </ul>
        <p className="mt-4 border-t border-border pt-4 text-sm">
          Signers in this request: <strong className="text-heading">{signerCount}</strong> of{' '}
          {maxSigners}
        </p>
      </Card>
    </div>
  );
}

function Input({
  label,
  value,
  onChange,
  error,
  type = 'text',
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
  type?: string;
  autoComplete?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-heading">
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        className={`h-10 rounded-lg border bg-white px-3 text-sm focus:border-primary-hover focus:outline-none focus:ring-2 focus:ring-primary-surface ${error ? 'border-error' : 'border-border'}`}
      />
      {error ? (
        <span id={`${id}-err`} className="text-xs text-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium text-heading">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 rounded-lg border border-border bg-white px-2 font-normal focus:border-primary-hover focus:outline-none focus:ring-2 focus:ring-primary-surface"
      >
        {children}
      </select>
    </label>
  );
}
