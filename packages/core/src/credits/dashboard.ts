import { getTaxSettings } from '../billing-tax';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  schema,
  withActor,
  withBillingSystem,
  type ActorContext,
  type Database,
  type Tx,
} from '@st/db';
import { AppError } from '../errors';
import {
  SERVICE_CATEGORY_LABEL,
  packageOptions,
  priceForCredits,
  rateHeadline,
  serviceCategory,
  serviceLabel,
  type CreditRate,
  type DocPool,
  type ServiceCategory,
} from './rates';
import {
  allocationWindow,
  billingAccess,
  docBalances,
  getCreditSettings,
  profileRow,
  rateForAccount,
  type AllocType,
  type BillingAccess,
} from './service';

/**
 * Read models for the Billing & Credits pages. Every number comes from the ledger, holds, payments
 * and invoices; nothing is estimated in the browser. Members without billing access see only
 * their own usage.
 */

const uuid = z.string().uuid();
const ACTIVE_SUB = ['active', 'trialing', 'past_due'];

export type UsagePeriod = 'this_month' | 'last_month' | '3m' | '6m' | '12m' | 'custom';
export const USAGE_PERIODS: { key: UsagePeriod; label: string }[] = [
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: '3m', label: 'Last 3 Months' },
  { key: '6m', label: 'Last 6 Months' },
  { key: '12m', label: 'Last 12 Months' },
  { key: 'custom', label: 'Custom Range' },
];

export function periodRange(
  period: UsagePeriod,
  custom?: { from?: string | null; to?: string | null },
  now = new Date(),
): { from: Date; to: Date } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const month = (k: number) => new Date(Date.UTC(y, m + k, 1));
  switch (period) {
    case 'last_month':
      return { from: month(-1), to: month(0) };
    case '3m':
      return { from: month(-2), to: month(1) };
    case '6m':
      return { from: month(-5), to: month(1) };
    case '12m':
      return { from: month(-11), to: month(1) };
    case 'custom': {
      const f = custom?.from ? new Date(`${custom.from}T00:00:00Z`) : month(0);
      const t = custom?.to ? new Date(`${custom.to}T00:00:00Z`) : now;
      const from = Number.isNaN(f.getTime()) ? month(0) : f;
      const toDay = Number.isNaN(t.getTime()) ? now : t;
      const to = new Date(toDay.getTime() + 86_400_000);
      return from < to ? { from, to } : { from: to, to: new Date(from.getTime() + 86_400_000) };
    }
    default:
      return { from: month(0), to: month(1) };
  }
}

export type AccountKind = 'individual' | 'organization';

export interface CreditTxn {
  id: string;
  at: Date;
  type:
    | 'credit_purchase'
    | 'credit_usage'
    | 'subscription_charge'
    | 'subscription_allowance'
    | 'refund'
    | 'credit_adjustment'
    | 'promotional_credit'
    | 'credit_expiration'
    | 'allocation_adjustment'
    | 'signing_purchase';
  description: string;
  userId: string | null;
  memberName: string | null;
  credits: number | null;
  amountMinor: number | null;
  currency: string | null;
  status: string;
  service: string | null;
  pool: string | null;
  receiptUrl: string | null;
  /** Ledger entry or payment id, for the detail view. */
  ref: string | null;
  referenceType: string | null;
  referenceId: string | null;
}

export const TXN_TYPE_LABEL: Record<CreditTxn['type'], string> = {
  credit_purchase: 'Credit Purchase',
  credit_usage: 'Credit Usage',
  subscription_charge: 'Subscription Charge',
  subscription_allowance: 'Subscription Allowance',
  refund: 'Refund',
  credit_adjustment: 'Credit Adjustment',
  promotional_credit: 'Promotional Credit',
  credit_expiration: 'Allowance Expired',
  allocation_adjustment: 'Allocation Adjustment',
  signing_purchase: 'Signing Credits Purchase',
};

