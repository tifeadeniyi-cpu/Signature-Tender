'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, useTransition, type ReactNode } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Layers,
  Mail,
  MapPin,
  MoreVertical,
  PenLine,
  Phone,
  Plus,
  Send,
  Star,
  StickyNote,
  Tag,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import type {
  contactProfile,
  ContactActivityItem,
  RelatedDocument,
  RelatedRequest,
} from '@st/core';
import { Modal } from '@/components/ui/modal';
import { Button, buttonClass } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { ContactForm, contactTypeLabel } from './contact-form';
import { initials } from './avatar';
import {
  addNoteAction,
  archiveContactsAction,
  contactActivityAction,
  contactDocumentsAction,
  contactProfileAction,
  contactRequestsAction,
  contactTemplatesAction,
  deleteContactAction,
  deleteNoteAction,
  favoriteContactAction,
  groupMembershipAction,
  linkOrganizationAction,
  mergeContactsAction,
  notesAction,
  pickContactsAction,
  tagsAction,
  unlinkOrganizationAction,
  updateNoteAction,
  type Result,
} from '@/app/app/contacts/_v2/actions';

type Profile = Awaited<ReturnType<typeof contactProfile>>;
export type ContactModalTab =
  'details' | 'documents' | 'requests' | 'templates' | 'activity' | 'notes';
type Templates = {
  templateId: string;
  name: string;
  category: string | null;
  usageCount: number;
  lastUsed: string | null;
  documents: { id: string; title: string }[];
}[];
type Notes = {
  id: string;
  body: string;
  author: string;
  mine: boolean;
  createdAt: string;
  updatedAt: string;
}[];

const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const dtFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const day = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—');

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  ready: 'Ready to send',
  awaiting_payment: 'Awaiting payment',
  sent: 'Awaiting Signature',
  in_progress: 'In Progress',
  completed: 'Completed',
  declined: 'Declined',
  voided: 'Voided',
  expired: 'Expired',
  cancelled: 'Cancelled',
  waiting: 'Waiting',
  notified: 'Sent',
  viewed: 'Viewed',
  signed: 'Signed',
  approved: 'Approved',
};
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s.replace(/_/g, ' ');
const tone = (s: string) =>
  ['completed', 'signed', 'approved'].includes(s)
    ? 'bg-success-bg text-success'
    : ['declined', 'voided', 'expired', 'cancelled'].includes(s)
      ? 'bg-error-bg text-error'
      : 'bg-soft-gold/50 text-heading';

