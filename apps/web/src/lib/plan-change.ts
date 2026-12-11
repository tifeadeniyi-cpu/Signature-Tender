import { stripe } from '@/lib/stripe';

export interface PlanChangeTarget {
  subscriptionId: string;
  upgrade: boolean;
  plan: { code: string; name: string; amountCents: number; currency: string };
}

/**
 * Moves a Stripe subscription to another plan. Shared by the customer's billing page and Founder
 * Admin so both change plans the same way. Upgrades are invoiced now (prorated) and must be paid
 * at once; downgrades take effect from the next bill. The webhook updates our records.
 */
export async function updateSubscriptionPlan(change: PlanChangeTarget, workspaceId: string) {
  const s = stripe();
  const productId = `st_plan_${change.plan.code}`;
  try {
    await s.products.retrieve(productId);
  } catch {
    await s.products.create({ id: productId, name: `Signature Tender ${change.plan.name}` });
  }
  const sub = await s.subscriptions.retrieve(change.subscriptionId);
  const item = sub.items.data[0];
  if (!item) throw new Error('Subscription has no items');
  return s.subscriptions.update(change.subscriptionId, {
    items: [
      {
        id: item.id,
        price_data: {
          currency: change.plan.currency.toLowerCase(),
          product: productId,
          unit_amount: change.plan.amountCents,
          recurring: { interval: 'month' },
        },
      },
    ],
    metadata: { st_workspace_id: workspaceId, st_plan_code: change.plan.code },
    proration_behavior: change.upgrade ? 'always_invoice' : 'none',
    ...(change.upgrade ? { payment_behavior: 'error_if_incomplete' as const } : {}),
  });
}
