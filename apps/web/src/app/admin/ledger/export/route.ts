import {
  LEDGER_FILTER_KEYS,
  LEDGER_TAB_LABEL,
  getLedgerRecon,
  ledgerCsvCell,
  ledgerXlsx,
  listLedger,
  minorToDecimal,
  parseLedgerTab,
  recordAdminExport,
  resolvePeriod,
  type LedgerRow,
} from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Exports stop here; a larger export should use a narrower date range or more filters. */
const MAX_ROWS = 10_000;
const PAGE = 100;
const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Sales & Usage Ledger export, CSV or XLSX, exactly as filtered on screen. Needs revenue.view
 * (checked on the server and again in the database). Each export is written to the audit log
 * with its filters. No document content, card numbers or bank details are ever included; cells
 * are escaped against spreadsheet formula injection.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = Object.fromEntries(url.searchParams);
  const tab = parseLedgerTab(q.tab);
  const { user } = await requireAdmin('revenue.view', `ledger_${tab}_export`);
  const actor = { userId: user.id };
  const p = resolvePeriod(q);
  const filter = Object.fromEntries(LEDGER_FILTER_KEYS.map((k) => [k, q[k]]));
  const d = db();

  const head = (title: string): string[][] => [
    [`Signature Tender: Sales & Usage Ledger, ${title}`],
    ['Period (UTC)', `${day(p.from)} to ${day(new Date(p.to.getTime() - 1))}`],
    ['Filters', Object.entries(filter).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ') || 'none'],
    ['Generated', new Date().toISOString()],
    ['Basis', 'Cash by original currency (never summed across currencies). Amounts in major units. USD figures are reporting equivalents. Tax: not collected (Stripe Tax off).'],
    [],
  ];

  let rows: string[][];
  if (tab === 'reconciliation') {
    const out: Awaited<ReturnType<typeof getLedgerRecon>>['rows'] = [];
    let first: Awaited<ReturnType<typeof getLedgerRecon>> | null = null;
    for (let page = 1; out.length < MAX_ROWS; page++) {
      const r = await getLedgerRecon(d, actor, p, { status: q.recon, page: String(page), size: String(PAGE) });
      first ??= r;
      out.push(...r.rows);
      if (r.rows.length < PAGE || out.length >= r.total) break;
    }
    rows = [
      ...head('Reconciliation'),
      ['Transaction ID', 'Date (UTC)', 'Purchase', 'Currency', 'Order amount', 'Stripe charged', 'Credits bought', 'Credits granted', 'Payment status', 'Reconciliation status', 'Why'],
      ...out.map((r) => [r.txn, r.at, r.product, r.currency, minorToDecimal(r.amount, r.currency), minorToDecimal(r.charged, r.currency), r.credits_bought == null ? '' : String(r.credits_bought), r.credits_granted == null ? '' : String(r.credits_granted), r.status, r.recon, r.why ?? '']),
      [],
      ['Open exceptions'],
      ['Severity', 'Title', 'Detail', 'Reference', 'Raised (UTC)', 'Status'],
      ...(first?.queue ?? []).map((x) => [x.severity, x.title, x.detail ?? '', x.ref ?? '', x.at, x.status]),
    ];
  } else {
    const all: LedgerRow[] = [];
    for (let page = 1; all.length < MAX_ROWS; page++) {
      const r = await listLedger(d, actor, tab, p, { ...filter, page: String(page), size: String(PAGE) });
      all.push(...r.rows);
      if (r.rows.length < PAGE || all.length >= r.total) break;
    }
    rows = [
      ...head(LEDGER_TAB_LABEL[tab]),
      ['Transaction ID', 'Reference ID', 'Date/time (UTC)', 'Event type', 'Customer', 'Customer email', 'Organization', 'Service', 'Payment method', 'Original currency', 'Gross amount', 'Tax', 'Refund amount', 'Payment fee', 'Fee currency', 'Net payment amount', 'USD equivalent', 'Credit change', 'Credit type', 'Balance before', 'Balance after', 'Status', 'Source record', 'Document reference', 'Country', 'Paid with', 'Actor', 'Reason', 'Idempotency key'],
      ...all.map((r) => [
        r.txn, r.reference, r.at, r.event_label, r.customer ?? '', r.email ?? '', r.org ?? '', r.service_label, r.method ?? '',
        r.currency ?? '', r.kind === 'sale' ? minorToDecimal(r.gross, r.currency) : '', r.kind === 'sale' && r.gross ? 'not collected' : '',
        minorToDecimal(r.refund || null, r.currency), minorToDecimal(r.fee, r.fee_currency), r.fee != null ? (r.fee_currency ?? '') : '',
        minorToDecimal(r.net, r.currency), r.usd == null ? '' : (r.usd / 100).toFixed(2), r.credits == null ? '' : String(r.credits),
        r.bucket ?? '', r.before == null ? '' : String(r.before), r.after == null ? '' : String(r.after), r.status, r.source,
        r.doc ?? '', r.country ?? '', r.funding ?? '', r.actor ?? '', r.note ?? '', r.idempotency ?? '',
      ]),
    ];
  }

  await recordAdminExport(d, actor, `ledger_${tab}`, p, {
    format: q.format === 'excel' ? 'xlsx' : 'csv',
    rows: String(rows.length),
    // Filter keys only, plus values that aren't free-text searches (which may hold an email).
    filters: Object.entries(filter).filter(([, v]) => v).map(([k, v]) => (k === 'q' || k === 'customer' ? k : `${k}=${v}`)).join(';'),
  });
  const name = `signature-tender-ledger-${tab}-${day(p.from)}-to-${day(new Date(p.to.getTime() - 1))}`;
  if (q.format === 'excel') {
    const bytes = await ledgerXlsx(rows, LEDGER_TAB_LABEL[tab]);
    return new Response(Buffer.from(bytes), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="${name}.xlsx"`,
        'cache-control': 'no-store',
      },
    });
  }
  const csv = rows.map((r) => r.map(ledgerCsvCell).join(',')).join('\r\n');
  return new Response(`﻿${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
