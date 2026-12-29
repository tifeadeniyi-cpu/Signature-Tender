import 'server-only';
import { cache } from 'react';
import {
  hasPermission,
  isFeatureEnabled,
  TOOLS,
  toolAvailable,
  type MembershipContext,
  type ToolFlags,
} from '@st/core';
import { db } from './db';
import { env } from './env';
import type { NavChild } from '@/components/shell/nav';
import type { ProductGroup, ProductState } from '@/components/shell/products-launcher';
import type { SidebarPlan } from '@/components/shell/sidebar';

/** Redesigned app shell, dashboard and documents library (staging only). */
export const appV2Enabled = cache(async () =>
  isFeatureEnabled(db(), 'app_v2_enabled', env().APP_ENV).catch(() => false),
);

/** Document Tools submenu: only tools that work today, from the catalog and flags. */
export function toolNavChildren(flags: ToolFlags): NavChild[] {
  const order = [
    'edit',
    'merge',
    'split',
    'convert-to-pdf',
    'compress',
    'protect',
    'watermark',
    'redact',
    'ocr',
    'organize',
  ];
  return order
    .map((slug) => TOOLS.find((t) => t.slug === slug)!)
    .filter((t) => t && toolAvailable(t, flags))
    .map((t) => ({ label: t.name, href: `/app/tools/${t.slug}` }));
}

const toolState = (slug: string, flags: ToolFlags): ProductState => {
  const t = TOOLS.find((x) => x.slug === slug);
  return t && toolAvailable(t, flags) ? 'available' : 'soon';
};

/** All Products launcher, with an honest access state for every item. */
export function productGroups(
  membership: MembershipContext,
  flags: ToolFlags,
  studioOn: boolean,
): ProductGroup[] {
  const can = (p: string) => hasPermission(membership.permissions, p as never);
  const role = (p: string) =>
    can(p) ? undefined : 'Your role does not include this. Ask a workspace admin.';
  const tool = (slug: string, label: string, description: string) => ({
    label,
    description,
    href: `/app/tools/${slug}`,
    state: can('documents.create') ? toolState(slug, flags) : ('unavailable' as ProductState),
    note: can('documents.create') ? undefined : role('documents.create'),
  });
  return [
    {
      title: 'Signing',
      items: [
        {
          label: 'Request eSignature',
          description: 'Send a document to others to sign',
          href: '/app/documents/new',
          state: can('documents.create') ? 'credits' : 'unavailable',
          note: role('documents.create'),
        },
        {
          label: 'Sign Documents',
          description: 'Sign a document yourself',
          href: '/app/documents/new?self=1',
          state: can('documents.create') ? 'credits' : 'unavailable',
          note: role('documents.create'),
        },
        {
          label: 'Signature Studio',
          description: 'Design a custom signature',
          href: '/app/signature-studio',
          state: studioOn ? 'available' : 'soon',
        },
        {
          label: 'Templates',
          description: 'Reusable documents and fields',
          href: '/app/templates',
          state: can('templates.view') ? 'available' : 'unavailable',
          note: role('templates.view'),
        },
      ],
    },
    {
      title: 'PDF Tools',
      items: [
        tool('edit', 'Edit PDF', 'Text, images and annotations'),
        tool('merge', 'Merge PDF', 'Combine several PDFs'),
        tool('split', 'Split PDF', 'Separate pages into files'),
        tool('compress', 'Compress PDF', 'Make a PDF smaller'),
        tool('convert-to-pdf', 'Convert PDF', 'Word and images to and from PDF'),
        tool('fill', 'Fill PDF Forms', 'Complete form fields'),
        tool('protect', 'Protect PDF', 'Add a password'),
        tool('ocr', 'OCR & Scan', 'Make scans searchable'),
      ],
    },
    {
      title: 'Document Management',
      items: [
        {
          label: 'Documents',
          description: 'Your document library',
          href: '/app/documents',
          state: 'available',
        },
        {
          label: 'Recent Activity',
          description: 'Document Tools history',
          href: '/app/tools/activity',
          state: can('documents.create') ? 'available' : 'unavailable',
          note: role('documents.create'),
        },
        {
          label: 'Contacts',
          description: 'People you send to',
          href: '/app/contacts',
          state: can('contacts.view') ? 'available' : 'unavailable',
          note: role('contacts.view'),
        },
      ],
    },
    {
      title: 'Account & Business',
      items: [
        {
          label: 'Billing & Credits',
          description: 'Plans, credits and invoices',
          href: '/app/billing',
          state:
            can('billing.manage') || can('billing.view') || can('documents.create')
              ? 'available'
              : 'unavailable',
          note:
            can('billing.manage') || can('billing.view') || can('documents.create')
              ? undefined
              : role('billing.manage'),
        },
        {
          label: 'Team Management',
          description: 'Members and roles',
          href: '/app/team',
          state: can('team.view') ? 'available' : 'unavailable',
          note: role('team.view'),
        },
        {
          label: 'Settings',
          description: 'Workspace, profile and security',
          href: '/app/settings',
          state: 'available',
        },
        {
          label: 'Usage Reports',
          description: 'Activity and signing reports',
          href: '/app/reports',
          state:
            can('documents.view_all') || can('documents.view_own') ? 'available' : 'unavailable',
          note: role('documents.view_own'),
        },
        {
          label: 'Integrations',
          description: 'Connect your apps',
          href: '/app/integrations',
          state: 'available',
        },
        {
          label: 'API Docs',
          description: 'Build with the API',
          href: '/app/api-docs',
          state: 'available',
        },
      ],
    },
  ];
}

