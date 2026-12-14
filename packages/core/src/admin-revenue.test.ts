import { describe, expect, it } from 'vitest';
import { formatRevenue, netOf, revenueCsvCell, revenueInsights, type RevenueKpi, type RevenueOverview } from './admin-revenue';
import { refundBlockers, refundImpact, refundableCents, type RefundContext } from './revenue-admin';

const kpi = (o: Partial<RevenueKpi> = {}): RevenueKpi => ({
  gross: 0, txn: 0, failed: 0, refunds: 0, refund_count: 0, chargebacks: 0, chargeback_count: 0,
  disputes_opened: 0, studio_count: 0, pack_count: 0, credits_sold: 0, subs_started: 0, subs_ended: 0, ...o,
});
const overview = (cur: Partial<RevenueKpi>, cmp?: Partial<RevenueKpi>): RevenueOverview => ({
  currency: 'USD', currencies: ['USD'], kpi: { cur: kpi(cur), ...(cmp ? { cmp: kpi(cmp) } : {}) },
  active_subs: 0, active_subs_start: 0, active_subs_cmp_start: null, open_disputes: { count: 0, amount: 0 },
  series: [], services: [], plans: [],
  credits: { purchased: 0, allowance: 0, promotional: 0, referral: 0, admin_granted: 0, admin_deducted: 0, redeemed: 0, expired: 0, reversed: 0, outstanding: {} },
  fees: { fees: 0, charges_with_fee: 0 }, recent: null,
  freshness: { generated_at: '2026-12-11T00:00:00Z', last_stripe_event: null, unprocessed_events: 0 },
});

describe('revenue figures', () => {
  it('net is gross minus refunds and chargebacks; credit redemption is never added', () => {
    expect(netOf({ gross: 7593, refunds: 1099, chargebacks: 299 })).toBe(6195);
  });
  it('formats money and negative values', () => {
    expect(formatRevenue(129900)).toBe('$1,299.00');
    expect(formatRevenue(-299)).toMatch(/-\$2\.99|−\$2\.99|\(\$2\.99\)/);
  });
  it('defuses spreadsheet formulas but keeps negative numbers', () => {
    expect(revenueCsvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(revenueCsvCell('+1+1')).toBe("'+1+1");
    expect(revenueCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(revenueCsvCell('-12.50')).toBe('-12.50');
    expect(revenueCsvCell('a,b')).toBe('"a,b"');
  });
});

describe('key insights', () => {
  it('are deterministic and capped at five', () => {
    const o = overview({ gross: 50000, txn: 40, refunds: 9000, refund_count: 8, failed: 30, chargebacks: 900, disputes_opened: 3 }, { gross: 20000, txn: 10, refunds: 100, refund_count: 1, failed: 1 });
    const a = revenueInsights(o, 'previous period');
    expect(a).toEqual(revenueInsights(o, 'previous period'));
    expect(a.length).toBeLessThanOrEqual(5);
    expect(a.some((i) => i.tone === 'good')).toBe(true);
    expect(a.some((i) => i.tone === 'bad')).toBe(true);
  });
  it('say nothing comparative without a comparison period or data', () => {
    expect(revenueInsights(overview({}), 'previous period').every((i) => !/previous period/.test(i.title + ' ' + i.detail))).toBe(true);
  });
});

const ctx = (o: Partial<RefundContext> = {}): RefundContext => ({
  id: '00000000-0000-4000-8000-000000000001', ref: 'TRX-000000000000', source: 'payment', product: '10 credit pack',
  category: 'credit_packs', status: 'paid', paid: true, amount: 2000, currency: 'USD', occurred_at: '2026-12-01T00:00:00Z',
  payment_intent: 'pi_fixture', workspace_id: '00000000-0000-4000-8000-000000000002', account: 'ORG-AAAAAAAA',
  refunded: 0, pending: 0, open_dispute: false, lost_dispute: false, credits: 10, credits_reversed: 0,
  purchased_balance: 10, entitlement_active: null, livemode: false, history: [], refunds: [], ...o,
});

describe('refund rules', () => {
  it('allows only what is left after completed and pending refunds', () => {
    expect(refundableCents(ctx({ refunded: 500, pending: 0 }))).toBe(1500);
    expect(refundBlockers(ctx({ pending: 300 }))[0]).toMatch(/already waiting/);
    expect(refundBlockers(ctx({ refunded: 2000, status: 'refunded' }))[0]).toMatch(/fully refunded/);
  });
  it('refuses unpaid, disputed and duplicate payments', () => {
    expect(refundBlockers(ctx({ paid: false, status: 'failed' }))[0]).toMatch(/never collected/);
    expect(refundBlockers(ctx({ open_dispute: true })).join(' ')).toMatch(/open dispute/);
    expect(refundBlockers(ctx({ lost_dispute: true })).join(' ')).toMatch(/lost/);
    expect(refundBlockers(ctx({ status: 'duplicate' })).join(' ')).toMatch(/automatically/);
    expect(refundBlockers(ctx())).toEqual([]);
  });
  it('takes back credits in proportion, never more than the workspace holds', () => {
    expect(refundImpact(ctx(), 1000)).toMatchObject({ full: false, creditsRemoved: 5, creditsAlreadyUsed: 0 });
    expect(refundImpact(ctx({ purchased_balance: 2 }), 2000)).toMatchObject({ full: true, creditsRemoved: 2, creditsAlreadyUsed: 8 });
    expect(refundImpact(ctx({ refunded: 1000, credits_reversed: 5 }), 1000)).toMatchObject({ full: true, creditsRemoved: 5 });
  });
  it('revokes a Signature Studio download only when access is active', () => {
    expect(refundImpact(ctx({ source: 'studio', credits: 0, entitlement_active: true }), 2000).revokesStudioDownload).toBe(true);
    expect(refundImpact(ctx({ source: 'studio', credits: 0, entitlement_active: false }), 2000).revokesStudioDownload).toBe(false);
  });
});
