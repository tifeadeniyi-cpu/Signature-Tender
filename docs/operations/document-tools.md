# Document Tools (staging only)

Document Tools is a new product module: merge, split, organize (reorder, rotate, delete, extract)
and compress PDFs, then save the result to Documents or send it for signature. **It is built for
staging only.** Nothing here may reach production without the founder's explicit approval.

## Status by milestone

| Milestone                        | Status                                         | Notes                                                                              |
| -------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1. Foundation                    | Done                                           | Sessions, operations, versioned working files, flags, shared workspace UI          |
| 2. Organize tools + compress     | Done                                           | Merge, split, reorder, rotate, delete, extract, compress                           |
| 3. PDF editor and form filling   | Editor done; form filling not started          | See Expansion below                                                                |
| 4. Conversion                    | Done (Office via Adobe, mock until configured) | See Expansion below                                                                |
| 5. Document Credits and checkout | Done on staging                                | Credits reserve/redeem/release, Pay Once                                           |
| 6. Signing integration           | Done (save, Send for Signature)                | Result becomes a new unsigned document, then the normal wizard                     |
| 7. OCR, protect, redaction, etc. | Done                                           | OCR via Adobe (mock until configured); true redaction                              |
| 8. AI tools                      | Done (beta)                                    | OpenAI, mock until configured; consent and limits                                  |
| 9. Founder Admin tabs            | Done                                           | `/admin/document-tools`                                                            |
| 10. Staging verification         | Unit + end-to-end tests                        | `packages/core/test/document-tools.test.ts`, `apps/web/e2e/document-tools.spec.ts` |

## Staging isolation check (2026-12-11)

Staging is `https://staging.signaturetender.com`: the Vercel Preview of git branch
`claude/project-thread-an3qsm` with branch-scoped variables (see `staging.md`).

| Check                                                     | Result                                                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Staging environment identified                         | Yes: branch above, domain above, `APP_ENV=staging`                                                                                             |
| 2. Database separate                                      | Yes: Neon branch `staging` (`br-polished-smoke-bb46ai3y`), schema-only, own passwords                                                          |
| 3. File storage separate                                  | Yes: storage endpoint and keys of the staging Neon branch (bucket name `st-documents` is the same, the store is not)                           |
| 4. Non-production Stripe credentials                      | Yes: `sk_test_` key and the test-mode webhook `signature-tender-staging`                                                                       |
| 5. Staging webhooks cannot change production entitlements | Yes: test-mode events go only to the staging endpoint, which writes to the staging database                                                    |
| 6. Email in test or sandbox mode                          | **Gap.** Staging sends real email through Resend with the production sender. Use only addresses you own. A sandbox key would close this.       |
| 7. Analytics cannot contaminate production revenue        | Yes for revenue (separate database). Document Tools sends no document content to analytics.                                                    |
| 8. Background workers cannot process production documents | Yes: processing runs inside the staging deployment against the staging database and storage. **Gap:** `CRON_SECRET` is shared with production. |
| 9. Cross-environment access prevented                     | Yes for data (separate database and auth secret). Accounts do not carry over.                                                                  |

Other gaps found:

- **Generic Preview deployments (any other branch) still use the production database and storage.**
  Do not use those for Document Tools testing. A preview build also runs migrations, so a branch
  with Document Tools migrations must never get a generic preview. This is why the work lives on
  the staging branch.
- `WEBHOOK_SECRETS_KEY` is set for Production only, so outgoing integration webhooks cannot be
  configured on staging.