export const txnFilters = z.object({
  type: z.string().max(40).nullish(),
  service: z.string().max(64).nullish(),
  member: z.string().max(120).nullish(),
  pool: z.enum(['purchased', 'subscription', 'promotional', 'legacy']).nullish(),
  status: z.string().max(30).nullish(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  page: z.number().int().min(1).max(1000).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
});
export type TxnFilters = z.input<typeof txnFilters>;

/**
 * One timeline of credit activity. A purchase appears once (its payment), never again as a ledger
 * line. Redemptions are grouped per operation and carry no money amount: spending prepaid credits
 * is not a new charge. Allocation changes carry no credits: they do not move credits.
 */
async function queryTxns(
  tx: Tx,
  workspaceId: string,
  finance: boolean,
  me: string,
  raw: TxnFilters,
): Promise<{ rows: CreditTxn[]; total: number }> {
  const f = txnFilters.parse(raw);
  const own = finance ? sql`true` : sql`user_id = ${me}`;
  const pay = finance ? sql`true` : sql`false`;
  const from = f.from ? sql`${f.from}::date` : sql`'-infinity'::timestamptz`;
  const to = f.to ? sql`(${f.to}::date + 1)` : sql`'infinity'::timestamptz`;
  const base = sql`
    with t as (
      select p.id::text as id, coalesce(p.paid_at, p.created_at) as at,
        case p.kind when 'document_credits' then 'credit_purchase' when 'subscription' then 'subscription_charge'
          else 'signing_purchase' end as type,
        p.description, p.created_by as user_id,
        case when p.kind = 'document_credits' then p.document_credits when p.kind = 'credits' then null else null end as credits,
        p.amount_cents as amount, upper(p.currency) as currency, p.status::text as status,
        null::text as service, case when p.kind = 'document_credits' then 'purchased' else null end as pool,
        i.hosted_url as receipt, null::text as reference_type, null::text as reference_id
      from payments p left join invoices i on i.stripe_invoice_id = p.stripe_invoice_id
      where ${pay} and p.workspace_id = ${workspaceId}::uuid and p.kind in ('document_credits', 'subscription', 'credits')
        and p.status <> 'pending'
      union all
      select coalesce(l.hold_id::text, l.id::text), max(l.created_at),
        case max(l.entry_type)
          when 'redemption' then 'credit_usage' when 'subscription_grant' then 'subscription_allowance'
          when 'refund_adjustment' then 'refund' when 'expiration' then 'credit_expiration'
          when 'correction' then 'credit_adjustment' else 'promotional_credit' end,
        coalesce(max(l.note), max(l.service), ''), max(l.user_id), sum(l.delta)::int, null::int, null::text, 'completed',
        max(l.service), string_agg(distinct l.pool::text, ', '), null::text,
        max(l.reference_type), max(l.reference_id)
      from document_credit_ledger l
      where l.workspace_id = ${workspaceId}::uuid and l.entry_type <> 'purchase' and ${own}
      group by coalesce(l.hold_id::text, l.id::text)
      union all
      select e.id::text, e.created_at, 'allocation_adjustment',
        e.action || ': ' || coalesce(e.before->>'type', 'default') || coalesce(' ' || (e.before->>'limit'), '')
          || ' → ' || coalesce(e.after->>'type', 'default') || coalesce(' ' || (e.after->>'limit'), ''),
        e.user_id, null::int, null::int, null::text, 'completed', null::text, null::text, null::text, null::text, null::text
      from credit_allocation_events e where ${pay} and e.workspace_id = ${workspaceId}::uuid
    )
    select t.*, u.name as member_name from t left join "user" u on u.id = t.user_id
    where t.at >= ${from} and t.at < ${to}
      ${f.type ? sql`and t.type = ${f.type}` : sql``}
      ${f.service ? sql`and t.service = ${f.service}` : sql``}
      ${f.member ? sql`and t.user_id = ${f.member}` : sql``}
      ${f.pool ? sql`and t.pool like ${'%' + f.pool + '%'}` : sql``}
      ${f.status ? sql`and t.status = ${f.status}` : sql``}`;
  const rows = (await tx.execute(sql`
    select * from (${base}) x order by at desc, id desc
    limit ${f.pageSize} offset ${(f.page - 1) * f.pageSize}`)) as unknown as Record<
    string,
    unknown
  >[];
  const [{ n } = { n: 0 }] = (await tx.execute(
    sql`select count(*)::int as n from (${base}) x`,
  )) as unknown as { n: number }[];
  return {
    total: n,
    rows: rows.map((r) => ({
      id: String(r.id),
      at: new Date(r.at as string),
      type: r.type as CreditTxn['type'],
      description: String(r.description ?? ''),
      userId: (r.user_id as string) ?? null,
      memberName: (r.member_name as string) ?? null,
      credits: r.credits === null || r.credits === undefined ? null : Number(r.credits),
      amountMinor: r.amount === null || r.amount === undefined ? null : Number(r.amount),
      currency: (r.currency as string) ?? null,
      status: String(r.status),
      service: (r.service as string) ?? null,
      pool: (r.pool as string) ?? null,
      receiptUrl: (r.receipt as string) ?? null,
      ref: String(r.id),
      referenceType: (r.reference_type as string) ?? null,
      referenceId: (r.reference_id as string) ?? null,
    })),
  };
}

async function readAccess(db: Database, actor: ActorContext, workspaceId: string) {
  if (!uuid.safeParse(workspaceId).success) throw new AppError('not_found', 'Workspace not found');
  const access = await withActor(db, actor, (tx) => billingAccess(tx, workspaceId));
  if (!access.finance && !access.spend)
    throw new AppError('forbidden', 'Your role does not include billing access.');
  return access;
}

export async function listCreditTransactions(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  filters: TxnFilters = {},
) {
  const access = await readAccess(db, actor, workspaceId);
  const settings = await getCreditSettings(db);
  const r = await withBillingSystem(db, (tx) =>
    queryTxns(tx, workspaceId, access.finance, actor.userId, filters),
  );
  return {
    ...r,
    rows: r.rows.map((t) => ({
      ...t,
      description: t.type === 'credit_usage' ? serviceLabel(settings, t.service) : t.description,
    })),
  };
}

export interface MemberUsageRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  allocType: AllocType;
  isDefault: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
  pct: number | null;
  periodStart: Date;
  operations: number;
  lastActivity: Date | null;
  usedTotal: number;
}

