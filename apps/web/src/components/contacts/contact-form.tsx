'use client';
import { useState, useTransition } from 'react';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { pickContactsAction, saveContactV2 } from '@/app/app/contacts/_v2/actions';

export interface ContactFormValues {
  id?: string;
  firstName?: string | null;
  lastName?: string | null;
  name?: string;
  email?: string;
  extraEmails?: string[];
  phone?: string | null;
  extraPhones?: string[];
  jobTitle?: string | null;
  department?: string | null;
  contactType?: string;
  tags?: string[];
  visibility?: 'shared' | 'private';
  address?: string | null;
  website?: string | null;
  preferredLanguage?: string | null;
  timezone?: string | null;
  preferredMethod?: string | null;
  organizationId?: string | null;
  source?: string;
}

export interface SavedContact {
  id: string;
  name: string;
  email: string;
  extraEmails: string[];
}

const TYPE_LABEL: Record<string, string> = {
  person: 'Person',
  client: 'Client',
  vendor: 'Vendor',
  partner: 'Partner',
  contractor: 'Contractor',
  legal: 'Legal',
  employee: 'Employee',
  personal: 'Personal',
  company: 'Company',
  artist: 'Artist',
  venue: 'Venue',
  agent: 'Agent',
  other: 'Other',
};
export const contactTypeLabel = (t: string) => TYPE_LABEL[t] ?? t;

const input =
  'h-10 w-full rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-gold/60';
const lbl = 'flex flex-col gap-1 text-sm font-medium text-heading';

/**
 * Create or edit a contact. Used on the Contacts page and from other workflows (signer entry,
 * sharing), where "Save & Use Contact" hands the saved contact back without losing the caller's
 * work. An exact address match is offered for reuse instead of creating a duplicate.
 */
export function ContactFormDialog({
  open,
  onClose,
  initial,
  organizations,
  groups,
  types,
  contextLabel,
  onSaved,
  onUseExisting,
  onReview,
}: {
  open: boolean;
  onClose: () => void;
  initial?: ContactFormValues | null;
  organizations: { id: string; name: string }[];
  groups?: { id: string; name: string }[];
  types: string[];
  /** For example "Adding a signer to Consulting Agreement". */
  contextLabel?: string | null;
  /** Called after a successful save; `use` is true for "Save & Use Contact". */
  onSaved?: (c: SavedContact, use: boolean) => void;
  /** When set, an exact match can be reused directly ("Use Existing"). */
  onUseExisting?: (c: SavedContact) => void;
  onReview?: (contactId: string) => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial?.id ? 'Edit Contact' : 'Add Contact'}
      titleId="contact-form-title"
      size="md"
    >
      {open ? (
        <ContactForm
          key={initial?.id ?? 'new'}
          initial={initial ?? {}}
          organizations={organizations}
          groups={groups ?? []}
          types={types}
          contextLabel={contextLabel}
          onClose={onClose}
          onSaved={onSaved}
          onUseExisting={onUseExisting}
          onReview={onReview}
        />
      ) : null}
    </Modal>
  );
}

