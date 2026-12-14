import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { SUBSCRIPTION_ACTIONS, formatRevenue, getPricing, getRevenueSubscription } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { stripeLiveMode } from '@/lib/stripe';
import { MoneyPage } from '../money-page';
import { SubscriptionForm } from '../money-forms';
import { Fields, fmtDay } from '../ui';

export const metadata = { title: 'Manage a subscription' };
export const dynamic = 'force-dynamic';

/** Plan changes, cancellation, restoring and payment retries, applied through Stripe. */
export default async function SubscriptionManagePage({ searchParams }: { searchParams: Promise<{ sid?: string }> }) {
  const { user } = await requireAdmin('revenue.manage', 'revenue_subscription_manage');
  const sid = (await searchParams).sid ?? '';
  const [s, pricing] = await Promise.all([getRevenueSubscription(db(), { userId: user.id }, sid), getPricing(db())]);
  const c = s?.current;
  if (!s || !c)
    return (
      <p className="rounded-lg bg-ivory p-4 text-sm">
        {s ? 'This subscription has ended; there is nothing to change.' : 'Subscription not found.'}{' '}
        <Link href="/admin/revenue?tab=subscriptions" className="underline">Back to subscriptions</Link>
      </p>
    );
  const status = c.status ?? '';
  const actions: [string, string, string][] = [
    ['change_plan', SUBSCRIPTION_ACTIONS.change_plan, 'Upgrades are charged now (prorated); downgrades start at the next billing date.'],
    ...(c.cancel_at_period_end
      ? ([['restore', SUBSCRIPTION_ACTIONS.restore, 'The subscription keeps renewing as before.']] as [string, string, string][])
      : ([['cancel_at_period_end', SUBSCRIPTION_ACTIONS.cancel_at_period_end, `Access continues until ${fmtDay(c.period_end)}; no refund.`]] as [string, string, string][])),
    ...(status === 'past_due' || status === 'unpaid'
      ? ([['retry_payment', SUBSCRIPTION_ACTIONS.retry_payment, "Charges the customer's saved card for the unpaid renewal now."]] as [string, string, string][])
      : []),
    ['cancel_now', SUBSCRIPTION_ACTIONS.cancel_now, 'Ends the subscription today. No automatic refund; refund the last payment separately if agreed.'],
  ];
  const plans = pricing.plans
    .filter((p) => !p.isCustom && p.monthlyPriceCents && p.code !== c.plan_code)
    .map((p) => [p.code, `${p.name}, ${formatRevenue(p.monthlyPriceCents!, p.currency)} per month`] as [string, string]);
  return (
    <MoneyPage
      title={`Manage ${s.ref}`}
      intro="Changes are sent to Stripe, which bills the customer; our records update from Stripe's notification. Every change needs a reason and is written to the finance log."
      back={{ href: `/admin/revenue?tab=subscriptions&sub=${encodeURIComponent(s.sid)}`, label: 'Back to the subscription' }}
      next={`/admin/revenue/subscription?sid=${encodeURIComponent(s.sid)}`}
      live={stripeLiveMode()}
    >
      {(fresh) => (
        <>
          <Fields
            rows={[
              ['Organization', <span key="o" className="font-mono">{s.org}</span>],
              ['Plan', `${c.plan ?? c.plan_code}${c.monthly_price_cents != null ? `, ${formatRevenue(c.monthly_price_cents, c.currency ?? 'USD')} per month` : ''}`],
              ['Status', `${status}${c.cancel_at_period_end ? ', cancels at period end' : ''}`],
              ['Current period', `${fmtDay(c.period_start)} to ${fmtDay(c.period_end)}`],
            ]}
          />
          <SubscriptionForm sid={s.sid} refKey={randomUUID()} actions={actions} plans={plans} disabled={!fresh} />
        </>
      )}
    </MoneyPage>
  );
}