async function memberRows(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  memberDefault: 'shared' | 'none',
): Promise<MemberUsageRow[]> {
  const members = await withActor(db, actor, (tx) =>
    tx
      .select({
        userId: schema.workspaceMemberships.userId,
        status: schema.workspaceMemberships.status,
        name: schema.user.name,
        email: schema.user.email,
        role: schema.roles.name,
      })
      .from(schema.workspaceMemberships)
      .innerJoin(schema.user, eq(schema.user.id, schema.workspaceMemberships.userId))
      .innerJoin(schema.roles, eq(schema.roles.id, schema.workspaceMemberships.roleId))
      .where(eq(schema.workspaceMemberships.workspaceId, workspaceId))
      .orderBy(asc(schema.user.name)),
  );
  return withBillingSystem(db, async (tx) => {
    const allocs = await tx
      .select()
      .from(schema.creditAllocations)
      .where(eq(schema.creditAllocations.workspaceId, workspaceId));
    const stats = (await tx.execute(sql`
      select user_id, count(*) filter (where status = 'consumed')::int as ops,
        coalesce(sum(amount) filter (where status = 'consumed'), 0)::int as total,
        max(created_at) as last
      from document_credit_holds where workspace_id = ${workspaceId}::uuid group by user_id`)) as unknown as {
      user_id: string;
      ops: number;
      total: number;
      last: string | null;
    }[];
    const out: MemberUsageRow[] = [];
    for (const m of members) {
      const a = allocs.find((x) => x.userId === m.userId);
      const type = (a?.allocType ?? memberDefault) as AllocType;
      const periodStart = a?.periodStart ?? new Date(0);
      const [u] = (await tx.execute(sql`
        select coalesce(sum(amount), 0)::int as n from document_credit_holds
        where workspace_id = ${workspaceId}::uuid and user_id = ${m.userId}
          and status in ('reserved', 'consumed')
          and created_at >= ${allocationWindow(type, periodStart).toISOString()}::timestamptz`)) as unknown as {
        n: number;
      }[];
      const used = u?.n ?? 0;
      const limit = a?.limitCredits ?? null;
      const st = stats.find((s) => s.user_id === m.userId);
      out.push({
        userId: m.userId,
        name: m.name,
        email: m.email,
        role: m.role,
        status: m.status,
        allocType: type,
        isDefault: !a,
        limit,
        used,
        remaining: limit === null ? null : Math.max(0, limit - used),
        pct: limit ? Math.min(100, Math.round((used / limit) * 100)) : null,
        periodStart,
        operations: st?.ops ?? 0,
        lastActivity: st?.last ? new Date(st.last) : null,
        usedTotal: st?.total ?? 0,
      });
    }
    return out;
  });
}