/** Lazily loads one tab's data the first time it is shown, and again when `key` changes. */
function useLazy<T>(load: () => Promise<Result<T>>, active: boolean, key: string) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null);
  const [nonce, setNonce] = useState(0);
  const current = state?.key === key ? state : null;
  const have = Boolean(current);
  useEffect(() => {
    if (!active || have) return;
    let live = true;
    void load().then((r) => {
      if (live) setState(r.ok ? { key, data: r.data } : { key, error: r.message });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, have, key, nonce]);
  const reload = useCallback(() => {
    setState(null);
    setNonce((n) => n + 1);
  }, []);
  return { data: current?.data, error: current?.error, loading: active && !current, reload };
}

/**
 * The full Contact Details view. Counts and tab contents come from the same authorised queries,
 * so a count always matches the records it opens. Linking a contact never grants access to a
 * document; documents the viewer cannot open are not listed.
 */
export function ContactModal({
  contactId,
  ids,
  onNavigate,
  onClose,
  organizations,
  groups,
  types,
  initialTab = 'details',
  onOpenOrganization,
  onChanged,
}: {
  contactId: string | null;
  /** The current filtered and sorted list, for Previous / Next. */
  ids: string[];
  onNavigate: (id: string) => void;
  onClose: () => void;
  organizations: { id: string; name: string }[];
  groups: { id: string; name: string }[];
  types: string[];
  initialTab?: ContactModalTab;
  onOpenOrganization?: (orgId: string) => void;
  onChanged?: () => void;
}) {
  const [tab, setTab] = useState<ContactModalTab>(initialTab);
  const [editing, setEditing] = useState(false);
  const [profile, setProfile] = useState<{ id: string; data?: Profile; error?: string } | null>(
    null,
  );
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const loaded = profile && profile.id === contactId ? profile : null;
  const p = loaded?.data;

  const [profileNonce, setProfileNonce] = useState(0);
  const loadProfile = useCallback(() => setProfileNonce((n) => n + 1), []);
  useEffect(() => {
    if (!contactId) return;
    let live = true;
    void contactProfileAction(contactId).then((r) => {
      if (live)
        setProfile(r.ok ? { id: contactId, data: r.data } : { id: contactId, error: r.message });
    });
    return () => {
      live = false;
    };
  }, [contactId, profileNonce]);

  const idx = contactId ? ids.indexOf(contactId) : -1;
  const confirmLeave = () =>
    !editing || window.confirm('You have unsaved changes to this contact. Leave without saving?');
  const go = (id: string | undefined) => {
    if (!id || !confirmLeave()) return;
    setEditing(false);
    setNotice(null);
    onNavigate(id);
  };
  const act = (fn: () => Promise<Result<unknown>>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setNotice({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : r.message });
      if (r.ok) {
        loadProfile();
        after?.();
        onChanged?.();
      }
    });

  const key = `${contactId}:${p?.counts ? JSON.stringify(p.counts) : ''}`;
  const docs = useLazy<RelatedDocument[]>(
    () => contactDocumentsAction(contactId!),
    tab === 'documents',
    key,
  );
  const reqs = useLazy<RelatedRequest[]>(
    () => contactRequestsAction(contactId!),
    tab === 'requests',
    key,
  );
  const tmpls = useLazy<Templates>(
    () => contactTemplatesAction(contactId!),
    tab === 'templates',
    key,
  );
  const acts = useLazy<ContactActivityItem[]>(
    () => contactActivityAction(contactId!),
    tab === 'activity',
    key,
  );
  const notes = useLazy<Notes>(() => notesAction(contactId!), tab === 'notes', key);

  const c = p?.contact;
  const cards: {
    key: ContactModalTab | 'orgs' | 'groups';
    label: string;
    count: number | undefined;
    icon: typeof FileText;
    tint: string;
  }[] = [
    {
      key: 'documents',
      label: 'Documents',
      count: p?.counts.documents,
      icon: FileText,
      tint: 'bg-blue-50 text-blue-700',
    },
    {
      key: 'requests',
      label: 'Signing Requests',
      count: p?.counts.signingRequests,
      icon: PenLine,
      tint: 'bg-emerald-50 text-emerald-700',
    },
    {
      key: 'templates',
      label: 'Templates Used',
      count: p?.counts.templates,
      icon: Layers,
      tint: 'bg-violet-50 text-violet-700',
    },
    {
      key: 'orgs',
      label: 'Organizations',
      count: p?.counts.organizations,
      icon: Building2,
      tint: 'bg-amber-50 text-amber-700',
    },
    {
      key: 'groups',
      label: 'Groups',
      count: p?.counts.groups,
      icon: Users,
      tint: 'bg-rose-50 text-rose-700',
    },
    {
      key: 'activity',
      label: 'Activity Logs',
      count: p?.counts.activity,
      icon: Activity,
      tint: 'bg-sky-50 text-sky-700',
    },
  ];
  const openCard = (k: (typeof cards)[number]['key']) => {
    if (k === 'orgs' || k === 'groups') {
      setTab('details');
      requestAnimationFrame(() =>
        document
          .getElementById(k === 'orgs' ? 'contact-related-orgs' : 'contact-classification')
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
      );
    } else setTab(k);
  };
  const tabs: { key: ContactModalTab; label: string; icon: typeof FileText; count?: number }[] = [
    { key: 'details', label: 'Details', icon: User },
    { key: 'documents', label: 'Documents', icon: FileText, count: p?.counts.documents },
    { key: 'requests', label: 'Signing Requests', icon: PenLine, count: p?.counts.signingRequests },
    { key: 'templates', label: 'Templates', icon: Layers, count: p?.counts.templates },
    { key: 'activity', label: 'Activity', icon: Activity, count: p?.counts.activity },
    { key: 'notes', label: 'Notes', icon: StickyNote },
  ];

  return (
    <Modal
      open={Boolean(contactId)}
      onClose={() => {
        setEditing(false);
        onClose();
      }}
      onCancel={confirmLeave}
      title="Contact Details"
      titleId="contact-details-title"
      size="xl"
      navy
      headerExtra={
        <>
          <button
            type="button"
            aria-label="Previous contact"
            disabled={idx <= 0}
            onClick={() => go(ids[idx - 1])}
            className="rounded-full border border-white/30 p-1.5 hover:bg-white/10 disabled:opacity-30"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Next contact"
            disabled={idx < 0 || idx >= ids.length - 1}
            onClick={() => go(ids[idx + 1])}
            className="rounded-full border border-white/30 p-1.5 hover:bg-white/10 disabled:opacity-30"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </>
      }
    >
      {loaded?.error ? (
        <div className="p-8 text-center">
          <p role="alert" className="text-error">
            {loaded.error}
          </p>
          <Button type="button" variant="secondary" className="mt-3" onClick={loadProfile}>
            Retry
          </Button>
        </div>
      ) : !c || !p ? (
        <div className="flex flex-col gap-4 p-6" aria-busy="true" aria-label="Loading contact">
          <Skeleton className="h-24" />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {cards.map((x) => (
              <Skeleton key={x.key} className="h-20" />
            ))}
          </div>
          <Skeleton className="h-64" />
        </div>
      ) : (
        <div className="flex flex-col gap-5 p-4 sm:p-6">
          {/* Profile header */}
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex gap-4">
              <span
                className="grid size-20 shrink-0 place-items-center rounded-full bg-primary font-display text-2xl text-gold sm:size-24 sm:text-3xl"
                aria-hidden
              >
                {initials(c.name)}
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-2xl text-heading sm:text-3xl">{c.name}</h3>
                  <span className="rounded-full bg-soft-gold px-2.5 py-0.5 text-sm font-semibold text-heading">
                    {contactTypeLabel(c.contactType)}
                  </span>
                  {c.archivedAt ? (
                    <span className="rounded-full bg-cream px-2.5 py-0.5 text-sm">Archived</span>
                  ) : null}
                </div>
                {p.organizations[0] ? (
                  <button
                    type="button"
                    onClick={() => onOpenOrganization?.(p.organizations[0]!.id)}
                    className="mt-1 flex items-center gap-1.5 text-sm text-heading hover:underline"
                  >
                    <Building2 className="size-4" aria-hidden />
                    {p.organizations[0].name}
                  </button>
                ) : c.company ? (
                  <p className="mt-1 flex items-center gap-1.5 text-sm">
                    <Building2 className="size-4" aria-hidden />
                    {c.company}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2 text-sm">
                  <Chip icon={Mail}>{c.email}</Chip>
                  {c.phone ? <Chip icon={Phone}>{c.phone}</Chip> : null}
                  {c.address ? <Chip icon={MapPin}>{c.address}</Chip> : null}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SendDocumentButton contactId={c.id} emails={[c.email, ...c.extraEmails]} />
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setTab('details');
                  setEditing(true);
                }}
                disabled={!p.canManage || editing}
              >
                <PenLine className="size-4" aria-hidden /> Edit
              </Button>
              <button
                type="button"
                aria-pressed={p.favorite}
                aria-label={p.favorite ? 'Remove from favorites' : 'Add to favorites'}
                onClick={() => act(() => favoriteContactAction(c.id, !p.favorite))}
                className="rounded-lg border border-border p-2.5 hover:bg-cream"
              >
                <Star
                  className={cn('size-5', p.favorite ? 'fill-gold text-gold' : 'text-heading')}
                  aria-hidden
                />
              </button>
              <MoreActions
                profile={p}
                groups={groups}
                organizations={organizations}
                pending={pending}
                act={act}
                onDeleted={onClose}
                onMerged={(id) => onNavigate(id)}
              />
            </div>
          </div>
          {notice ? (
            <div
              role={notice.ok ? 'status' : 'alert'}
              className={cn(
                'flex items-center justify-between rounded-lg px-3 py-2 text-sm',
                notice.ok ? 'bg-success-bg text-success' : 'bg-error-bg text-error',
              )}
            >
              {notice.text}
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ) : null}

          {/* Clickable linked-record cards */}
          <ul
            className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6"
            aria-label="Linked records"
          >
            {cards.map((x) => (
              <li key={x.key}>
                <button
                  type="button"
                  onClick={() => openCard(x.key)}
                  aria-label={`${x.label}: ${x.count ?? 0}. Open`}
                  className="flex w-full items-center gap-3 rounded-xl border border-border bg-white p-3 text-left shadow-card transition hover:border-gold focus-visible:ring-2 focus-visible:ring-gold"
                >
                  <span
                    className={cn('grid size-10 shrink-0 place-items-center rounded-lg', x.tint)}
                  >
                    <x.icon className="size-5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-heading">
                      {x.label}
                    </span>
                    <span className="block font-display text-2xl text-heading">{x.count ?? 0}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                </button>
              </li>
            ))}
          </ul>

          {/* Tabs */}
          <div
            role="tablist"
            aria-label="Contact sections"
            className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1"
          >
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                id={`ctab-${t.key}`}
                aria-selected={tab === t.key}
                aria-controls={`cpanel-${t.key}`}
                onClick={() => setTab(t.key)}
                className={cn(
                  'flex shrink-0 items-center gap-2 rounded-t-lg border-b-2 px-3 py-2.5 text-sm font-semibold',
                  tab === t.key
                    ? 'border-gold bg-soft-gold/40 text-heading'
                    : 'border-transparent text-slate-600 hover:text-heading',
                )}
              >
                <t.icon className="size-4" aria-hidden />
                {t.label}
                {t.count !== undefined ? ` (${t.count})` : ''}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`cpanel-${tab}`} aria-labelledby={`ctab-${tab}`}>
            {tab === 'details' ? (
              editing ? (
                <div className="rounded-xl border border-border">
                  <ContactForm
                    initial={{
                      id: c.id,
                      firstName: c.firstName,
                      lastName: c.lastName,
                      name: c.name,
                      email: c.email,
                      extraEmails: c.extraEmails,
                      phone: c.phone,
                      extraPhones: c.extraPhones,
                      jobTitle: c.jobTitle,
                      department: c.department,
                      contactType: c.contactType,
                      tags: c.tags,
                      visibility: c.visibility,
                      address: c.address,
                      website: c.website,
                      preferredLanguage: c.preferredLanguage,
                      timezone: c.timezone,
                      preferredMethod: c.preferredMethod,
                    }}
                    organizations={organizations}
                    groups={[]}
                    types={types}
                    onClose={() => setEditing(false)}
                    onSaved={() => {
                      setNotice({
                        ok: true,
                        text: 'Contact saved. Documents already sent keep the details they were sent with.',
                      });
                      loadProfile();
                      onChanged?.();
                    }}
                  />
                </div>
              ) : (
                <DetailsTab
                  profile={p}
                  groups={groups}
                  organizations={organizations}
                  act={act}
                  pending={pending}
                  onOpenOrganization={onOpenOrganization}
                />
              )
            ) : tab === 'documents' ? (
              <Lazy state={docs} empty="No documents are linked to this contact yet.">
                {(rows) => (
                  <Table
                    head={['Document Name', 'Relationship', 'Service', 'Status', 'Date', 'Actions']}
                  >
                    {rows.map((d) => (
                      <tr key={d.documentId} className="border-t border-border">
                        <td className="p-2.5 font-semibold text-heading">
                          <Link
                            href={`/app/documents?doc=${d.documentId}`}
                            className="hover:underline"
                          >
                            {d.title}
                          </Link>
                        </td>
                        <td className="p-2.5">{d.relationship}</td>
                        <td className="p-2.5">eSignature</td>
                        <td className="p-2.5">
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-xs font-semibold',
                              tone(d.status),
                            )}
                          >
                            {statusLabel(d.status)}
                          </span>
                        </td>
                        <td className="p-2.5 whitespace-nowrap">{day(d.date)}</td>
                        <td className="p-2.5">
                          <div className="flex flex-wrap gap-2 text-xs font-semibold">
                            <Link
                              className="text-primary hover:underline"
                              href={`/app/documents?doc=${d.documentId}`}
                            >
                              Open Document
                            </Link>
                            <Link
                              className="text-primary hover:underline"
                              href={`/app/documents/new?contact=${c.id}`}
                            >
                              Send Another
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Table>
                )}
              </Lazy>
            ) : tab === 'requests' ? (
              <Lazy
                state={reqs}
                empty="No signing requests have been associated with this contact."
              >
                {(rows) => (
                  <Table
                    head={[
                      'Document',
                      'Recipient Role',
                      'Recipient Email Used',
                      'Request Status',
                      'Sent',
                      'Signed',
                      'Actions',
                    ]}
                  >
                    {rows.map((r) => (
                      <tr key={r.requestId} className="border-t border-border">
                        <td className="p-2.5 font-semibold text-heading">{r.title}</td>
                        <td className="p-2.5">{r.role}</td>
                        <td className="p-2.5">{r.emailUsed}</td>
                        <td className="p-2.5">
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-xs font-semibold',
                              tone(r.requestStatus),
                            )}
                          >
                            {statusLabel(r.requestStatus)}
                          </span>
                          <span className="ml-1 text-xs text-slate-500">
                            ({statusLabel(r.recipientStatus)})
                          </span>
                        </td>
                        <td className="p-2.5 whitespace-nowrap">{day(r.sentAt)}</td>
                        <td className="p-2.5 whitespace-nowrap">{day(r.signedAt)}</td>
                        <td className="p-2.5">
                          <Link
                            className="text-xs font-semibold text-primary hover:underline"
                            href={`/app/documents?doc=${r.documentId}`}
                          >
                            Open Signing Request
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </Table>
                )}
              </Lazy>
            ) : tab === 'templates' ? (
              <Lazy state={tmpls} empty="No templates have been used with this contact.">
                {(rows) => (
                  <Table
                    head={[
                      'Template Name',
                      'Category',
                      'Usage Count',
                      'Last Used',
                      'Related Documents',
                      'Actions',
                    ]}
                  >
                    {rows.map((t) => (
                      <tr key={t.templateId} className="border-t border-border">
                        <td className="p-2.5 font-semibold text-heading">{t.name}</td>
                        <td className="p-2.5">{t.category ?? '—'}</td>
                        <td className="p-2.5">{t.usageCount}</td>
                        <td className="p-2.5">{day(t.lastUsed)}</td>
                        <td className="p-2.5">
                          {t.documents.map((d) => (
                            <Link
                              key={d.id}
                              href={`/app/documents?doc=${d.id}`}
                              className="mr-2 text-primary hover:underline"
                            >
                              {d.title}
                            </Link>
                          ))}
                        </td>
                        <td className="p-2.5">
                          <div className="flex flex-wrap gap-2 text-xs font-semibold">
                            <Link
                              className="text-primary hover:underline"
                              href={`/app/templates/${t.templateId}`}
                            >
                              View Template
                            </Link>
                            <Link
                              className="text-primary hover:underline"
                              href={`/app/templates/${t.templateId}/use`}
                            >
                              Use Again
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Table>
                )}
              </Lazy>
            ) : tab === 'activity' ? (
              <Lazy state={acts} empty="No activity recorded yet.">
                {(rows) => <ActivityList rows={rows} />}
              </Lazy>
            ) : (
              <NotesTab contactId={c.id} state={notes} canAdd={p.canManage} />
            )}
          </div>

          <div className="flex items-center justify-between border-t border-border pt-4">
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={idx <= 0}
                onClick={() => go(ids[idx - 1])}
              >
                <ArrowLeft className="size-4" aria-hidden /> Previous
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={idx < 0 || idx >= ids.length - 1}
                onClick={() => go(ids[idx + 1])}
              >
                Next <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (confirmLeave()) {
                  setEditing(false);
                  onClose();
                }
              }}
            >
              Close
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Chip({ icon: Icon, children }: { icon: typeof Mail; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1">
      <Icon className="size-4 text-slate-500" aria-hidden />
      {children}
    </span>
  );
}

/** Opens the existing signing flow with this contact ready as a recipient (nothing is sent yet). */
export function SendDocumentButton({
  contactId,
  emails,
  size = 'md',
}: {
  contactId: string;
  emails: string[];
  size?: 'sm' | 'md';
}) {
  const [open, setOpen] = useState(false);
  const href = (email?: string) =>
    `/app/documents/new?contact=${contactId}${email ? `&email=${encodeURIComponent(email)}` : ''}`;
  if (emails.length <= 1)
    return (
      <Link href={href()} className={buttonClass('gold', size)}>
        <Send className="size-4" aria-hidden /> Send Document
      </Link>
    );
  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        className={buttonClass('gold', size)}
      >
        <Send className="size-4" aria-hidden /> Send Document
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1 w-72 rounded-xl border border-border bg-white p-1 shadow-lg"
        >
          <p className="px-3 py-1.5 text-xs text-slate-500">Send to which address?</p>
          {emails.map((e) => (
            <Link
              key={e}
              role="menuitem"
              href={href(e)}
              className="block rounded-lg px-3 py-2 text-sm hover:bg-cream"
            >
              {e}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Lazy<T>({
  state,
  empty,
  children,
}: {
  state: { data?: T[]; error?: string; loading: boolean; reload: () => void };
  empty: string;
  children: (rows: T[]) => ReactNode;
}) {
  if (state.error)
    return (
      <div className="rounded-xl border border-border p-6 text-center">
        <p role="alert" className="text-error">
          {state.error}
        </p>
        <Button type="button" variant="secondary" className="mt-2" onClick={state.reload}>
          Retry
        </Button>
      </div>
    );
  if (state.loading || !state.data) return <Skeleton className="h-40" />;
  if (!state.data.length)
    return (
      <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm">
        {empty}
      </p>
    );
  return <>{children(state.data)}</>;
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="bg-cream text-xs font-semibold text-heading">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="p-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function ActivityList({ rows }: { rows: ContactActivityItem[] }) {
  const [filter, setFilter] = useState<'all' | ContactActivityItem['kind']>('all');
  const shown = rows.filter((r) => filter === 'all' || r.kind === filter);
  const filters: [typeof filter, string][] = [
    ['all', 'All Activity'],
    ['documents', 'Documents'],
    ['signing', 'Signing'],
    ['contact', 'Contact Changes'],
    ['organizations', 'Organizations'],
    ['groups', 'Groups'],
  ];
  return (
    <div>
      <h4 className="font-display text-xl text-heading">Contact Activity</h4>
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Filter activity">
        {filters.map(([k, l]) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs font-semibold',
              filter === k ? 'border-primary bg-primary text-white' : 'border-border',
            )}
          >
            {l}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 text-sm">No activity in this view.</p>
      ) : (
        <ol className="mt-4 flex flex-col">
          {shown.map((a) => (
            <li key={a.id} className="flex gap-3 border-l-2 border-soft-gold pb-4 pl-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-heading">{a.label}</p>
                <p className="text-xs text-slate-500">
                  {dtFmt.format(new Date(a.at))}
                  {a.actor ? ` · ${a.actor}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function DetailsTab({
  profile: p,
  groups,
  organizations,
  act,
  pending,
  onOpenOrganization,
}: {
  profile: Profile;
  groups: { id: string; name: string }[];
  organizations: { id: string; name: string }[];
  act: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
  pending: boolean;
  onOpenOrganization?: (id: string) => void;
}) {
  const c = p.contact;
  const [adding, setAdding] = useState<'group' | 'tag' | 'org' | null>(null);
  const [value, setValue] = useState('');
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const rows: [typeof User, string, ReactNode, string?][] = [
    [User, 'Full Name', c.name],
    [Mail, 'Email Address', c.email, c.email],
    ...(c.extraEmails.length
      ? ([[Mail, 'Additional Emails', c.extraEmails.join(', ')]] as [
          typeof User,
          string,
          ReactNode,
        ][])
      : []),
    [Phone, 'Phone Number', c.phone ?? '—', c.phone ?? undefined],
    ...(c.extraPhones.length
      ? ([[Phone, 'Additional Phones', c.extraPhones.join(', ')]] as [
          typeof User,
          string,
          ReactNode,
        ][])
      : []),
    [FileText, 'Job Title', c.jobTitle ?? '—'],
    ...(c.department
      ? ([[FileText, 'Department', c.department]] as [typeof User, string, ReactNode][])
      : []),
    [
      Building2,
      'Organization',
      p.organizations[0] ? (
        <button
          type="button"
          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
          onClick={() => onOpenOrganization?.(p.organizations[0]!.id)}
        >
          {p.organizations[0].name} <ExternalLink className="size-3.5" aria-hidden />
        </button>
      ) : (
        (c.company ?? '—')
      ),
    ],
    [MapPin, 'Address', c.address ?? '—'],
    [
      Mail,
      'Preferred Method',
      c.preferredMethod ? c.preferredMethod[0]!.toUpperCase() + c.preferredMethod.slice(1) : '—',
    ],
    [Activity, 'Timezone', c.timezone ?? '—'],
    [FileText, 'Language', c.preferredLanguage ?? '—'],
  ];
  const unlinkedGroups = groups.filter((g) => !p.groups.some((x) => x.id === g.id));
  const unlinkedOrgs = organizations.filter((o) => !p.organizations.some((x) => x.id === o.id));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="rounded-xl border border-border p-4">
        <h4 className="font-display text-xl text-heading">Contact Information</h4>
        <dl className="mt-2 divide-y divide-border">
          {rows.map(([Icon, label, value, copyText]) => (
            <div key={label} className="flex items-center gap-3 py-2 text-sm">
              <Icon className="size-4 shrink-0 text-slate-500" aria-hidden />
              <dt className="w-36 shrink-0 text-heading">{label}</dt>
              <dd className="min-w-0 flex-1 break-words font-medium text-heading">{value}</dd>
              {copyText ? (
                <button
                  type="button"
                  aria-label={`Copy ${label.toLowerCase()}`}
                  onClick={() => copy(copyText)}
                  className="rounded p-1 hover:bg-cream"
                >
                  <Copy className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
          ))}
        </dl>
      </section>
      <div className="flex flex-col gap-5">
        <section id="contact-classification" className="rounded-xl border border-border p-4">
          <h4 className="font-display text-xl text-heading">Classification & Access</h4>
          <div className="mt-3 flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex w-20 items-center gap-1.5 text-heading">
                <Users className="size-4" aria-hidden />
                Groups
              </span>
              {p.groups.map((g) => (
                <span
                  key={g.id}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 font-medium text-blue-800"
                >
                  {g.name}
                  {p.canManage ? (
                    <button
                      type="button"
                      aria-label={`Remove from ${g.name}`}
                      disabled={pending}
                      onClick={() => act(() => groupMembershipAction(g.id, [c.id], false))}
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  ) : null}
                </span>
              ))}
              {p.canManage && unlinkedGroups.length ? (
                <button
                  type="button"
                  aria-label="Add to group"
                  onClick={() => {
                    setAdding('group');
                    setValue(unlinkedGroups[0]!.id);
                  }}
                  className="rounded-full border border-border p-1 hover:bg-cream"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex w-20 items-center gap-1.5 text-heading">
                <Tag className="size-4" aria-hidden />
                Tags
              </span>
              {c.tags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium capitalize text-emerald-800"
                >
                  {t}
                  {p.canManage ? (
                    <button
                      type="button"
                      aria-label={`Remove tag ${t}`}
                      disabled={pending}
                      onClick={() => act(() => tagsAction([c.id], [t], false))}
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  ) : null}
                </span>
              ))}
              {p.canManage ? (
                <button
                  type="button"
                  aria-label="Add tag"
                  onClick={() => {
                    setAdding('tag');
                    setValue('');
                  }}
                  className="rounded-full border border-border p-1 hover:bg-cream"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            {adding === 'group' || adding === 'tag' ? (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = value.trim();
                  if (!v) return;
                  act(
                    () =>
                      adding === 'group'
                        ? groupMembershipAction(v, [c.id], true)
                        : tagsAction([c.id], [v], true),
                    () => setAdding(null),
                  );
                }}
              >
                {adding === 'group' ? (
                  <select
                    aria-label="Group"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className="h-9 flex-1 rounded-lg border border-border px-2"
                  >
                    {unlinkedGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label="Tag name"
                    autoFocus
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    maxLength={30}
                    className="h-9 flex-1 rounded-lg border border-border px-2"
                  />
                )}
                <Button type="submit" size="sm" disabled={pending}>
                  Add
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
                  Cancel
                </Button>
              </form>
            ) : null}
            <p className="text-xs text-slate-500">
              {c.visibility === 'private'
                ? 'Private: only you can see this contact.'
                : 'Shared with your workspace.'}{' '}
              Groups and tags never give anyone access to documents.
            </p>
          </div>
        </section>
        <section className="rounded-xl border border-border p-4">
          <h4 className="font-display text-xl text-heading">Contact Summary</h4>
          <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="text-slate-500">Date Added</dt>
              <dd className="font-semibold text-heading">{day(c.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Last Used</dt>
              <dd className="font-semibold text-heading">
                {c.lastUsedAt ? day(c.lastUsedAt) : 'Not used yet'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Added By</dt>
              <dd className="font-semibold text-heading">{p.addedBy ?? '—'}</dd>
            </div>
          </dl>
        </section>
        <section id="contact-related-orgs" className="rounded-xl border border-border p-4">
          <div className="flex items-center justify-between">
            <h4 className="font-display text-xl text-heading">
              Related Organizations ({p.organizations.length})
            </h4>
            {p.canManage && unlinkedOrgs.length ? (
              <button
                type="button"
                onClick={() => {
                  setAdding('org');
                  setValue(unlinkedOrgs[0]!.id);
                }}
                className="flex items-center gap-1 text-sm font-semibold text-gold-dark hover:underline"
              >
                <Plus className="size-4" aria-hidden /> Link Organization
              </button>
            ) : null}
          </div>
          {adding === 'org' ? (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                act(
                  () => linkOrganizationAction(c.id, value),
                  () => setAdding(null),
                );
              }}
            >
              <select
                aria-label="Organization"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="h-9 flex-1 rounded-lg border border-border px-2 text-sm"
              >
                {unlinkedOrgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <Button type="submit" size="sm" disabled={pending}>
                Link
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
                Cancel
              </Button>
            </form>
          ) : null}
          {p.organizations.length === 0 ? (
            <p className="mt-2 text-sm">No organizations linked.</p>
          ) : (
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {p.organizations.map((o) => (
                <li key={o.id} className="flex items-center gap-3 py-2 text-sm">
                  <Building2 className="size-4 text-slate-500" aria-hidden />
                  <button
                    type="button"
                    className="font-semibold text-primary hover:underline"
                    onClick={() => onOpenOrganization?.(o.id)}
                  >
                    {o.name}
                  </button>
                  {o.role ? <span className="text-slate-500">{o.role}</span> : null}
                  {o.isPrimary ? (
                    <span className="rounded-full bg-soft-gold px-2 py-0.5 text-xs font-semibold">
                      Primary
                    </span>
                  ) : null}
                  <span className="flex-1" />
                  {p.canManage ? (
                    <>
                      {!o.isPrimary ? (
                        <button
                          type="button"
                          className="text-xs font-semibold text-primary hover:underline"
                          onClick={() =>
                            act(() =>
                              linkOrganizationAction(c.id, o.id, { role: o.role, isPrimary: true }),
                            )
                          }
                        >
                          Make primary
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`Remove association with ${o.name}`}
                        onClick={() => act(() => unlinkOrganizationAction(c.id, o.id))}
                        className="rounded p-1 hover:bg-cream"
                      >
                        <X className="size-4" aria-hidden />
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function NotesTab({
  contactId,
  state,
  canAdd,
}: {
  contactId: string;
  state: { data?: Notes; error?: string; loading: boolean; reload: () => void };
  canAdd: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [edit, setEdit] = useState<{ id: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<Result<unknown>>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.message);
      setError(null);
      after?.();
      state.reload();
    });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-slate-500">
        Internal notes are visible to people who can see this contact. They are never sent to
        signers.
      </p>
      {canAdd ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addNoteAction(contactId, draft),
              () => setDraft(''),
            );
          }}
        >
          <label htmlFor="new-contact-note" className="text-sm font-semibold text-heading">
            Add Note
          </label>
          <textarea
            id="new-contact-note"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={4000}
            rows={3}
            className="rounded-lg border border-border p-2 text-sm"
          />
          <Button type="submit" size="sm" className="self-end" disabled={pending || !draft.trim()}>
            Add Note
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      ) : null}
      {state.loading ? (
        <Skeleton className="h-24" />
      ) : state.error ? (
        <p role="alert" className="text-error">
          {state.error}
        </p>
      ) : !state.data?.length ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm">
          No notes added yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {state.data.map((n) => (
            <li key={n.id} className="rounded-xl border border-border p-3 text-sm">
              {edit?.id === n.id ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      () => updateNoteAction(n.id, edit.body),
                      () => setEdit(null),
                    );
                  }}
                >
                  <textarea
                    aria-label="Edit note"
                    value={edit.body}
                    onChange={(e) => setEdit({ id: n.id, body: e.target.value })}
                    rows={3}
                    maxLength={4000}
                    className="rounded-lg border border-border p-2"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(null)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={pending}>
                      Save
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="whitespace-pre-wrap text-heading">{n.body}</p>
                  <div className="mt-2 flex items-center gap-3 text-xs text-slate-500">
                    <span>
                      {n.author} · {dtFmt.format(new Date(n.createdAt))}
                      {n.updatedAt !== n.createdAt ? ' (edited)' : ''}
                    </span>
                    {n.mine ? (
                      <>
                        <button
                          type="button"
                          className="font-semibold text-primary"
                          onClick={() => setEdit({ id: n.id, body: n.body })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="font-semibold text-error"
                          onClick={() => {
                            if (window.confirm('Delete this note?'))
                              run(() => deleteNoteAction(n.id));
                          }}
                        >
                          Delete
                        </button>
                      </>
                    ) : null}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MoreActions({
  profile: p,
  groups,
  organizations,
  pending,
  act,
  onDeleted,
  onMerged,
}: {
  profile: Profile;
  groups: { id: string; name: string }[];
  organizations: { id: string; name: string }[];
  pending: boolean;
  act: (fn: () => Promise<Result<unknown>>, after?: () => void) => void;
  onDeleted: () => void;
  onMerged: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [merge, setMerge] = useState(false);
  const c = p.contact;
  const item =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-cream disabled:opacity-40';
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-lg border border-border p-2.5 hover:bg-cream"
      >
        <MoreVertical className="size-5" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-60 rounded-xl border border-border bg-white p-1 shadow-lg"
          onClick={() => setOpen(false)}
        >
          <Link role="menuitem" className={item} href={`/app/contacts?duplicate=${c.id}`}>
            <Copy className="size-4" aria-hidden />
            Duplicate Contact
          </Link>
          {groups.length && p.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              onClick={() =>
                document.querySelector<HTMLButtonElement>('[aria-label="Add to group"]')?.click()
              }
            >
              <Users className="size-4" aria-hidden />
              Add to Group
            </button>
          ) : null}
          {p.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              onClick={() =>
                document.querySelector<HTMLButtonElement>('[aria-label="Add tag"]')?.click()
              }
            >
              <Tag className="size-4" aria-hidden />
              Add Tag
            </button>
          ) : null}
          {organizations.length && p.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              onClick={() =>
                document
                  .getElementById('contact-related-orgs')
                  ?.querySelector<HTMLButtonElement>('button')
                  ?.click()
              }
            >
              <Building2 className="size-4" aria-hidden />
              Link Organization
            </button>
          ) : null}
          {p.canManage ? (
            <button role="menuitem" type="button" className={item} onClick={() => setMerge(true)}>
              <Layers className="size-4" aria-hidden />
              Merge Contact
            </button>
          ) : null}
          <a role="menuitem" className={item} href={`/api/contacts/export?ids=${c.id}`}>
            <FileText className="size-4" aria-hidden />
            Export Contact Details
          </a>
          {p.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={item}
              disabled={pending}
              onClick={() => act(() => archiveContactsAction([c.id], !c.archivedAt))}
            >
              <StickyNote className="size-4" aria-hidden />
              {c.archivedAt ? 'Restore Contact' : 'Archive Contact'}
            </button>
          ) : null}
          {p.canManage ? (
            <button
              role="menuitem"
              type="button"
              className={cn(item, 'text-error')}
              disabled={pending}
              onClick={() => {
                if (
                  window.confirm(
                    `Delete ${c.name}? Documents and signing records stay as they are.`,
                  )
                )
                  act(() => deleteContactAction(c.id), onDeleted);
              }}
            >
              <Trash2 className="size-4" aria-hidden />
              Delete Contact
            </button>
          ) : null}
        </div>
      ) : null}
      {merge ? <MergeDialog keep={p} onClose={() => setMerge(false)} onMerged={onMerged} /> : null}
    </div>
  );
}

/** Explicit, previewed merge of a confirmed duplicate into this contact. */
function MergeDialog({
  keep,
  onClose,
  onMerged,
}: {
  keep: Profile;
  onClose: () => void;
  onMerged: (id: string) => void;
}) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<
    { id: string; name: string; email: string; organization: string | null }[]
  >([]);
  const [other, setOther] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) return;
    const h = setTimeout(() => {
      void pickContactsAction(t).then((r) =>
        setHits(r.ok ? r.data.filter((x) => x.id !== keep.contact.id) : []),
      );
    }, 250);
    return () => clearTimeout(h);
  }, [term, keep.contact.id]);
  const conflicts = useMemo(() => {
    if (!other) return [];
    const k = keep.contact;
    const o = other.contact;
    return (
      [
        ['Name', k.name, o.name],
        ['Email', k.email, o.email],
        ['Phone', k.phone, o.phone],
        ['Job title', k.jobTitle, o.jobTitle],
      ] as [string, string | null, string | null][]
    ).filter(([, a, b]) => b && a !== b);
  }, [keep, other]);
  return (
    <Modal open onClose={onClose} title="Merge Contacts" titleId="merge-title" size="md">
      <div className="flex flex-col gap-4 p-5">
        <p className="text-sm">
          Choose the duplicate to merge into <strong>{keep.contact.name}</strong>. Its documents,
          signing requests, groups, organizations and notes move here. What was sent or signed keeps
          the original name and email.
        </p>
        {!other ? (
          <>
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Find the duplicate
              <input
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="Name or email"
                className="h-10 rounded-lg border border-border px-3"
              />
            </label>
            <ul className="flex flex-col gap-1">
              {hits.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    className="flex w-full flex-col rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-cream"
                    onClick={() =>
                      void contactProfileAction(h.id).then((r) =>
                        r.ok ? setOther(r.data) : setError(r.message),
                      )
                    }
                  >
                    <span className="font-semibold text-heading">{h.name}</span>
                    <span className="text-xs text-slate-500">
                      {h.email}
                      {h.organization ? ` · ${h.organization}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border-2 border-gold p-3">
                <p className="text-xs text-slate-500">Keeps (primary)</p>
                <p className="font-semibold">{keep.contact.name}</p>
                <p>{keep.contact.email}</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-slate-500">Merged in</p>
                <p className="font-semibold">{other.contact.name}</p>
                <p>{other.contact.email}</p>
              </div>
            </div>
            {conflicts.length ? (
              <div>
                <p className="font-semibold text-heading">
                  Different values (the primary keeps its own; the other email is kept as an
                  additional email)
                </p>
                <ul className="mt-1 list-disc pl-5">
                  {conflicts.map(([l, a, b]) => (
                    <li key={l}>
                      {l}: {a ?? '—'} ← {b}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p>
              Moves {other.counts.documents} documents, {other.counts.signingRequests} signing
              requests, {other.counts.groups} groups and {other.counts.organizations} organizations.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOther(null)}>
                Back
              </Button>
              <Button
                type="button"
                variant="gold"
                loading={pending}
                onClick={() =>
                  start(async () => {
                    const r = await mergeContactsAction(keep.contact.id, other.contact.id);
                    if (!r.ok) return setError(r.message);
                    onClose();
                    onMerged(r.data);
                  })
                }
              >
                Merge Contacts
              </Button>
            </div>
          </div>
        )}
        {error ? (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
