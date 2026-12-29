import Link from 'next/link';
import { CreditCard } from 'lucide-react';
import {
  AppError,
  formatMoney,
  getBillingOverview,
  getBillingProfile,
  getCreditDashboard,
  getMemberUsageDetail,
  isFeatureEnabled,
  listCreditTransactions,
  listRefundableCreditPurchases,
  listInvoices,
  listMemberUsage,
  type CreditDashboard,
  type UsagePeriod,
} from '@st/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { requireWorkspace } from '@/lib/session';
import { paymentsAvailable } from '@/lib/billing';
import { stripeLiveMode } from '@/lib/stripe';
import { PageHeader } from '@/components/ui/page-header';
import { Alert, Badge } from '@/components/ui/feedback';
import { SaveCardButton } from '@/components/billing/save-card-button';
import {
  BillingTabs,
  CreditsAllocationTab,
  day,
  INDIVIDUAL_TABS,
  IndividualOverview,
  InvoicesTable,
  MEMBER_TABS,
  MembersTable,
  ORG_TABS,
  OrganizationOverview,
  Pager,
  TransactionsTable,
  TxnFilterForm,
  UsageReportsTab,
  buyRate,
} from '@/components/billing-v2/billing-v2';
import { BuyCreditsButton } from '@/components/billing-v2/buy-credits';
import { BillingSettingsForm } from '@/components/billing-v2/settings-form';
import { ActionButton } from './billing-buttons';
import {
  changePlanAction,
  openPortalAction,
  requestCreditRefundAction,
  subscribeAction,
} from './actions';

type SP = {
  tab?: string;
  period?: string;
  from?: string;
  to?: string;
  type?: string;
  pool?: string;
  member?: string;
  page?: string;
  checkout?: string;
  card?: string;
};

const PERIODS: UsagePeriod[] = ['this_month', 'last_month', '3m', '6m', '12m', 'custom'];
const fmt = (n: number) => n.toLocaleString('en-US');