export interface CreditDashboard {
  kind: AccountKind;
  workspace: { id: string; name: string };
  access: BillingAccess;
  rate: CreditRate & {
    headline: string;
    examples: { credits: number; amountMinor: number }[];
    options: { credits: number; amountMinor: number }[];
    taxAtCheckout: boolean;
  };
  usdRate: CreditRate;
  /** Credits owed after a disputed payment; credit services are paused while above zero. */
  owed: number;
  localUnavailable: boolean;
  billingCountry: string | null;
  balance: {
    available: number;
    reserved: number;
    pools: Record<DocPool, number>;
    signingCredits: number;
  };
  plan: {
    code: string;
    name: string;
    subscribed: boolean;
    status: string | null;
    amountMinor: number | null;
    currency: string;
    interval: string;
    renewsAt: Date | null;
    cancelAtPeriodEnd: boolean;
    includedCredits: number;
    seats: number;
  };
  allowance: { granted: number; used: number; remaining: number; periodEnd: Date } | null;
  usage: {
    period: UsagePeriod;
    from: Date;
    to: Date;
    used: number;
    /** Which pool the donut describes. */
    donut: {
      pool: 'subscription' | 'purchased';
      label: string;
      used: number;
      remaining: number;
      total: number;
      pct: number;
    };
    byCategory: { key: ServiceCategory; label: string; credits: number; pct: number }[];
  };
  trend: { month: string; credits: number }[];
  glance: {
    documentsSent: number;
    completed: number;
    creditsUsed: number;
    previous: { documentsSent: number; completed: number; creditsUsed: number } | null;
  } | null;
  allocation: {
    mode: 'caps' | 'reserved';
    memberDefault: 'shared' | 'none';
    assigned: number;
    unallocated: number;
    usedThisPeriod: number;
    members: MemberUsageRow[];
  } | null;
  recent: CreditTxn[];
  hasPaymentMethod: boolean;
  card: { brand: string | null; last4: string | null; savedAt: Date | null } | null;
}

