# Staging

Staging is a full copy of the app for testing checkout and other flows end to end without touching
real customers, real files or real money.

| Piece    | Staging                                                                | Production                      |
| -------- | ---------------------------------------------------------------------- | ------------------------------- |
| Address  | https://staging.signaturetender.com                                    | https://signaturetender.com     |
| Code     | Vercel Preview of the git branch named below                           | `main`                          |
| Database | Neon branch `staging` (`br-polished-smoke-bb46ai3y`), schema-only copy | Neon branch `main`              |
| Files    | Bucket `st-documents` on the `staging` Neon branch                     | Bucket `st-documents` on `main` |
| Auth     | Its own `BETTER_AUTH_SECRET`; accounts do not carry over               | Production secret               |
| Stripe   | Test mode only (`sk_test_...`), its own webhook endpoint               | See RELEASE_CHECKLIST.md        |
| Email    | Real emails through Resend (same sender). Use addresses you own.       | Same                            |
| APP_ENV  | `staging` (shows the "Staging environment" banner, noindex everywhere) | `production`                    |

## How it is wired

Staging is not a separate Vercel project. It is the Preview environment of `signature-tender` with
**branch-scoped** environment variables. Vercel uses a branch-scoped variable instead of the general
Preview one with the same name, so only builds of the staging branch get them:

- `DATABASE_URL` (role `st_app`, pooled host) and `DATABASE_URL_OWNER` (owner, direct host) point at
  the Neon `staging` branch. Its passwords were reset, so they differ from production.
- `BETTER_AUTH_URL=https://staging.signaturetender.com` and a separate `BETTER_AUTH_SECRET`.
- `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` for the staging branch's storage
  (credential `vercel-signature-tender-staging-env`).
- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (test mode), added by the owner.

The domain `staging.signaturetender.com` is attached to the project with the same git branch, so it
always serves that branch's latest deployment. DNS: `staging` CNAME `cname.vercel-dns.com`.

Staging branch today: `claude/project-thread-an3qsm`. To move staging to another branch, re-create the
branch-scoped variables and the domain's git branch for the new name.

## What the database holds

The `staging` Neon branch was created with Neon's schema-only option, so no customer rows were
copied. These were copied from production on 2026-12-09 so staging mirrors live billing:

- `drizzle.__drizzle_migrations` (so builds apply only newer migrations)
- `prices`, `subscription_plans`, `feature_flags`, `referral_programs`

Everything else (`app_config`, roles and permissions) comes from the seed that runs on every build.
`billing.complimentary_workspaces` is not copied, so nobody signs for free on staging.

Production prices are not read live. If prices change in production, copy them again, or change them
on staging first to try them out.

## Stripe test mode

1. In Stripe, use a sandbox (recommended: a separate "Signature Tender staging" sandbox, so staging
   events never reach the production webhook).
2. Add a webhook endpoint `https://staging.signaturetender.com/api/stripe/webhook` with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.finalized`, `invoice.paid`,
   `invoice.payment_failed`, `invoice.voided`, `charge.refunded`, `charge.dispute.created`,
   `payment_method.detached`.
3. In Vercel, add `STRIPE_SECRET_KEY` (the sandbox's `sk_test_...`) and `STRIPE_WEBHOOK_SECRET` (the
   endpoint's `whsec_...`) as Sensitive, Preview, scoped to the staging branch. Redeploy staging.
4. Pay with test cards, for example `4242 4242 4242 4242`, any future date, any CVC.

Never put an `sk_live_` key on staging.

## Testing checkout end to end

1. Sign up on staging with an email you can read (accounts are separate from production).
2. Billing & Credits: buy a credit pack with `4242 4242 4242 4242`. The credit balance should rise
   after Stripe's webhook arrives (a few seconds).
3. Send a document to yourself; one credit is spent.
4. Signature Studio: buy a design for $0.99 and download it.
5. Declines: `4000 0000 0000 0002`. 3-D Secure: `4000 0027 6000 3184`.
6. Check the Stripe dashboard (sandbox) for the payments and webhook deliveries.

## Rules

- Do not upload real customer documents to staging.
- Generic Preview deployments (other branches) still use the production database. See finding 1 in
  `infrastructure-review.md`. Do not give staging testers access to those.
- Resetting staging: run migrations on a fresh schema-only branch and repeat the copy above, or
  ask Claude to do it. Do not reset by copying production data.