type Overview = {
  isSubscribed: boolean;
  complimentary: boolean;
  plan: { name: string } | null;
  account: { subscriptionStatus: string | null; currentPeriodEnd: Date | null } | null;
  plans: { code: string; isCustom: boolean; monthlyPriceCents: number | null }[];
};

/** Sidebar plan card from the real account. Null when there is nothing honest to say. */
export function sidebarPlan(o: Overview | null, canBill: boolean): SidebarPlan | null {
  if (!o) return null;
  if (o.complimentary)
    return {
      title: 'Complimentary',
      status: 'Active',
      body: 'Your workspace signs without credits.',
      href: '/app/billing',
      action: 'View Billing',
    };
  if (o.isSubscribed && o.plan)
    return {
      title: `${o.plan.name} Plan`,
      status:
        o.account?.subscriptionStatus === 'active' || o.account?.subscriptionStatus === 'trialing'
          ? 'Active'
          : undefined,
      body: o.account?.currentPeriodEnd
        ? `Renews ${o.account.currentPeriodEnd.toLocaleDateString('en-US', { dateStyle: 'medium' })}.`
        : 'Your plan is on file.',
      href: canBill ? '/app/billing?tab=plans' : '/app/billing',
      action: 'Manage Plan',
    };
  return canBill
    ? {
        title: 'Unlock More with a Plan',
        body: 'Get monthly requests, team collaboration and advanced features.',
        href: '/app/billing?tab=plans',
        action: 'View Plans',
      }
    : null;
}

export type StatusTone = 'neutral' | 'amber' | 'blue' | 'green' | 'red';

/** Customer-friendly status for a document from its latest signing request. */
export function documentStatus(
  docStatus: string,
  requestStatus: string | null,
): { label: string; tone: StatusTone } {
  switch (requestStatus) {
    case 'sent':
    case 'queued':
    case 'ready_to_dispatch':
      return { label: 'Awaiting Signature', tone: 'amber' };
    case 'in_progress':
    case 'awaiting_approval':
      return { label: 'In Progress', tone: 'blue' };
    case 'completed':
      return { label: 'Completed', tone: 'green' };
    case 'awaiting_payment':
    case 'payment_processing':
      return { label: 'Awaiting Payment', tone: 'amber' };
    case 'declined':
      return { label: 'Declined', tone: 'red' };
    case 'expired':
      return { label: 'Expired', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    case 'finalization_failed':
      return { label: 'Failed', tone: 'red' };
  }
  return docStatus === 'ready_to_send'
    ? { label: 'Ready to Send', tone: 'blue' }
    : { label: 'Draft', tone: 'neutral' };
}