export async function getCreditDashboard(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  opts: {
    period?: UsagePeriod;
    from?: string | null;
    to?: string | null;
    trendMonths?: number;
  } = {},
): Promise<CreditDashboard> {
  const access = await readAccess(db, actor, workspaceId);
  const settings = await getCreditSettings(db);
  const period = opts.period ?? 'this_month';
  const range = periodRange(period, { from: opts.from, to: opts.to });

  const base = await withActor(db, actor, async (tx) => {
    const [ws] = await tx
      .select({ id: schema.workspaces.id, name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId));
    const [{ n: memberCount } = { n: 1 }] = (await tx.execute(sql`
      select count(*)::int as n from workspace_memberships
      where workspace_id = ${workspaceId}::uuid and status = 'active' and member_type = 'internal'`)) as unknown as {
      n: number;
    }[];
    return { ws, memberCount };
  });

  const data = await withBillingSystem(db, async (tx) => {
    const profile = await profileRow(tx, workspaceId);
    const [acct] = await tx
      .select()
      .from(schema.billingAccounts)
      .where(eq(schema.billingAccounts.workspaceId, workspaceId));
    const { rate, usd, localUnavailable } = await rateForAccount(tx, acct?.billingCountry ?? null);
    const b = await docBalances(tx, workspaceId);
    const [signing] = (await tx.execute(sql`
      select coalesce(sum(delta), 0)::int as n from credit_ledger where workspace_id = ${workspaceId}::uuid`)) as unknown as {
      n: number;
    }[];
    const subscribed = Boolean(
      acct?.stripeSubscriptionId && ACTIVE_SUB.includes(acct.subscriptionStatus ?? ''),
    );
    const planCode = subscribed ? acct!.planCode : 'payg';
    const [planRow] = await tx
      .select()
      .from(schema.subscriptionPlans)
      .where(eq(schema.subscriptionPlans.code, planCode));
    const [lastSubPay] = subscribed
      ? await tx
          .select({ amount: schema.payments.amountCents, currency: schema.payments.currency })
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.workspaceId, workspaceId),
              eq(schema.payments.kind, 'subscription'),
              eq(schema.payments.status, 'paid'),
            ),
          )
          .orderBy(sql`${schema.payments.createdAt} desc`)
          .limit(1)
      : [];

    // Usage in the period. Members without billing access count only their own operations.
    const mine = access.finance ? sql`true` : sql`user_id = ${actor.userId}`;
    const byService = (await tx.execute(sql`
      select service, -sum(delta)::int as n from document_credit_ledger
      where workspace_id = ${workspaceId}::uuid and entry_type = 'redemption' and ${mine}
        and created_at >= ${range.from.toISOString()}::timestamptz and created_at < ${range.to.toISOString()}::timestamptz
      group by service`)) as unknown as { service: string | null; n: number }[];
    const used = byService.reduce((s, r) => s + r.n, 0);
    const cats = new Map<ServiceCategory, number>();
    for (const r of byService) {
      const c = serviceCategory(settings, r.service);
      cats.set(c, (cats.get(c) ?? 0) + r.n);
    }
    const byCategory = [...cats.entries()]
      .filter(([, n]) => n > 0)
      .map(([key, credits]) => ({
        key,
        label: SERVICE_CATEGORY_LABEL[key],
        credits,
        pct: used ? Math.round((credits / used) * 100) : 0,
      }))
      .sort((a, z) => z.credits - a.credits);

    // Current allowance utilisation (only when a grant for an active period exists).
    let allowance: CreditDashboard['allowance'] = null;
    if (b.subscriptionPeriodEnd) {
      const end = b.subscriptionPeriodEnd.toISOString();
      const [g] = (await tx.execute(sql`
        with g as (
          select min(seq) as s, coalesce(sum(delta), 0)::int as granted from document_credit_ledger
          where workspace_id = ${workspaceId}::uuid and pool = 'subscription'
            and entry_type = 'subscription_grant' and period_end = ${end}::timestamptz)
        select g.granted, coalesce((select -sum(delta) from document_credit_ledger
          where workspace_id = ${workspaceId}::uuid and pool = 'subscription'
            and entry_type = 'redemption' and seq > g.s), 0)::int as used from g`)) as unknown as {
        granted: number;
        used: number;
      }[];
      if (g && g.granted > 0)
        allowance = {
          granted: g.granted,
          used: g.used + b.reserved.subscription,
          remaining: b.available.subscription,
          periodEnd: b.subscriptionPeriodEnd,
        };
    }
    const donut = allowance
      ? {
          pool: 'subscription' as const,
          label: 'Monthly allowance this billing period',
          used: allowance.used,
          remaining: allowance.remaining,
          total: allowance.granted,
          pct: allowance.granted ? Math.round((allowance.used / allowance.granted) * 100) : 0,
        }
      : {
          pool: 'purchased' as const,
          label: 'Credits used in this period and credits remaining now',
          used,
          remaining: b.totalAvailable,
          total: used + b.totalAvailable,
          pct: used + b.totalAvailable ? Math.round((used / (used + b.totalAvailable)) * 100) : 0,
        };

    const months = opts.trendMonths ?? 6;
    const trendRows = (await tx.execute(sql`
      select to_char(date_trunc('month', created_at at time zone 'UTC'), 'YYYY-MM') as m, -sum(delta)::int as n
      from document_credit_ledger where workspace_id = ${workspaceId}::uuid and entry_type = 'redemption' and ${mine}
        and created_at >= date_trunc('month', now() at time zone 'UTC') - make_interval(months => ${months - 1})
      group by 1`)) as unknown as { m: string; n: number }[];
    const now = new Date();
    const trend = Array.from({ length: months }, (_, i) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1 - i), 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      return { month: key, credits: trendRows.find((r) => r.m === key)?.n ?? 0 };
    });

    const recent = await queryTxns(tx, workspaceId, access.finance, actor.userId, {
      pageSize: 6,
    });
    return {
      profile,
      acct,
      rate,
      usd,
      localUnavailable,
      b,
      signing: signing?.n ?? 0,
      subscribed,
      planRow,
      lastSubPay,
      used,
      byCategory,
      allowance,
      donut,
      trend,
      recent: recent.rows,
    };
  });

  const kind: AccountKind =
    (data.profile?.accountType as AccountKind | null) ??
    (base.memberCount > 1 ? 'organization' : 'individual');

  let glance: CreditDashboard['glance'] = null;
  if (kind === 'organization' && access.finance) {
    const thisMonth = periodRange('this_month');
    const prevMonth = periodRange('last_month');
    const counts = async (r: { from: Date; to: Date }) =>
      withActor(db, actor, async (tx) => {
        const [c] = (await tx.execute(
          sql`select * from st_workspace_send_counts(${workspaceId}::uuid, ${r.from.toISOString()}::timestamptz, ${r.to.toISOString()}::timestamptz)`,
        )) as unknown as { sent: number; completed: number }[];
        return c ?? { sent: 0, completed: 0 };
      });
    const credits = async (r: { from: Date; to: Date }) =>
      withBillingSystem(db, async (tx) => {
        const [c] = (await tx.execute(sql`
          select coalesce(-sum(delta), 0)::int as n from document_credit_ledger
          where workspace_id = ${workspaceId}::uuid and entry_type = 'redemption'
            and created_at >= ${r.from.toISOString()}::timestamptz and created_at < ${r.to.toISOString()}::timestamptz`)) as unknown as {
          n: number;
        }[];
        return c?.n ?? 0;
      });
    const [cur, prev, cu, pu] = await Promise.all([
      counts(thisMonth),
      counts(prevMonth),
      credits(thisMonth),
      credits(prevMonth),
    ]);
    const hasPrev = prev.sent + prev.completed + pu > 0;
    glance = {
      documentsSent: cur.sent,
      completed: cur.completed,
      creditsUsed: cu,
      previous: hasPrev
        ? { documentsSent: prev.sent, completed: prev.completed, creditsUsed: pu }
        : null,
    };
  }

  let allocation: CreditDashboard['allocation'] = null;
  if (kind === 'organization' && access.finance) {
    const memberDefault = (data.profile?.memberDefault as 'shared' | 'none') ?? 'shared';
    const members = (await memberRows(db, actor, workspaceId, memberDefault)).filter(
      (m) => m.status === 'active',
    );
    const assigned = members.reduce((s, m) => s + (m.remaining ?? 0), 0);
    allocation = {
      mode: (data.profile?.allocationMode as 'caps' | 'reserved') ?? 'caps',
      memberDefault,
      assigned,
      unallocated: Math.max(0, data.b.totalAvailable - assigned),
      usedThisPeriod: members.reduce((s, m) => s + m.used, 0),
      members,
    };
  }

  const settingsAllowance = settings.planAllowances[data.planRow?.code ?? 'payg'] ?? 0;
  const examples = [10, 100, 1000].map((credits) => ({
    credits,
    amountMinor: priceForCredits(data.rate, credits),
  }));
  return {
    kind,
    workspace: { id: workspaceId, name: base.ws?.name ?? '' },
    access,
    rate: {
      ...data.rate,
      headline: rateHeadline(data.rate),
      examples,
      options: packageOptions(data.rate),
      taxAtCheckout: (await getTaxSettings(db)).enabled,
    },
    usdRate: data.usd,
    /** Credits owed after a disputed payment; credit services are paused while above zero. */
    owed: data.b.owed,
    localUnavailable: data.localUnavailable,
    billingCountry: data.acct?.billingCountry ?? null,
    balance: {
      available: data.b.totalAvailable,
      reserved: data.b.totalReserved,
      pools: data.b.available,
      signingCredits: data.signing,
    },
    plan: {
      code: data.planRow?.code ?? 'payg',
      name: data.subscribed ? (data.planRow?.name ?? data.acct!.planCode) : 'Pay Per Use',
      subscribed: data.subscribed,
      status: data.subscribed ? (data.acct?.subscriptionStatus ?? null) : null,
      amountMinor: data.subscribed
        ? (data.lastSubPay?.amount ?? data.planRow?.monthlyPriceCents ?? null)
        : null,
      currency: (data.lastSubPay?.currency ?? data.planRow?.currency ?? 'USD').toUpperCase(),
      interval: 'Monthly',
      renewsAt: data.subscribed ? (data.acct?.currentPeriodEnd ?? null) : null,
      cancelAtPeriodEnd: Boolean(data.acct?.cancelAtPeriodEnd),
      includedCredits: data.subscribed ? (data.allowance?.granted ?? settingsAllowance) : 0,
      seats: base.memberCount,
    },
    allowance: data.allowance,
    usage: {
      period,
      from: range.from,
      to: range.to,
      used: data.used,
      donut: data.donut,
      byCategory: data.byCategory,
    },
    trend: data.trend,
    glance,
    allocation,
    recent: data.recent.map((t) => ({
      ...t,
      description: t.type === 'credit_usage' ? serviceLabel(settings, t.service) : t.description,
    })),
    hasPaymentMethod: Boolean(data.acct?.cardLast4),
    card:
      access.finance && data.acct?.cardLast4
        ? {
            brand: data.acct.cardBrand,
            last4: data.acct.cardLast4,
            savedAt: data.acct.cardSavedAt,
          }
        : null,
  };
}

