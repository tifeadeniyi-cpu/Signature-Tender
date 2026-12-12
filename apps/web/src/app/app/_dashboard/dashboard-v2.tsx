import Link from 'next/link';
import {
  BarChart3,
  Check,
  CircleUser,
  Coins,
  FileText,
  Layers,
  Receipt,
  Rocket,
  Users,
  Link2,
} from 'lucide-react';
import {
  documentFileInfo,
  getBillingOverview,
  getConfigValue,
  hasPermission,
  hasSentDocument,
  hasUsedDocumentTool,
  listDocuments,
  listTemplates,
  toolOriginsForDocuments,
  TOOLS,
  toolAvailable,
} from '@st/core';
import type { AppContext } from '@/lib/session';
import { db } from '@/lib/db';
import { toolFlags } from '@/lib/document-tools';
import { documentStatus, type StatusTone } from '@/lib/app-v2';
import { cn } from '@/lib/cn';
import { StartPanel, ArrowLink, type ActionDef } from './start-panel';

const TONES: Record<StatusTone, string> = {
  neutral: 'bg-slate-100 text-slate-700',
  amber: 'bg-amber-100 text-amber-800',
  blue: 'bg-blue-100 text-blue-800',
  green: 'bg-emerald-100 text-emerald-800',
  red: 'bg-red-100 text-red-800',
};

const SERVICE: Record<string, string> = {
  merge: 'Merge PDF',
  split: 'Split PDF',
  organize: 'Organize Pages',
  compress: 'Compress PDF',
};

function fmtBytes(n: number) {
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl border border-border bg-white p-5 shadow-card', className)}>
      {children}
    </section>
  );
}

function CardTitle({
  icon: Icon,
  children,
  action,
}: {
  icon: typeof FileText;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 font-display text-xl text-heading">
        <Icon className="size-5 text-gold" strokeWidth={1.6} aria-hidden /> {children}
      </h2>
      {action}
    </div>
  );
}

/**
 * Redesigned home (staging): one layout for new and returning people. The upload box is always
 * there; the empty state, checklist and account cards come from real account data only.
 */
