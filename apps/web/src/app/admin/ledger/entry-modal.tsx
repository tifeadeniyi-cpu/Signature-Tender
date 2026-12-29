import type { ReactNode } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import {
  USD_BASIS_LABEL,
  formatCredits,
  formatLedgerMoney,
  formatMicros,
  getRevenueTransaction,
  type LedgerEntry,
} from '@st/core';
import { db } from '@/lib/db';
import { stripeLiveMode } from '@/lib/stripe';
import { stripeLink } from '../revenue/transactions-tab';
import { Fields, fmtDateTime } from '../revenue/ui';
import { CopyButton } from '../revenue/copy-button';
import { LedgerStatus, nf, statusLabel, usd } from './bits';

const FUNDING = { credit: 'A credit from the wallet', paid: 'Paid per request', complimentary: 'Complimentary (no charge)' } as const;
const BUCKET: Record<string, string> = { purchased: 'Purchased credits', allowance: 'Subscription credits', referral: 'Promotional / referral credits' };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="font-display text-lg">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Transaction Details pop-up. Opening it is a link (?entry=…), so it works without scripts and
 * can be shared with another finance admin; each opening is recorded in the audit log. It never
 * shows document content: documents appear only as opaque references.
 */
export async function EntryModal({
  entry: e,
  close,
  canManage,
  userId,
}: {
  entry: LedgerEntry | null;
  close: string;
  canManage: boolean;
  userId: string;
}) {
  const sale = e?.sale_id && (e.kind === 'sale' || e.kind === 'refund' || e.kind === 'dispute')
    ? await getRevenueTransaction(db(), { userId }, e.sale_id)
    : null;
  const live = stripeLiveMode();
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto p-4 sm:p-8 print:static" role="dialog" aria-modal="true" aria-labelledby="entry-title">
      <Link href={close} scroll={false} aria-label="Close details" className="fixed inset-0 bg-navy/40 print:hidden" />
      <div className="relative w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-2 bg-heading px-5 py-4 text-white">
          <div className="min-w-0">
            <p className="text-xs text-slate-200">Transaction details</p>
            <h2 id="entry-title" className="truncate font-display text-xl text-white">
              {e ? `${e.event_label} · ${e.txn}` : 'Record not found'}
            </h2>
          </div>
          <Link href={close} scroll={false} className="rounded-md p-1.5 hover:bg-white/10 print:hidden" aria-label="Close details">
            <X className="size-4" aria-hidden />
          </Link>
        </header>
        {!e ? (
          <p className="p-5 text-sm">This record does not exist or is outside what your role can see.</p>
        ) : (
          <div className="flex max-h-[80vh] flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
            <div className="flex flex-wrap gap-2 print:hidden">
              {canManage && e.kind === 'sale' && e.sale_id && sale?.paid ? (
                <Link href={`/admin/revenue/refund?txn=${e.sale_id}`} className="rounded-lg bg-gold px-3 py-1.5 text-xs font-semibold text-heading hover:bg-soft-gold">
                  Refund through Stripe…
                </Link>
              ) : null}
              {canManage && e.org_ref ? (
                <Link href={`/admin/revenue/credit-adjustment?org=${e.org_ref}`} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
                  Documented credit adjustment…
                </Link>
              ) : null}
              <Link href={`/admin/ledger?ref=${encodeURIComponent(e.reference)}`} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
                All records for {e.reference}
              </Link>
              {e.org_id ? (
                <Link href={`/admin/ledger?org=${e.org_id}`} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
                  This organization&apos;s ledger
                </Link>
              ) : null}
              {e.sale_id ? (
                <Link href={`/admin/revenue?tab=transactions&txn=${e.sale_id}`} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-heading hover:bg-cream">
                  Open in Transactions &amp; Revenue
                </Link>
              ) : null}
            </div>
            <p className="text-xs text-slate-text">History can&apos;t be edited. Corrections are made with a refund or a credit adjustment, each with a written reason, and both are recorded below.</p>

            <Section title="Overview">
              <Fields
                rows={[
                  ['Event', e.event_label],
                  ['Transaction ID', <span key="t" className="inline-flex items-center gap-1 font-mono text-xs">{e.txn}<CopyButton value={e.txn} label="Copy transaction ID" /></span>],
                  ['Reference ID', <span key="r" className="font-mono text-xs">{e.reference}</span>],
                  ['Timestamp', fmtDateTime(e.at)],
                  ['Status', <LedgerStatus key="s" status={e.status} />],
                  ['Customer', e.customer ? `${e.customer}${e.email ? ` (${e.email})` : ''}` : '—'],
                  ['Organization', e.org ? `${e.org} · ${e.org_ref}` : '—'],
                  ['Service', e.service || '—'],
                  ['Source record', <span key="src" className="font-mono text-xs">{e.source}</span>],
                ]}
              />
            </Section>

            {e.payment ? (
              <Section title="Payment">
                <Fields
                  rows={[
                    ['Price', e.kind === 'sale' ? formatLedgerMoney(e.payment.gross, e.payment.currency) : '—'],
                    ['Original currency', e.payment.currency],
                    ['Tax', 'Not collected (Stripe Tax is off)'],
                    ['Refunded', formatLedgerMoney(e.payment.refund, e.payment.currency)],
                    ['Processing fee', e.payment.fee != null ? formatLedgerMoney(e.payment.fee, e.payment.settle_currency ?? e.payment.currency) : e.payment.fee_known ? '—' : 'Not reported by Stripe yet'],
                    ['Net received', e.payment.net != null ? formatLedgerMoney(e.payment.net, e.payment.currency) : e.payment.settled != null && e.payment.settle_currency ? `${formatLedgerMoney(e.payment.settled - (e.payment.fee ?? 0), e.payment.settle_currency)} (settled)` : '—'],
                    ['Settlement', e.payment.settle_currency ? `${e.payment.settle_currency}${e.payment.settled != null ? ` · ${formatLedgerMoney(e.payment.settled, e.payment.settle_currency)} gross settled` : ''}` : '—'],
                    ['USD reporting equivalent', e.payment.usd ? `${usd(e.payment.usd.usd_cents)} · ${USD_BASIS_LABEL[e.payment.usd.basis]}${e.payment.usd.rate && e.payment.usd.basis !== 'original' ? ` (rate ${e.payment.usd.rate}${e.payment.usd.rate_at ? `, ${fmtDateTime(e.payment.usd.rate_at)}` : ''})` : ''}` : '—'],
                    ['Payment method', e.payment.method ?? '—'],
                    ['Billing country', e.payment.country ?? '—'],
                    ['Provider', e.payment.provider],
                    ['Pricing version', e.price_version ? `${e.price_version.product} · ${e.price_version.scope}${e.price_version.country ? ` ${e.price_version.country}` : ''} · ${formatLedgerMoney(e.price_version.amount, e.price_version.currency)} · from ${fmtDateTime(e.price_version.effective_start)}` : 'Not recorded (purchase made before price versions)'],
                  ]}
                />
                {sale ? (
                  <div className="flex flex-col gap-1 text-xs">
                    {sale.payment_intent ? (
                      <a href={stripeLink('payments', sale.payment_intent, live)} target="_blank" rel="noreferrer" className="text-primary underline">
                        Stripe payment {sale.payment_intent}
                      </a>
                    ) : null}
                    {sale.invoice ? (
                      <a href={stripeLink('invoices', sale.invoice, live)} target="_blank" rel="noreferrer" className="text-primary underline">
                        Stripe invoice {sale.invoice}
                      </a>
                    ) : null}
                    {sale.charges.map((c) => (
                      <span key={c.id} className="text-slate-text">
                        Charge {c.id}: {statusLabel(c.status)}, {c.brand ? `${c.brand} •••• ${c.last4}` : (c.method ?? 'card')}
                        {c.available_on ? `, funds available ${fmtDateTime(c.available_on)}` : ''}
                      </span>
                    ))}
                  </div>
                ) : null}
              </Section>
            ) : null}

            {e.usage ? (
              <Section title="Usage">
                <Fields
                  rows={[
                    ['Operation', e.usage.request],
                    ['Document', <span key="d" className="font-mono text-xs">{e.usage.document}</span>],
                    ['Processing status', statusLabel(e.usage.status)],
                    ['Started', fmtDateTime(e.usage.started)],
                    ['Sent', fmtDateTime(e.usage.sent)],
                    ['Completed or closed', fmtDateTime(e.usage.completed)],
                    ['Files / pages', `${e.usage.files} / ${nf(e.usage.pages)}`],
                    ['Recipients', nf(e.usage.recipients)],
                    ['Paid with', FUNDING[e.usage.funding]],
                    ['Credits quoted / reserved / refunded', `${e.usage.credits_quoted} / ${e.usage.credits_reserved} / ${e.usage.credits_refunded}`],
                    ['Credits charged', nf(e.usage.credits_reserved - e.usage.credits_refunded)],
                    ['Processing cost', e.usage.cost ? `${formatMicros(e.usage.cost.micros)} (${e.usage.cost.basis === 'vendor_invoice' ? 'vendor invoice' : 'estimate'})` : 'Not tracked yet'],
                  ]}
                />
                <p className="text-xs text-slate-text">Document content, titles and recipients are not shown here.</p>
              </Section>
            ) : null}

            {e.credit ? (
              <Section title="Credits">
                <Fields
                  rows={[
                    ['Wallet', e.credit.wallet],
                    ['Credit type', BUCKET[e.credit.bucket] ?? e.credit.bucket],
                    ['Change', formatCredits(e.credit.delta)],
                    ['Balance before → after', `${nf(e.credit.before)} → ${nf(e.credit.after)}`],
                    ['Actor', e.credit.actor],
                    ['Reason', e.credit.reason ?? '—'],
                    ['Reward policy', e.credit.policy ?? '—'],
                    ['Idempotency key', <span key="k" className="font-mono text-xs">{e.credit.idempotency}</span>],
                  ]}
                />
              </Section>
            ) : null}
            {e.workspace_balance ? (
              <p className="text-xs text-slate-text">
                Wallet today: {Object.entries(e.workspace_balance).map(([b, n]) => `${BUCKET[b] ?? b} ${nf(n)}`).join(' · ')}
              </p>
            ) : null}

            <Section title="Related records">
              {e.related.length === 0 ? (
                <p className="text-slate-text">No other records share this reference.</p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {e.related.map((r) => (
                    <li key={r.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                      <Link href={`/admin/ledger?entry=${encodeURIComponent(r.id)}`} className="font-mono text-xs text-primary underline">
                        {r.txn}
                      </Link>
                      <span>{r.event_label}</span>
                      <span className="tabular-nums">
                        {r.gross ? formatLedgerMoney(r.gross, r.currency) : r.refund ? formatLedgerMoney(-r.refund, r.currency) : formatCredits(r.credits)}
                      </span>
                      <span className="text-xs text-slate-text">{fmtDateTime(r.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Activity & audit">
              <ul className="flex flex-col gap-1">
                {(sale?.activity ?? []).map((a, i) => (
                  <li key={`a${i}`} className="text-xs">
                    <span className="text-slate-text">{fmtDateTime(a.at)}</span> · {a.event}
                    {a.detail ? ` · ${a.detail}` : ''}
                  </li>
                ))}
                {e.reconciliation.map((r, i) => (
                  <li key={`r${i}`} className="text-xs">
                    <span className="text-slate-text">{fmtDateTime(r.at)}</span> · Reconciliation: {r.title} ({r.status}
                    {r.note ? `: ${r.note}` : ''})
                  </li>
                ))}
                {e.audit.map((a, i) => (
                  <li key={`s${i}`} className="text-xs">
                    <span className="text-slate-text">{fmtDateTime(a.at)}</span> · Staff action {a.action} by {a.by ?? 'staff'}: {a.reason}
                  </li>
                ))}
                {!sale?.activity?.length && !e.reconciliation.length && !e.audit.length ? (
                  <li className="text-xs text-slate-text">No staff actions or reconciliation findings on this record.</li>
                ) : null}
              </ul>
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}