/** Members with their allocations and usage, for billing readers of an organization. */
export async function listMemberUsage(db: Database, actor: ActorContext, workspaceId: string) {
  const access = await readAccess(db, actor, workspaceId);
  if (!access.finance)
    throw new AppError(
      'forbidden',
      'Only billing administrators and finance viewers see member usage.',
    );
  const profile = await withBillingSystem(db, (tx) => profileRow(tx, workspaceId));
  return memberRows(
    db,
    actor,
    workspaceId,
    (profile?.memberDefault as 'shared' | 'none') ?? 'shared',
  );
}

/** One member's usage by service and month, without any document content. */
export async function getMemberUsageDetail(
  db: Database,
  actor: ActorContext,
  workspaceId: string,
  userId: string,
) {
  const access = await readAccess(db, actor, workspaceId);
  if (!access.finance && userId !== actor.userId)
    throw new AppError('forbidden', 'You can only see your own usage.');
  const settings = await getCreditSettings(db);
  return withBillingSystem(db, async (tx) => {
    const byService = (await tx.execute(sql`
      select service, -sum(delta)::int as n, count(distinct hold_id)::int as ops from document_credit_ledger
      where workspace_id = ${workspaceId}::uuid and user_id = ${userId} and entry_type = 'redemption'
      group by service order by 2 desc`)) as unknown as {
      service: string | null;
      n: number;
      ops: number;
    }[];
    const monthly = (await tx.execute(sql`
      select to_char(date_trunc('month', created_at at time zone 'UTC'), 'YYYY-MM') as m, -sum(delta)::int as n
      from document_credit_ledger where workspace_id = ${workspaceId}::uuid and user_id = ${userId}
        and entry_type = 'redemption' and created_at >= now() - interval '12 months'
      group by 1 order by 1`)) as unknown as { m: string; n: number }[];
    const events = access.finance
      ? await tx
          .select()
          .from(schema.creditAllocationEvents)
          .where(
            and(
              eq(schema.creditAllocationEvents.workspaceId, workspaceId),
              eq(schema.creditAllocationEvents.userId, userId),
            ),
          )
          .orderBy(sql`${schema.creditAllocationEvents.createdAt} desc`)
          .limit(20)
      : [];
    return {
      byService: byService.map((r) => ({ ...r, label: serviceLabel(settings, r.service) })),
      monthly,
      events,
    };
  });
}

/** Invoices for billing readers (Stripe's own records; none are made for credit redemptions). */
export async function listInvoices(db: Database, actor: ActorContext, workspaceId: string) {
  const access = await readAccess(db, actor, workspaceId);
  if (!access.finance) throw new AppError('forbidden', 'Invoices are for billing administrators.');
  return withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.invoices)
      .where(eq(schema.invoices.workspaceId, workspaceId))
      .orderBy(sql`${schema.invoices.issuedAt} desc nulls last`)
      .limit(100),
  );
}