export function ContactForm({
  initial,
  organizations,
  groups,
  types,
  contextLabel,
  onClose,
  onSaved,
  onUseExisting,
  onReview,
}: {
  initial: ContactFormValues;
  organizations: { id: string; name: string }[];
  groups: { id: string; name: string }[];
  types: string[];
  contextLabel?: string | null;
  onClose: () => void;
  onSaved?: (c: SavedContact, use: boolean) => void;
  onUseExisting?: (c: SavedContact) => void;
  onReview?: (contactId: string) => void;
}) {
  const [v, setV] = useState<ContactFormValues>(() => ({
    contactType: 'person',
    visibility: 'shared',
    ...initial,
  }));
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [more, setMore] = useState(Boolean(initial.id));
  const [error, setError] = useState<string | null>(null);
  const [match, setMatch] = useState<SavedContact | null>(null);
  const [separate, setSeparate] = useState(false);
  const [pending, start] = useTransition();
  const set = (patch: Partial<ContactFormValues>) => setV((x) => ({ ...x, ...patch }));

  const checkDuplicate = (email: string) => {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return setMatch(null);
    void pickContactsAction(e).then((r) => {
      const hit = r.ok ? r.data.find((c) => c.exact && c.id !== initial.id) : null;
      setMatch(
        hit
          ? { id: hit.id, name: hit.name, email: hit.email, extraEmails: hit.emails.slice(1) }
          : null,
      );
    });
  };

  const submit = (use: boolean) => {
    setError(null);
    const name =
      v.name?.trim() || [v.firstName?.trim(), v.lastName?.trim()].filter(Boolean).join(' ');
    if (!name) return setError('Enter a name.');
    if (!v.email?.trim()) return setError('Enter an email address.');
    if (match && !separate)
      return setError(
        'This address already belongs to a contact. Use it, or create a separate contact.',
      );
    start(async () => {
      const res = await saveContactV2(initial.id ?? null, {
        name,
        firstName: v.firstName ?? '',
        lastName: v.lastName ?? '',
        email: v.email ?? '',
        extraEmails: v.extraEmails ?? [],
        phone: v.phone ?? '',
        extraPhones: v.extraPhones ?? [],
        jobTitle: v.jobTitle ?? '',
        department: v.department ?? '',
        contactType: (v.contactType ?? 'person') as 'person',
        tags: v.tags ?? [],
        visibility: separate ? 'private' : (v.visibility ?? 'shared'),
        address: v.address ?? '',
        website: v.website ?? '',
        preferredLanguage: v.preferredLanguage ?? '',
        timezone: v.timezone ?? '',
        preferredMethod: v.preferredMethod ?? '',
        organizationId: v.organizationId || null,
        groupIds,
        ...(initial.id ? {} : { source: (v.source ?? 'manual') as 'manual' }),
      });
      if (!res.ok) return setError(res.message);
      onSaved?.(res.data, use);
      onClose();
    });
  };

  return (
    <form
      className="flex flex-col gap-5 p-5 sm:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit(Boolean(onSaved && contextLabel));
      }}
    >
      {contextLabel ? (
        <p className="rounded-lg bg-cream px-3 py-2 text-sm text-heading">{contextLabel}</p>
      ) : null}
      <fieldset disabled={pending} className="flex flex-col gap-5">
        <legend className="sr-only">Contact details</legend>
        <section className="grid gap-3 sm:grid-cols-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 sm:col-span-2">
            Basic information
          </h3>
          <label className={lbl}>
            First name
            <input
              className={input}
              value={v.firstName ?? ''}
              onChange={(e) => set({ firstName: e.target.value })}
              maxLength={60}
              autoComplete="off"
            />
          </label>
          <label className={lbl}>
            Last name
            <input
              className={input}
              value={v.lastName ?? ''}
              onChange={(e) => set({ lastName: e.target.value })}
              maxLength={60}
              autoComplete="off"
            />
          </label>
          <label className={cn(lbl, 'sm:col-span-2')}>
            Display name
            <input
              className={input}
              value={v.name ?? ''}
              placeholder={[v.firstName, v.lastName].filter(Boolean).join(' ') || 'Shown in lists'}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={120}
              autoComplete="off"
            />
          </label>
          <label className={lbl}>
            Primary email <span className="sr-only">(required)</span>
            <input
              className={input}
              type="email"
              required
              value={v.email ?? ''}
              onChange={(e) => {
                set({ email: e.target.value });
                setSeparate(false);
              }}
              onBlur={(e) => checkDuplicate(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label className={lbl}>
            Phone
            <input
              className={input}
              value={v.phone ?? ''}
              onChange={(e) => set({ phone: e.target.value })}
              maxLength={40}
              autoComplete="off"
            />
          </label>
          {match && !separate ? (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-lg border border-gold bg-soft-gold/30 p-3 text-sm sm:col-span-2"
            >
              <p className="flex items-center gap-2 font-semibold text-heading">
                <AlertTriangle className="size-4 text-gold" aria-hidden />
                {match.name} already uses {match.email}.
              </p>
              <div className="flex flex-wrap gap-2">
                {onUseExisting ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="gold"
                    onClick={() => {
                      onUseExisting(match);
                      onClose();
                    }}
                  >
                    Use Existing
                  </Button>
                ) : null}
                {onReview ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onReview(match.id)}
                  >
                    Review Existing
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="ghost" onClick={() => setSeparate(true)}>
                  Create Separate Contact
                </Button>
              </div>
              <p className="text-xs text-slate-600">
                A separate contact with the same address is saved as private to you.
              </p>
            </div>
          ) : null}
        </section>

        <section className="grid gap-3 sm:grid-cols-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 sm:col-span-2">
            Professional & classification
          </h3>
          <label className={lbl}>
            Organization
            <select
              className={input}
              value={v.organizationId ?? ''}
              onChange={(e) => set({ organizationId: e.target.value || null })}
            >
              <option value="">None</option>
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label className={lbl}>
            Job title
            <input
              className={input}
              value={v.jobTitle ?? ''}
              onChange={(e) => set({ jobTitle: e.target.value })}
              maxLength={120}
            />
          </label>
          <label className={lbl}>
            Contact type
            <select
              className={input}
              value={v.contactType}
              onChange={(e) => set({ contactType: e.target.value })}
            >
              {types.map((t) => (
                <option key={t} value={t}>
                  {contactTypeLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <label className={lbl}>
            Tags
            <input
              className={input}
              value={(v.tags ?? []).join(', ')}
              onChange={(e) => set({ tags: e.target.value.split(',').map((t) => t.trimStart()) })}
              placeholder="active, client"
            />
          </label>
          {!initial.id && groups.length ? (
            <fieldset className="sm:col-span-2">
              <legend className="text-sm font-medium text-heading">Groups</legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {groups.map((g) => {
                  const on = groupIds.includes(g.id);
                  return (
                    <label
                      key={g.id}
                      className={cn(
                        'flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm',
                        on ? 'border-gold bg-soft-gold/40' : 'border-border',
                      )}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={on}
                        onChange={() =>
                          setGroupIds((x) => (on ? x.filter((i) => i !== g.id) : [...x, g.id]))
                        }
                      />
                      {g.name}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
          <label className={cn(lbl, 'sm:col-span-2')}>
            Who can see this contact
            <select
              className={input}
              value={v.visibility}
              onChange={(e) => set({ visibility: e.target.value as 'shared' })}
            >
              <option value="shared">Everyone in the workspace</option>
              <option value="private">Only me</option>
            </select>
          </label>
        </section>

        <button
          type="button"
          onClick={() => setMore((m) => !m)}
          aria-expanded={more}
          className="flex items-center gap-1 self-start text-sm font-semibold text-primary"
        >
          <ChevronDown
            className={cn('size-4 transition-transform', more && 'rotate-180')}
            aria-hidden
          />
          More details
        </button>
        {more ? (
          <section className="grid gap-3 sm:grid-cols-2">
            <label className={cn(lbl, 'sm:col-span-2')}>
              Additional emails
              <input
                className={input}
                value={(v.extraEmails ?? []).join(', ')}
                onChange={(e) =>
                  set({
                    extraEmails: e.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="name@work.com, name@home.com"
              />
            </label>
            <label className={lbl}>
              Additional phones
              <input
                className={input}
                value={(v.extraPhones ?? []).join(', ')}
                onChange={(e) =>
                  set({
                    extraPhones: e.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <label className={lbl}>
              Department
              <input
                className={input}
                value={v.department ?? ''}
                onChange={(e) => set({ department: e.target.value })}
                maxLength={120}
              />
            </label>
            <label className={cn(lbl, 'sm:col-span-2')}>
              Address
              <input
                className={input}
                value={v.address ?? ''}
                onChange={(e) => set({ address: e.target.value })}
                maxLength={300}
              />
            </label>
            <label className={lbl}>
              Website
              <input
                className={input}
                value={v.website ?? ''}
                onChange={(e) => set({ website: e.target.value })}
                maxLength={200}
              />
            </label>
            <label className={lbl}>
              Preferred contact method
              <select
                className={input}
                value={v.preferredMethod ?? ''}
                onChange={(e) => set({ preferredMethod: e.target.value })}
              >
                <option value="">Not set</option>
                <option value="email">Email</option>
                <option value="phone">Phone</option>
                <option value="sms">Text message</option>
              </select>
            </label>
            <label className={lbl}>
              Timezone
              <input
                className={input}
                value={v.timezone ?? ''}
                onChange={(e) => set({ timezone: e.target.value })}
                placeholder="America/Chicago"
                maxLength={60}
              />
            </label>
            <label className={lbl}>
              Preferred language
              <input
                className={input}
                value={v.preferredLanguage ?? ''}
                onChange={(e) => set({ preferredLanguage: e.target.value })}
                placeholder="English (US)"
                maxLength={40}
              />
            </label>
          </section>
        ) : null}
      </fieldset>

      {error ? (
        <p role="alert" className="rounded-lg bg-error-bg px-3 py-2 text-sm text-error">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant={onSaved && contextLabel ? 'secondary' : 'gold'}
          loading={pending}
          onClick={() => submit(false)}
        >
          Save Contact
        </Button>
        {onSaved && contextLabel ? (
          <Button type="button" variant="gold" loading={pending} onClick={() => submit(true)}>
            Save & Use Contact
          </Button>
        ) : null}
      </div>
    </form>
  );
}