/** Billing & Credits redesign (staging): individual and organization layouts on one ledger. */
export async function BillingV2Page({ sp }: { sp: SP }) {
  const { user, membership } = await requireWorkspace();
  const actor = { userId: user.id };
  const ws = membership.workspace.id;
  const period = (
    PERIODS.includes(sp.period as UsagePeriod) ? sp.period : 'this_month'
  ) as UsagePeriod;

  let d: CreditDashboard;
  try {
    d = await getCreditDashboard(db(), actor, ws, {
      period,
      from: sp.from,
      to: sp.to,
      trendMonths: sp.tab === 'usage' ? 12 : 6,
    });
  } catch (err) {
    if (err instanceof AppError && err.code === 'forbidden')
      return (
        <div className="mx-auto max-w-3xl">
          <PageHeader title="Billing & Credits" icon={<CreditCard className="size-8" />} />
          <Alert tone="info">
            Your role does not include billing or credit use in this workspace. Ask an owner or
            admin.
          </Alert>
        </div>
      );
    throw err;
  }

  const org = d.kind === 'organization';
  const tabs = !d.access.finance ? MEMBER_TABS : org ? ORG_TABS : INDIVIDUAL_TABS;
  const tab = tabs.find((t) => t.id === sp.tab)?.id ?? 'overview';
  const [paymentsOn, checkoutOn] = await Promise.all([
    paymentsAvailable(),
    isFeatureEnabled(db(), 'document_tools_checkout_enabled', env().APP_ENV).catch(() => false),
  ]);
  const canBuy = d.access.manage && paymentsOn && checkoutOn;
  const buyDisabledReason = !d.access.manage
    ? 'Only billing administrators can buy credits.'
    : !paymentsOn || !checkoutOn
      ? 'Online payments are not switched on here yet. No charge can be made.'
      : undefined;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Billing & Credits"
        description={
          org
            ? 'Manage your subscription, credits, team allocation, and transaction history for your organization.'
            : 'Manage your subscription, credits, purchases, and billing history.'
        }
        actions={
          tab !== 'overview' && d.access.manage ? (
            <BuyCreditsButton
              rate={buyRate(d)}
              custom={org}
              accountName={d.workspace.name}
              available={d.balance.available}
              disabled={!canBuy}
              label="Buy Credits"
            />
          ) : null
        }
      />
      {d.owed > 0 ? (
        <Alert tone="warning" className="mb-4">
          A payment for credits was disputed after {d.owed.toLocaleString('en-US')} of its credits
          were used. Credit services are paused until those credits are paid back; your next credit
          purchase settles this first.
        </Alert>
      ) : null}
      {sp.checkout === 'cancelled' ? (
        <Alert tone="info" className="mb-4">
          Checkout was cancelled. Nothing was charged.
        </Alert>
      ) : null}
      {sp.card === 'saved' ? (
        <Alert tone="success" className="mb-4">
          Card saved. It appears here as soon as Stripe confirms it.
        </Alert>
      ) : null}
      {paymentsOn && !stripeLiveMode() ? (
        <Alert tone="warning" className="mb-4">
          Stripe test mode. No real money moves. Use test card 4242 4242 4242 4242 with any future
          date and any CVC.
        </Alert>
      ) : null}
      {!d.access.finance && org ? (
        <Alert tone="info" className="mb-4">
          You see your own credit usage. Organization invoices, payment methods and purchases are
          for billing administrators.
        </Alert>
      ) : null}
      <BillingTabs tabs={tabs} active={tab} />
      {await renderTab()}
      <p className="mt-8 text-center text-xs text-slate-text">
        Signing plans and per-request prices are still available in the{' '}
        <Link href="/app/billing?classic=1" className="underline">
          classic billing view
        </Link>
        .
      </p>
    </div>
  );

  async function renderTab() {
    switch (tab) {
      case 'overview':
        return org ? (
          <OrganizationOverview d={d} canBuy={canBuy} buyDisabledReason={buyDisabledReason} />
        ) : (
          <IndividualOverview d={d} canBuy={canBuy} buyDisabledReason={buyDisabledReason} />
        );
      case 'history':
      case 'transactions':
        return transactions();
      case 'credits':
        return d.allocation ? <CreditsAllocationTab d={d} /> : null;
      case 'usage':
        return <UsageReportsTab d={d} />;
      case 'members':
        return members();
      case 'plan':
        return plan();
      case 'invoices':
        return <InvoicesTable invoices={await listInvoices(db(), actor, ws)} />;
      case 'payment-methods':
        return paymentMethods();
      case 'settings':
        return settings();
    }
    return null;
  }

  async function transactions() {
    const page = Math.max(1, Number(sp.page) || 1);
    const filters = {
      type: sp.type || null,
      pool: (['purchased', 'subscription', 'promotional', 'legacy'].includes(sp.pool ?? '')
        ? sp.pool
        : null) as 'purchased' | null,
      member: d.access.finance ? sp.member || null : null,
      from: /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? '') ? sp.from! : null,
      to: /^\d{4}-\d{2}-\d{2}$/.test(sp.to ?? '') ? sp.to! : null,
      page,
      pageSize: 25,
    };
    const r = await listCreditTransactions(db(), actor, ws, filters);
    const query = ['type', 'pool', 'member', 'from', 'to']
      .filter((k) => sp[k as keyof SP])
      .map((k) => `&${k}=${encodeURIComponent(sp[k as keyof SP]!)}`)
      .join('');
    const refundable = d.access.manage
      ? (await listRefundableCreditPurchases(db(), actor, ws).catch(() => [])).filter(
          (x) => x.refundableCredits > 0,
        )
      : [];
    return (
      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        {refundable.length ? (
          <div className="mb-5 rounded-xl border border-border bg-ivory p-4" data-testid="refunds">
            <h2 className="font-semibold text-heading">Refund unused credits</h2>
            <p className="mt-1 text-xs text-slate-text">
              Unused purchased credits can be refunded within 14 days of purchase, at the price you
              paid. Used, plan and promotional credits are not refundable.
            </p>
            <ul className="mt-3 flex flex-col gap-3">
              {refundable.map((x) => (
                <li
                  key={x.paymentId}
                  className="flex flex-wrap items-center justify-between gap-3 text-sm"
                >
                  <span>
                    {day(x.paidAt)} purchase of {x.credits.toLocaleString('en-US')} credits:{' '}
                    <strong>{x.refundableCredits.toLocaleString('en-US')} unused</strong> ·{' '}
                    {formatMoney(x.refundableMinor, x.currency)} refundable until{' '}
                    {day(x.refundUntil)}
                  </span>
                  <ActionButton
                    action={requestCreditRefundAction.bind(null, x.paymentId)}
                    label={`Refund ${formatMoney(x.refundableMinor, x.currency)}`}
                    variant="secondary"
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <TxnFilterForm
          tab={tab}
          values={sp}
          members={
            org && d.access.finance
              ? d.allocation?.members.map((m) => ({ userId: m.userId, name: m.name }))
              : undefined
          }
        />
        <TransactionsTable
          rows={r.rows}
          showMember={org && d.access.finance}
          empty="No credit activity matches these filters."
        />
        <Pager tab={tab} page={page} total={r.total} pageSize={25} query={query} />
        <p className="mt-4 text-xs text-slate-text">
          A credit purchase is listed once, with its payment. Using credits is not a new charge, so
          usage shows credits but no amount. Allocation changes move no credits.
        </p>
      </section>
    );
  }

  async function members() {
    const rows = await listMemberUsage(db(), actor, ws);
    const detail = sp.member ? rows.find((m) => m.userId === sp.member) : null;
    const info = detail ? await getMemberUsageDetail(db(), actor, ws, detail.userId) : null;
    return (
      <div className="flex flex-col gap-5">
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
          <MembersTable members={rows} detailed />
          <p className="mt-3 text-xs text-slate-text">
            Usage shows services and credit amounts only. Billing access never opens anyone&apos;s
            documents or signatures.
          </p>
        </section>
        {detail && info ? (
          <section
            className="rounded-2xl border border-border bg-white p-5 shadow-card"
            aria-labelledby="member-detail"
          >
            <h2 id="member-detail" className="font-display text-xl text-heading">
              {detail.name}
            </h2>
            <div className="mt-3 grid gap-5 md:grid-cols-3">
              <div>
                <h3 className="text-sm font-semibold">Usage by service</h3>
                <ul className="mt-2 text-sm">
                  {info.byService.length ? (
                    info.byService.map((s) => (
                      <li
                        key={s.service ?? 'other'}
                        className="flex justify-between border-t border-border py-1"
                      >
                        <span>{s.label}</span>
                        <span className="tabular-nums">
                          {fmt(s.n)} · {s.ops} ops
                        </span>
                      </li>
                    ))
                  ) : (
                    <li className="text-slate-text">No credit usage recorded.</li>
                  )}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold">Monthly trend</h3>
                <ul className="mt-2 text-sm">
                  {info.monthly.map((m) => (
                    <li key={m.m} className="flex justify-between border-t border-border py-1">
                      <span>{m.m}</span>
                      <span className="tabular-nums">{fmt(m.n)}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold">Allocation changes</h3>
                <ul className="mt-2 text-sm">
                  {info.events.map((e) => (
                    <li key={e.id} className="border-t border-border py-1">
                      {day(e.createdAt)}: {e.action}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <Link
              href={`/app/billing?tab=transactions&member=${encodeURIComponent(detail.userId)}`}
              className="mt-3 inline-block text-sm text-primary underline"
            >
              View this member&apos;s transactions
            </Link>
          </section>
        ) : null}
      </div>
    );
  }

  async function plan() {
    const o = await getBillingOverview(db(), actor, ws).catch(() => null);
    const p = d.plan;
    return (
      <div className="grid gap-5 lg:grid-cols-3">
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card lg:col-span-1">
          <h2 className="font-display text-xl text-heading">Current plan</h2>
          <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
            {org ? (
              <>
                <dt className="text-slate-text">Organization</dt>
                <dd>{d.workspace.name}</dd>
              </>
            ) : null}
            <dt className="text-slate-text">Plan</dt>
            <dd className="font-semibold">{p.name}</dd>
            <dt className="text-slate-text">Status</dt>
            <dd>
              <Badge tone={p.subscribed ? 'success' : 'neutral'}>
                {p.subscribed ? (p.status ?? 'active') : 'Pay Per Use'}
              </Badge>
            </dd>
            <dt className="text-slate-text">Price</dt>
            <dd>
              {p.amountMinor !== null ? `${formatMoney(p.amountMinor, p.currency)} / month` : '—'}
            </dd>
            <dt className="text-slate-text">Billing frequency</dt>
            <dd>{p.subscribed ? 'Monthly' : '—'}</dd>
            <dt className="text-slate-text">Next billing date</dt>
            <dd>
              {p.subscribed
                ? p.cancelAtPeriodEnd
                  ? `Ends ${day(p.renewsAt)}`
                  : day(p.renewsAt)
                : '—'}
            </dd>
            <dt className="text-slate-text">Included monthly credits</dt>
            <dd>
              {p.subscribed ? (p.includedCredits ? fmt(p.includedCredits) : 'None set') : '—'}
            </dd>
            {org ? (
              <>
                <dt className="text-slate-text">Seats used</dt>
                <dd>{p.seats}</dd>
              </>
            ) : null}
          </dl>
          {d.access.manage && o?.account?.hasCustomer && paymentsOn ? (
            <div className="mt-4">
              <ActionButton
                action={openPortalAction}
                label={
                  p.cancelAtPeriodEnd ? 'Reactivate or manage renewal' : 'Manage renewal or cancel'
                }
                variant="secondary"
              />
              <p className="mt-2 text-xs text-slate-text">
                Opens Stripe&apos;s secure portal. Cancelling never removes credits you bought; the
                monthly allowance lasts until the period ends.
              </p>
            </div>
          ) : null}
          <p className="mt-3 text-xs text-slate-text">Annual billing is not offered yet.</p>
        </section>
        <section className="rounded-2xl border border-border bg-white p-5 shadow-card lg:col-span-2">
          <h2 className="font-display text-xl text-heading">Compare plans</h2>
          {!o ? (
            <p className="mt-2 text-sm">Plans are shown to billing administrators.</p>
          ) : (
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {o.plans
                .filter((x) => !x.isCustom && x.monthlyPriceCents)
                .map((x) => {
                  const current = o.isSubscribed && o.plan?.code === x.code;
                  return (
                    <div key={x.code} className="flex flex-col rounded-xl border border-border p-4">
                      <p className="font-display text-lg text-heading">{x.name}</p>
                      <p className="text-2xl font-semibold">
                        {formatMoney(x.monthlyPriceCents ?? 0, x.currency)}
                        <span className="text-sm font-normal"> / month</span>
                      </p>
                      <p className="mt-1 text-sm">{x.includedRequests} signing requests a month</p>
                      <div className="mt-auto pt-3">
                        {current ? (
                          <Badge tone="success">Current plan</Badge>
                        ) : d.access.manage && paymentsOn ? (
                          <ActionButton
                            action={
                              o.isSubscribed
                                ? changePlanAction.bind(null, x.code)
                                : subscribeAction.bind(null, x.code)
                            }
                            label={o.isSubscribed ? 'Switch to this plan' : 'Subscribe'}
                            variant="secondary"
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
          <p className="mt-3 text-xs text-slate-text">
            Upgrades are invoiced now (prorated); downgrades apply from your next billing date.
            Monthly Document Credit allowances for plans are pending founder approval.
          </p>
        </section>
      </div>
    );
  }

  async function paymentMethods() {
    return (
      <section className="max-w-2xl rounded-2xl border border-border bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-heading">Payment methods</h2>
        {d.card ? (
          <div className="mt-3 flex items-center justify-between rounded-xl border border-border p-4">
            <div>
              <p className="font-semibold text-heading">
                {d.card.brand ? d.card.brand[0]!.toUpperCase() + d.card.brand.slice(1) : 'Card'}{' '}
                ending {d.card.last4}
              </p>
              <p className="text-xs text-slate-text">Saved {day(d.card.savedAt)}</p>
            </div>
            <Badge tone="info">Default</Badge>
          </div>
        ) : (
          <p className="mt-3 text-sm">No payment method saved.</p>
        )}
        {d.access.manage && paymentsOn ? (
          <div className="mt-4 flex flex-wrap gap-3">
            <SaveCardButton
              returnPath="/app/billing?tab=payment-methods"
              label={d.card ? 'Replace card' : 'Add Payment Method'}
              variant={d.card ? 'secondary' : 'primary'}
            />
            <ActionButton
              action={openPortalAction}
              label="Set default, remove or update details"
              variant="ghost"
            />
          </div>
        ) : !d.access.manage ? (
          <p className="mt-3 text-xs text-slate-text">
            Only billing administrators can change payment methods.
          </p>
        ) : null}
        <p className="mt-4 text-xs text-slate-text">
          Cards are collected and stored by Stripe. Signature Tender keeps only the brand, last four
          digits and date saved.
        </p>
      </section>
    );
  }

  async function settings() {
    const prof = await getBillingProfile(db(), actor, ws);
    return (
      <section className="max-w-3xl rounded-2xl border border-border bg-white p-5 shadow-card">
        <BillingSettingsForm
          organization={org}
          canManage={d.access.manage}
          subscribed={d.plan.subscribed}
          values={{
            billingName: prof?.billingName ?? '',
            billingEmail: prof?.billingEmail ?? '',
            addressLine1: prof?.addressLine1 ?? '',
            addressLine2: prof?.addressLine2 ?? '',
            city: prof?.city ?? '',
            region: prof?.region ?? '',
            postalCode: prof?.postalCode ?? '',
            taxId: prof?.taxId ?? '',
            country: d.billingCountry ?? '',
            receiptRecipients: (prof?.receiptRecipients ?? []).join(', '),
            notifySubscription: prof?.notifySubscription ?? true,
            notifyReceipts: prof?.notifyReceipts ?? true,
            allocationMode: (prof?.allocationMode as 'caps' | 'reserved') ?? 'caps',
            memberDefault: (prof?.memberDefault as 'shared' | 'none') ?? 'shared',
            accountType: (prof?.accountType as 'individual' | 'organization' | null) ?? '',
          }}
        />
      </section>
    );
  }
}
