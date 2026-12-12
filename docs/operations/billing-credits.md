# Billing & Credits (staging)

Universal Document Credits at **10 credits = $0.10 USD** (1 credit = $0.01), for individual
accounts and organizations, on one ledger. Staging only: the credit flags are limited to
`development`, `test` and `staging`, so production keeps its current billing.

## Audit (2026-12-12)

| | Production | Staging |
|---|---|---|
| Signing credits (`credit_ledger`) | 1 workspace, balance 0 | none |
| Universal Document Credits | table does not exist (migration 0044 not applied) | ledger exists, no entries |
| Credit packs (`prices`) | single $1.99, 5/$8.49, 10/$14.99, 25/$29.99, 100/$99.99 (signing credits) | staging test prices |
| Subscriptions | none active | none |
| Payments | 1 paid, 1 open checkout, 0 refunds/disputes | test only |

No customer has ever bought a universal Document Credit, so no purchased credit changes value.
Signing credits keep their own balance, price and rules: one signing credit pays for one signing
request. They are shown separately ("Signing credits") and are never converted.

## What was built

- `credit_rate_versions`: the sale rate per currency, draft → published (audited). USD 100 credits
  = 100 cents is published by migration 0048. CAD, GBP and AUD have **no** published rate, so
  those accounts are charged in USD until you approve local schedules.
- Same unit price for every package (100, 250, 500, 1,000, 2,500, 5,000, 10,000). Minimum purchase
  100 credits ($1.00); maximum 100,000. Custom quantities allowed between them (organizations).
- Checkout: amount computed on the server; credits issued only from a verified, amount-matched
  Stripe webhook; idempotent per payment. Refunds and disputes add compensating entries for unused
  credits only; any shortfall is noted on the entry.
- Spending: reserve → redeem once or release. Per-workspace lock, so concurrent operations cannot
  overspend. Pools: subscription allowance → promotional → purchased (configurable). Legacy pool
  is never spent unless configured.
- Organization allocations are spending limits (fixed, monthly, shared pool, no access) against
  the one balance. They never create credits. "Reserved" mode keeps the sum of limits within the
  balance. Removing a member's allocation keeps their history.
- Roles: new **Finance Viewer** (`billing.view`) reads invoices, usage and reports without
  changing anything. Members see only their own usage.
- Founder Admin → Document Credits: rate drafts and publishing, service costs, plan allowances,
  redemption order, aggregate report (no document content, names or emails).
- Staging demo data (fictional): `APP_ENV=staging DATABASE_URL_OWNER=… pnpm --filter @st/core billing:demo`.

## Founder decisions (2026-12-12)

- **Minimum purchase: $5.00 (500 credits)** in every currency. Packages 500, 1,000, 2,500, 5,000,
  10,000; custom quantities up to 100,000. Migration 0051 retires the first USD version (kept for
  past payments) and publishes the new one.
- **Local currencies allowed.** Published: 100 credits = CA$1.40, £0.75, A$1.55 (rounded from the
  USD rate; editable in Founder Admin → Document Credits as new versions).
- **Monthly plan credits: go ahead** with the model formula, rounded up: Starter 1,000, Business 2,500, Team 5,000
  per month. Yearly invoices grant twelve months at once, valid for that year. An explicit admin
  setting (even "none") overrides these defaults.
- **Service costs:** new costs to come from the founder.
- **Refund recovery and credit terms:** draft terms written (Docs: "Signature Tender Document
  Credits Terms (Draft)"); recovery policy awaiting choice.

## Decisions that need founder approval before production

1. **Rate activation.** Publish 10 credits = $0.10 in production and switch on
   `universal_document_credits_enabled` / `document_tools_checkout_enabled` there.
2. **Minimum purchase.** Staging uses 100 credits ($1.00). A $1.00 card payment loses about a third
   to Stripe's fixed fee (about $0.30 + 2.9% in the U.S.). Consider a $5 (500-credit) minimum. The
   per-credit rate stays $0.01 either way.
3. **Local prices.** Approve CAD, GBP and AUD schedules (price of 100 credits) or keep USD-only.
4. **Plan allowances.** Existing plans (Starter, Business, Team) include signing requests, not
   Document Credits, and keep doing so. Decide monthly Document Credits per plan. Model formula:
   monthly USD price × 100 (e.g. $8.99 → 899). Until set, plans grant none. A change applies from
   each subscriber's next paid invoice; nothing is re-priced.
5. **Service costs.** The 10–20 credit staging baseline (Merge 10, OCR 15, Send for Signature 20…)
   is marked "proposed". Approve per service after the cost review (processing, storage, OCR/AI,
   support, refunds). Send for Signature still uses signing credits today.
6. **Expiry policy.** Purchased credits do not expire (as approved). Monthly allowances end with
   their billing period. Confirm promotional credit terms and any jurisdiction-specific rules.
7. **Refund recovery.** When a refunded purchase's credits were already spent, the shortfall is
   recorded but not recovered automatically. Decide the policy.
8. **Accounting.** Purchases are collections; redemptions are usage, never a second revenue. The
   admin "unspent purchased credits" figure is a reference value, not an accounting entry.
   Revenue recognition needs your accountant's policy.
9. **Customer disclosures.** Terms text for credits (not cash, no withdrawal or transfer, validity)
   for the purchase page and receipts.