- The staging branch has an open pull request into `main` (#55). **Merging it would ship this
  module's code and run migration `0040_document_tools` on production.** The flags would stay off
  there, but the founder must approve before that PR is merged.

## Production safety

- Flags are seeded `enabled: true` with `environments: ['development', 'test', 'staging']`, so they
  read as off in production even if the code ships. Unbuilt tools are seeded `enabled: false`.
- When `document_tools_enabled` is off, the menu item is hidden and every page and API returns 404.
- No public landing pages were added. All Document Tools pages are inside `/app` (noindex), and
  staging sends `X-Robots-Tag: noindex` on every response.
- No production Stripe prices, plans or credit balances are touched.

## How it works

- `document_tool_sessions`: one person's work in one tool. Holds references to working files
  (storage key, SHA-256, size, pages), draft settings and the latest result. Row-level security:
  only the creator, while they can create documents in the workspace.
- `document_tool_operations`: one row per run. Metadata only (file counts, bytes, pages, duration,
  estimated cost, credits, failure category and a reference). Never document text.
- Working files live under `ws/<workspace>/tools/<session>/` in private storage, are never
  overwritten, and are checked against their hash on every read. They are removed after
  `document_tools.limits.retentionHours` (24) when the person next opens Document Tools, when the
  session is deleted, or when a new run replaces a result.
- **Signed documents are never edited.** "Use one of your documents" copies the document's
  uploaded file into the session. The result is saved as a new, unsigned document; the original,
  its signed copy, certificate and audit trail are untouched.
- Processing uses `pdf-lib` (already a dependency) inside the request, with Vercel's time and
  memory limits. Pages are copied, not re-rendered, so quality is kept.
- Compression: low rebuilds the file and deflates uncompressed streams. Balanced and high also
  re-encode large JPEG photos (RGB or gray) at lower resolution and quality with `jpeg-js`. Text and
  vectors are never rasterized. If the result is not smaller, the original bytes are kept.
- Failed runs record a failure category and a reference, charge nothing, and leave no files.
- Limits (`app_config` key `document_tools.limits`): 20 files, 60 MB and 500 pages per session;
  per-file limits reuse `limits.max_upload_mb` and `limits.max_pages`.

## Testing on staging

1. Sign up on staging with an email you own.
2. Open **Document Tools** in the sidebar.
3. Merge two PDFs, split one by ranges, organize pages, compress a PDF with photos.
4. Choose **Send for Signature** on a result: it opens the normal signing wizard.
5. Check **Recent Activity**.

Do not upload real customer documents to staging.

## Migrations

`0040_document_tools.sql` adds both tables and their row-level security. Its number skips 0037 and
0038, which open pull requests already use. If those merge into the staging branch later with an
older journal timestamp, the build stops with "Migrations were skipped"; re-date their journal
entries after this one (see `migrations.md`).

---

## Expansion (December 2026): 11 tools, providers, charging

The Document Tools expansion: 11 core tools in three categories plus AI tools (beta). Built and
switched on in development, test and staging only. Production flags stay off until the founder
approves.

### Tools and who processes them

| Tool                                                                                                                                                             | Slug                            | Processing                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create PDF (images, Office, PDFs combined)                                                                                                                       | `create-pdf`                    | In-house (pdf-lib) for images/PDF; Adobe for Office files                                                                                                                    |
| Convert to PDF                                                                                                                                                   | `convert-to-pdf`                | In-house for images; Adobe for Word/Excel/PowerPoint                                                                                                                         |
| Convert from PDF                                                                                                                                                 | `convert-from-pdf`              | In-house for PNG/JPG/text (PDF.js + @napi-rs/canvas); Adobe for Word/Excel/PowerPoint                                                                                        |
| Make Searchable (OCR)                                                                                                                                            | `ocr`                           | Adobe                                                                                                                                                                        |
| Edit PDF (add text, shapes, images, drawing, highlights, checkmarks)                                                                                             | `edit`                          | In-house (pdf-lib). Does **not** edit existing text.                                                                                                                         |
| Merge, Split, Reorder/Rotate/Delete/Extract pages                                                                                                                | `merge`, `split`, `organize`, … | In-house                                                                                                                                                                     |
| Compress                                                                                                                                                         | `compress`                      | In-house                                                                                                                                                                     |
| Protect / Unlock (AES-256)                                                                                                                                       | `protect`                       | In-house (qpdf compiled to WebAssembly)                                                                                                                                      |
| Add Watermark, Add Page Numbers                                                                                                                                  | `watermark`, `page-numbers`     | In-house (pdf-lib)                                                                                                                                                           |
| Redact PDF                                                                                                                                                       | `redact`                        | In-house: redacted pages are rebuilt from a rendered image with the areas painted black, metadata dropped, then verified by text extraction. Never a box on top of the text. |
| AI tools (summarize, chat, compare, extract, explain, clauses, dates, obligations, generate, rewrite, grammar, translate, field and signature-field suggestions) | `ai-*`                          | OpenAI (Responses API, `store: false`, default model `gpt-5.4-mini`)                                                                                                         |

Without credentials, provider tools run against a **clearly labelled mock** outside production
(outputs carry a "SAMPLE OUTPUT" banner; runs are never charged). In production without
credentials those tools show as not available. There is no fallback between environments.

### Charging

- Cost is shown before every run (`POST /api/tools/sessions/:id/quote`).
- Credits: reserved when processing starts, redeemed only after the result is stored, released on
  any failure. A client `runId` per click makes retries safe (no double processing or charge).
- Pay Once: a `tool_operation` payment (Stripe test mode on staging) for one run of one session,
  priced per tool in Founder Admin → Document Tools. Used by exactly one successful run.
- Insufficient credits → "Need More Credits?" dialog; checkout returns to the same session.
- Provider tools add a page surcharge above the included pages (Founder Admin).
- Provider cost is recorded per call in `provider_usage`, separate from customer credits;
  profitability by tool is in Founder Admin.

### Privacy and safety

- Credentials only from server environment variables; never sent to the browser or logged.
- Operation records hold metadata only (sizes, pages, timings, costs). Passwords are never stored.
- AI runs need an explicit consent checkbox; only extracted text is sent, capped by the admin
  setting; results are labelled for review and not legal advice.
- Originals and signed documents are never changed; every result is a new file, and saving creates
  a new unsigned document. Working files expire after 24 hours.
- Spending guard: daily/monthly limits, alerts at 50/75/90/100 %, automatic suspension at hard
  limits, per-tool enable/disable.

### Provider activation checklist (founder)

Nothing here has been purchased or signed up for. To activate each provider on **staging**:

**Adobe PDF Services** (Office ↔ PDF, OCR)

1. Create an Adobe Developer Console project with PDF Services API on the **free tier (500
   document transactions/month)**. Do not choose a paid plan.
2. Review Adobe's data retention terms and commercial terms before any production use.
3. In Vercel → Project → Settings → Environment Variables, **Preview (staging branch) only**, add
   `PDF_SERVICES_CLIENT_ID` and `PDF_SERVICES_CLIENT_SECRET` (mark as Sensitive). Redeploy.
4. Founder Admin → Document Tools → Adobe PDF Services → **Test connection** (uses no transaction).
5. Keep the monthly transaction limit at 500 with "Suspend at hard limit" on.

**OpenAI** (AI tools)

1. Create an API key in a project with a **monthly budget cap** set in the OpenAI dashboard.
2. Review OpenAI's data usage and retention policy for API data before production use.
3. Add `OPENAI_API_KEY` (Sensitive) and optionally `OPENAI_MODEL=gpt-5.4-mini` to the staging
   Preview environment. Redeploy.
4. Founder Admin → Document Tools → OpenAI: enter current per-million token prices so cost and
   margin are tracked, keep daily/monthly limits, **Test connection**.

**Before any production use**

- Open-source licence review: pdf-lib (MIT), PDF.js (Apache-2.0), @napi-rs/canvas (MIT),
  qpdf (Apache-2.0) via @neslinesli93/qpdf-wasm (check package licence), jszip (MIT/GPLv3 dual — use
  under MIT).
- Approve service credit costs and Pay Once prices; approve enabling the production flags
  (`pdf_editor_enabled`, `pdf_conversion_enabled`, `pdf_ocr_enabled`, `pdf_redaction_enabled`,
  `ai_document_tools_enabled`).

### Code map

- `packages/core/src/document-tools/` — catalog, engine (new tools), convert, overlay, protect,
  redact, render, ai, service (sessions, charging, favorites, continue, admin).
- `packages/core/src/providers/` — settings, Adobe and OpenAI clients, usage guard and logging,
  admin dashboard.
- Migration `0050_document_tools_expansion.sql`.
- Web: `app/app/tools/*`, `app/api/tools/*`, `app/admin/document-tools`.
- Tests: `packages/core/test/document-tools-expansion.test.ts`,
  `apps/web/e2e/document-tools-expansion.spec.ts`.
