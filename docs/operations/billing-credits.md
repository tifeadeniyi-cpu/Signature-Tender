# Billing & Credits (staging)

Universal Document Credits at **1 credit = $1.00 USD** (since the 2026-12-12 pricing update; earlier sections record the old $0.01 rate), for individual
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

## Pricing update: 1 credit = $1.00 (2026-12-12, staging)

Migration `0053_pricing_versions` retired the $0.01 rates and published new versions. Past purchases,
balances and ledger rows are untouched; nothing was converted.

- **Rates:** USD $1.00, CAD $1.40, GBP £0.75, AUD $1.55 per credit. Presets $10, $20, $50, $100,
  $500 (local equivalents) plus Custom Amount. Minimum purchase $5.00 ("Minimum credit purchase is
  $5.00 USD."), maximum $10,000, founder review above $5,000. Rate versions can be scheduled
  (`effective_at`); the active version is the latest published one already in effect.
- **Service prices** live in `service_price_versions` (draft → publish now or on a date → retired).
  Each service has credits, billing unit, included units, extra credits per block, minimum, max
  units, eligible plans, active flag, estimated costs and market overrides. Every quote, hold and
  ledger row records the price version used. A $1.00 minimum charge applies once per operation.
  Workbook prices: Create/Merge/Split/Compress/Convert to PDF/Protect/Watermark/Redact/Reorder/
  Translation/AI Summary/AI Q&A 1, Edit/Convert from PDF/Send for Signature/Self-Sign 2, OCR 3.
  Unit details marked "proposed": OCR includes 20 pages then +1 per 10 (max 500); translation
  includes 1,000 words then +1 per 1,000 (max 50,000); AI page tools include 25 pages then +1 per 25;
  Send for Signature includes 5 recipients then +1 each (max 20).
- **Send for Signature** uses signing credits or plan requests first; Document Credits only when
  none are left, with idempotency key `send:<requestId>`, so a request is never charged twice.
- **Self-sign $0.99** stays a one-time price, separate from credits.
- **Multi-tool workflow** (`/app/tools/workflow`): per-step and total cost shown; choosing tools is
  free; each step is charged once on success and replays are not recharged.
- **Plan credits and signing rewards** are paused until the founder approves them at the current
  rate (Founder Admin → Pricing & Markets → Promotional Rewards). Proposal at $1: Starter 10,
  Business 25, Team 50 a month (subscription price ÷ credit price). Nothing is recalculated
  automatically.
- **Founder Admin:** `/admin/pricing-markets` (Credit Conversion, Credit Packages, Service Pricing,
  Usage-Based Pricing, Market & Currency Pricing, Promotional Rewards, Pricing History) and
  `/admin/sales-ledger` (payments, refunds, grants and usage with pricing version; cash kept apart
  from usage and promotional credits).
- **Tax** is not collected at checkout (Stripe Tax is off); the summary says "Not charged".

## Founder decisions at $1 per credit (2026-12-12, migration `0054_pricing_decisions`)

- **Plan credits:** Starter 10, Business 25, Team 50 a month (monthly price at $1, rounded up), approved.
- **Signing rewards:** 1 credit to the requester and 1 to each signer who signs in, for at most 2
  signers per request (so a request never returns more than its 2-credit price); a signer earns at
  most 5 rewards and a requester at most 20 credits per 30 days. Approved.
- **Purchase limits:** $5 minimum, $1,000 maximum per purchase; larger amounts through support. The
  separate review threshold is removed. A new rate version that keeps the credit price keeps the
  plan-credit and reward approvals.
- **Refund policy:**
  - Within 14 days of a credit purchase, a billing manager refunds its unused credits from
    Billing & Credits → Transactions. Credits leave the balance first, then Stripe refunds exactly
    their price; if Stripe refuses, the credits come back. Unused credits count against the newest
    purchases first. Used, plan and promotional credits are never refunded.
  - Chargeback: unused credits from that payment are removed and credits already used become a
    balance owed (`dispute_adjustment`). While anything is owed, every credit service is paused and
    Billing shows why; the next purchase pays it back first. A dispute closed as won restores
    everything (`dispute_reinstated`, webhook `charge.dispute.closed`).
- **Stripe Tax:** Founder Admin → Pricing & Markets → Market & Currency Pricing shows Stripe Tax
  status, origin and registrations (read-only from Stripe) and a switch that can be turned on only
  once Stripe reports tax settings active. When on, checkout uses automatic tax, a required billing
  address, tax IDs for businesses, product tax code `txcd_10000000`, exclusive prices for USD/CAD and
  inclusive for GBP/AUD. Off by default.
- **Stripe webhook events** to add on the staging endpoint: `charge.dispute.closed`.

## 100 credits = $1.00 (2026-12-12, migration `0055_hundred_credits_per_dollar`)

Founder decision, superseding 1 credit = $1.00: one credit is $0.01. Every amount in credits was
multiplied by 100, so every dollar amount is unchanged.

| What | Credits | Dollars |
|---|---|---|
| Presets | 1,000 / 2,000 / 5,000 / 10,000 / 50,000 | $10 / $20 / $50 / $100 / $500 |
| Minimum and maximum purchase | 500 and 100,000 | $5 and $1,000 |
| Most tools | 100 | $1 |
| Edit, Convert from PDF, Send for Signature, Self-Sign | 200 | $2 |
| OCR | 300 (+100 per 10 pages over 20) | $3 |
| Minimum charge per operation | 100 | $1 |
| Plan credits a month | 1,000 / 2,500 / 5,000 | Starter / Business / Team |
| Signing reward per signer (requester and signer) | 100 each, max 2 signers | $1 each |

Local prices per 100 credits: CA$1.40, £0.75, A$1.55. Founder Admin enters rates as the price of 100
credits so fractional-cent currencies stay exact. Staging balances bought during the short $1-per-credit
period were not converted.
