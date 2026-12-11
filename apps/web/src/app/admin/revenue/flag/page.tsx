import Link from 'next/link';
import { getRevenueTransaction } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { MoneyPage } from '../money-page';
import { FlagForm } from '../money-forms';

export const metadata = { title: 'Flag a transaction for review' };
export const dynamic = 'force-dynamic';

export default async function FlagPage({ searchParams }: { searchParams: Promise<{ txn?: string }> }) {
  const { user } = await requireAdmin('revenue.view', 'revenue_flag');
  const txn = (await searchParams).txn ?? '';
  const t = await getRevenueTransaction(db(), { userId: user.id }, txn);
  if (!t)
    return (
      <p className="rounded-lg bg-ivory p-4 text-sm">
        Transaction not found. <Link href="/admin/revenue?tab=transactions" className="underline">Back to transactions</Link>
      </p>
    );
  return (
    <MoneyPage
      title={`Flag ${t.ref} for review`}
      intro="A flag raises an alert for finance to look at. It does not change the payment."
      back={{ href: `/admin/revenue?tab=transactions&txn=${t.id}`, label: 'Back to the transaction' }}
      next={`/admin/revenue/flag?txn=${t.id}`}
      needsFresh={false}
    >
      {() => <FlagForm saleId={t.id} />}
    </MoneyPage>
  );
}
