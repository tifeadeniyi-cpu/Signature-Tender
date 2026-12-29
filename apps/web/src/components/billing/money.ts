/**
 * Browser-safe money helpers for the credit screens. Amounts always arrive from the server (the
 * central price list); these only format and add them, never decide a price.
 */
export function money(cents: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

/** The plain, serializable shape of the server's CreditOffers, for client components. */
export interface OffersView {
  currency: string;
  request: { amountCents: number; currency: string; source: 'single' | 'overage' };
  packs: {
    code: string;
    name: string;
    credits: number;
    amountCents: number;
    currency: string;
    perRequestCents: number;
    savingsPercent: number;
    bestValue: boolean;
  }[];
}

/** Credit balance as shown in the header, Documents, Create Document and Billing. */
export interface CreditSummaryView {
  available: number;
  purchased: number;
  allowance: number;
  promotional: number;
  unlimited: boolean;
  subscribed: boolean;
  allowanceResetsAt: string | null;
  canBuy: boolean;
}