export async function DashboardV2({ ctx }: { ctx: AppContext }) {
  const actor = { userId: ctx.user.id };
  const ws = ctx.membership.workspace.id;
  const perms = ctx.membership.permissions;
  const canCreate = hasPermission(perms, 'documents.create');
  const canBill = hasPermission(perms, 'billing.manage');
  const canSend = hasPermission(perms, 'documents.send');

  const [docsRes, flags, overview, maxMb, sent, usedTool, templates] = await Promise.all([
    listDocuments(db(), actor, ws).then(
      (d) => ({ ok: true as const, rows: d }),
      () => ({ ok: false as const, rows: [] }),
    ),
    toolFlags().catch(() => ({}) as Record<string, boolean>),
    canBill || canSend
      ? getBillingOverview(db(), actor, ws).catch(() => null)
      : Promise.resolve(null),
    getConfigValue(db(), 'limits.max_upload_mb', 25).catch(() => 25),
    canCreate ? hasSentDocument(db(), actor, ws).catch(() => false) : Promise.resolve(false),
    canCreate ? hasUsedDocumentTool(db(), actor, ws).catch(() => false) : Promise.resolve(false),
    hasPermission(perms, 'templates.view')
      ? listTemplates(db(), actor, ws, {})
          .then((t) => t.rows.length)
          .catch(() => 0)
      : Promise.resolve(0),
  ]);
  const docs = docsRes.rows;
  const recent = docs.slice(0, 5);
  const [info, origins] = await Promise.all([
    documentFileInfo(
      db(),
      actor,
      recent.map((d) => d.id),
    ).catch(() => ({}) as Record<string, never>),
    toolOriginsForDocuments(
      db(),
      actor,
      recent.map((d) => d.id),
    ).catch(() => ({}) as Record<string, string>),
  ]);
  const isNew = docsRes.ok && docs.length === 0;
  const first = (ctx.user.name ?? '').trim().split(/\s+/)[0] ?? '';

  const avail = (slug: string) => {
    const t = TOOLS.find((x) => x.slug === slug);
    return Boolean(t && toolAvailable(t, flags));
  };
  const actions: ActionDef[] = [
    {
      key: 'sign',
      label: 'Request eSignature',
      description: 'Send for signature',
      available: canCreate,
    },
    {
      key: 'edit',
      label: 'Edit PDF',
      description: 'Text, images, notes',
      available: avail('edit'),
      tool: 'edit',
    },
    {
      key: 'merge',
      label: 'Merge PDF',
      description: 'Combine files',
      available: avail('merge'),
      tool: 'merge',
    },
    {
      key: 'split',
      label: 'Split PDF',
      description: 'Separate pages',
      available: avail('split'),
      tool: 'split',
    },
    {
      key: 'convert',
      label: 'Convert PDF',
      description: 'To and from PDF',
      available: avail('convert-to-pdf'),
      tool: 'convert-to-pdf',
    },
    {
      key: 'compress',
      label: 'Compress PDF',
      description: 'Reduce file size',
      available: avail('compress'),
      tool: 'compress',
    },
    {
      key: 'fill',
      label: 'Fill Forms',
      description: 'Complete fields',
      available: avail('fill'),
      tool: 'fill',
    },
    {
      key: 'protect',
      label: 'Protect PDF',
      description: 'Add a password',
      available: avail('protect'),
      tool: 'protect',
    },
    {
      key: 'organize',
      label: 'Organize Pages',
      description: 'Reorder and rotate',
      available: avail('organize'),
      tool: 'organize',
    },
  ];

  const checklist = [
    {
      label: 'Upload or create your first document',
      done: docs.length > 0,
      href: '/app/documents/new',
    },
    { label: 'Try a document tool (e.g. Merge or Compress)', done: usedTool, href: '/app/tools' },
    { label: 'Send a document for eSignature', done: sent, href: '/app/documents/new' },
    { label: 'Explore templates', done: templates > 0, href: '/app/templates' },
  ];
  const doneCount = checklist.filter((c) => c.done).length;
  const onboardingDone = doneCount === checklist.length;

  const bal = overview?.balances ?? null;

  const credits = (
    <Card>
      <CardTitle
        icon={Coins}
        action={
          canBill ? (
            <Link
              href="/app/billing?tab=credits"
              className="rounded-lg border border-gold bg-soft-gold/40 px-3 py-1.5 text-sm font-semibold text-primary hover:bg-soft-gold"
            >
              Buy Credits
            </Link>
          ) : null
        }
      >
        Your Credits
      </CardTitle>
      {bal === null ? (
        <p className="text-sm text-slate-600">
          {canBill || canSend
            ? 'Your balances could not be loaded. Refresh to try again.'
            : 'Ask a workspace admin about credits.'}
        </p>
      ) : (
        <dl className="flex flex-col gap-2 text-sm">
          <div className="flex items-baseline justify-between">
            <dt className="font-medium text-heading">Document Credits</dt>
            <dd className="text-slate-600">Coming soon</dd>
          </div>
          <div className="flex items-baseline justify-between rounded-lg bg-soft-gold/30 px-3 py-2">
            <dt className="font-medium text-heading">Signing credits</dt>
            <dd className="font-display text-2xl text-heading">
              {bal.unlimited ? 'Unlimited' : bal.available}
            </dd>
          </div>
          {!bal.unlimited && (bal.allowance > 0 || bal.purchased > 0 || bal.referral > 0) ? (
            <div className="flex flex-col gap-1 px-1 text-xs text-slate-600">
              {bal.purchased > 0 ? <span>Purchased: {bal.purchased}</span> : null}
              {bal.allowance > 0 ? <span>Monthly plan allowance: {bal.allowance}</span> : null}
              {bal.referral > 0 ? <span>Referral: {bal.referral}</span> : null}
            </div>
          ) : null}
          <p className="text-xs text-slate-500">
            Signing credits are used for signing requests. Document Credits will cover tools and
            eSignatures.
          </p>
        </dl>
      )}
    </Card>
  );

  const account = overview ? (
    <Card>
      <CardTitle icon={CircleUser}>Your Account</CardTitle>
      {overview.complimentary ? (
        <p className="text-sm">Complimentary workspace. Signing requests do not need credits.</p>
      ) : overview.isSubscribed && overview.plan ? (
        <div className="text-sm">
          <p className="flex items-center gap-2 font-semibold text-heading">
            {overview.plan.name} Plan
            {overview.account?.subscriptionStatus === 'active' ? (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">
                Active
              </span>
            ) : null}
          </p>
          {overview.account?.currentPeriodEnd ? (
            <p className="text-slate-600">
              {overview.account.cancelAtPeriodEnd ? 'Ends' : 'Next billing'}:{' '}
              {overview.account.currentPeriodEnd.toLocaleDateString('en-US', {
                dateStyle: 'medium',
              })}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="text-sm">
          <p className="font-semibold text-heading">Pay Per Use</p>
          <p className="text-slate-600">No active subscription.</p>
        </div>
      )}
      {canBill ? (
        <Link
          href="/app/billing?tab=plans"
          className="mt-3 flex h-10 items-center justify-center rounded-lg border border-gold text-sm font-semibold text-primary hover:bg-soft-gold/40"
        >
          {overview.isSubscribed ? 'Manage Plan' : 'Explore Plans'}
        </Link>
      ) : null}
    </Card>
  ) : null;

  const quickLinks = [
    hasPermission(perms, 'documents.view_own') || hasPermission(perms, 'documents.view_all')
      ? { icon: BarChart3, label: 'Usage & Activity Reports', href: '/app/reports' }
      : null,
    hasPermission(perms, 'templates.view')
      ? { icon: Layers, label: 'Shared Templates', href: '/app/templates' }
      : null,
    hasPermission(perms, 'team.view')
      ? { icon: Users, label: 'Manage Team', href: '/app/team' }
      : { icon: FileText, label: 'All Documents', href: '/app/documents' },
    canBill ? { icon: Receipt, label: 'Billing History', href: '/app/billing?tab=payments' } : null,
  ].filter(Boolean) as { icon: typeof FileText; label: string; href: string }[];

  const side = (
    <>
      {!isNew ? account : null}
      {credits}
      {!onboardingDone ? (
        <Card>
          <CardTitle icon={Rocket}>Get Started</CardTitle>
          <ul className="flex flex-col divide-y divide-border">
            {checklist.map((c) => (
              <li key={c.label}>
                <Link
                  href={c.href}
                  className="flex items-center gap-3 py-2.5 text-sm hover:text-primary"
                >
                  <span
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full border',
                      c.done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-400',
                    )}
                    aria-hidden
                  >
                    {c.done ? <Check className="size-3" /> : null}
                  </span>
                  <span className={cn('flex-1', c.done && 'text-slate-500 line-through')}>
                    {c.label}
                  </span>
                  <span className="sr-only">{c.done ? 'Done' : 'Not done'}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex items-center gap-3">
            <div
              className="h-2 flex-1 overflow-hidden rounded-full bg-cream"
              role="progressbar"
              aria-label="Getting started progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((doneCount / checklist.length) * 100)}
            >
              <div
                className="h-full bg-gold"
                style={{ width: `${(doneCount / checklist.length) * 100}%` }}
              />
            </div>
            <span className="text-xs text-slate-600">
              {Math.round((doneCount / checklist.length) * 100)}% Complete
            </span>
          </div>
        </Card>
      ) : null}
      {!isNew ? (
        <Card>
          <CardTitle icon={Link2}>Quick Links</CardTitle>
          <ul className="flex flex-col">
            {quickLinks.map((l) => (
              <li key={l.label}>
                <Link
                  href={l.href}
                  className="flex items-center gap-3 rounded-lg px-1 py-2 text-sm hover:bg-cream"
                >
                  <l.icon className="size-4 text-gold" aria-hidden />
                  <span className="flex-1 text-heading">{l.label}</span>
                  <span aria-hidden>→</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );

  const below = !docsRes.ok ? (
    <Card>
      <p role="alert" className="text-sm">
        Your documents could not be loaded right now.{' '}
        <Link href="/app" className="font-semibold text-primary underline">
          Try again
        </Link>
      </p>
    </Card>
  ) : isNew ? (
    <Card className="text-center">
      <EmptyArt />
      <h2 className="mt-4 font-display text-2xl text-heading">
        You Don&apos;t Have Any Documents Yet
      </h2>
      <p className="mx-auto mt-2 max-w-md text-sm">
        Upload a document, request a signature, or explore our document tools to get started.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        {canCreate ? (
          <Link
            href="/app/documents/new"
            className="inline-flex h-11 items-center rounded-lg border border-gold px-5 font-semibold text-primary hover:bg-soft-gold/40"
          >
            Request eSignature
          </Link>
        ) : null}
        <Link
          href="/app/tools"
          className="inline-flex h-11 items-center rounded-lg border border-gold px-5 font-semibold text-primary hover:bg-soft-gold/40"
        >
          Browse Tools
        </Link>
      </div>
    </Card>
  ) : (
    <Card className="p-0">
      <div className="px-5 pt-5">
        <CardTitle
          icon={FileText}
          action={<ArrowLink href="/app/documents">View All Documents</ArrowLink>}
        >
          Recent Documents
        </CardTitle>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-left text-sm">
          <thead className="bg-ivory/60 text-xs text-slate-600">
            <tr>
              <th scope="col" className="px-5 py-2 font-semibold">
                Name
              </th>
              <th scope="col" className="px-3 py-2 font-semibold">
                Service
              </th>
              <th scope="col" className="px-3 py-2 font-semibold">
                Status
              </th>
              <th scope="col" className="px-3 py-2 font-semibold">
                Last Updated
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {recent.map((d) => {
              const st = documentStatus(d.status, d.requestStatus);
              const f = info[d.id];
              const service = origins[d.id]
                ? (SERVICE[origins[d.id]!] ?? 'Document Tools')
                : d.requestStatus
                  ? 'eSignature'
                  : 'Upload';
              return (
                <tr key={d.id} className="hover:bg-ivory/50">
                  <td className="px-5 py-3">
                    <Link href={`/app/documents?doc=${d.id}`} className="flex items-center gap-3">
                      <span
                        className="flex h-9 w-8 items-center justify-center rounded bg-red-50 text-[10px] font-bold text-red-700"
                        aria-hidden
                      >
                        PDF
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-heading hover:underline">
                          {d.title}
                        </span>
                        <span className="block text-xs text-slate-500">
                          {f
                            ? `${fmtBytes(f.sizeBytes)} · ${f.pageCount} page${f.pageCount === 1 ? '' : 's'}`
                            : d.pageCount
                              ? `${d.pageCount} pages`
                              : ''}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-3 py-3">
                    <span className="rounded-md border border-border px-2 py-0.5 text-xs">
                      {service}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-xs font-semibold',
                        TONES[st.tone],
                      )}
                    >
                      {st.label}
                    </span>
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap text-slate-600">
                    {d.updatedAt.toLocaleString('en-US', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="font-display text-3xl text-heading sm:text-4xl">
          {isNew
            ? first
              ? `Welcome to Signature Tender, ${first}!`
              : 'Welcome to Signature Tender!'
            : first
              ? `Welcome back, ${first}!`
              : 'Welcome back!'}
        </h1>
        <p className="mt-1">
          {isNew
            ? "You're all set! Start by uploading a document, sending it for signature, or exploring our document tools."
            : 'Edit, prepare, sign, and manage your documents in one secure platform.'}
        </p>
      </header>
      <StartPanel
        isNew={isNew}
        heading={
          isNew
            ? "Let's Get Started With Your First Document"
            : 'Get Started With Your Next Document'
        }
        maxMb={maxMb}
        actions={actions}
        canCreate={canCreate}
        belowUpload={below}
        side={side}
      />
    </div>
  );
}

/** Empty-state artwork: laptop, upload cloud and file badges. Decorative; the real upload is above. */
function EmptyArt() {
  return (
    <svg viewBox="0 0 320 170" className="mx-auto h-36 w-auto" aria-hidden fill="none">
      <ellipse cx="160" cy="95" rx="140" ry="70" fill="#F6F0E7" />
      <rect x="95" y="45" width="130" height="85" rx="8" fill="#0D1B33" />
      <rect x="102" y="52" width="116" height="71" rx="3" fill="#FFFFFF" />
      <rect x="80" y="130" width="160" height="8" rx="4" fill="#C8CCD2" />
      <rect
        x="128"
        y="70"
        width="64"
        height="38"
        rx="5"
        stroke="#D8AF68"
        strokeDasharray="4 3"
        strokeWidth="1.5"
      />
      <path
        d="M150 95c-6 0-9-4-9-8s4-8 8-8c1-6 6-9 11-9s10 4 11 9c4 0 8 3 8 8s-4 8-9 8"
        stroke="#172D4D"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M160 100V84m0 0-5 5m5-5 5 5"
        stroke="#172D4D"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <g transform="rotate(-12 60 50)">
        <rect x="40" y="25" width="38" height="48" rx="4" fill="#FFFFFF" stroke="#E5E7EB" />
        <rect x="44" y="50" width="30" height="12" rx="2" fill="#DC2626" />
        <text
          x="59"
          y="59"
          fontSize="8"
          fontWeight="700"
          fill="#FFFFFF"
          textAnchor="middle"
          fontFamily="sans-serif"
        >
          PDF
        </text>
      </g>
      <g transform="rotate(10 255 40)">
        <rect x="236" y="15" width="38" height="48" rx="4" fill="#FFFFFF" stroke="#E5E7EB" />
        <rect x="240" y="40" width="30" height="12" rx="2" fill="#2563EB" />
        <text
          x="255"
          y="49"
          fontSize="8"
          fontWeight="700"
          fill="#FFFFFF"
          textAnchor="middle"
          fontFamily="sans-serif"
        >
          DOC
        </text>
      </g>
      <path d="M248 130c8-20 22-24 30-18-10 2-16 8-18 18" fill="#D8AF68" opacity=".6" />
    </svg>
  );
}
