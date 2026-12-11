# Document Tools (staging only)

Document Tools is a new product module: merge, split, organize (reorder, rotate, delete, extract)
and compress PDFs, then save the result to Documents or send it for signature. **It is built for
staging only.** Nothing here may reach production without the founder's explicit approval.

## Status by milestone

| Milestone                        | Status                          | Notes                                                                                    |
| -------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| 1. Foundation                    | Done                            | Sessions, operations, versioned working files, flags, shared workspace UI                |
| 2. Organize tools + compress     | Done                            | Merge, split, reorder, rotate, delete, extract, compress                                 |
| 3. PDF editor and form filling   | Not started (flag off)          | `pdf_editor_enabled`                                                                     |
| 4. Conversion                    | Not started (flag off)          | Word to PDF needs an Office converter (LibreOffice worker or a paid API): needs approval |
| 5. Document Credits and checkout | Not started (flags off)         | Tools are free in the preview; signing credits are never used                            |
| 6. Signing integration           | Done (save, Send for Signature) | Result becomes a new unsigned document, then the normal wizard                           |
| 7. OCR, protect, redaction, etc. | Not started (flags off)         | OCR needs a provider; redaction must remove content, never draw boxes                    |
| 8. AI tools                      | Not started (flag off)          | Needs approved provider, limits and consent                                              |
| 9. Founder Admin tabs            | Not started                     | Operation rows already hold the metadata for usage, cost and failure reports             |
| 10. Staging verification         | Unit + end-to-end tests         | `packages/core/test/document-tools.test.ts`, `apps/web/e2e/document-tools.spec.ts`       |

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
  module's code and run migration `0039_document_tools` on production.** The flags would stay off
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

`0039_document_tools.sql` adds both tables and their row-level security. Its number skips 0037 and
0038, which open pull requests already use. If those merge into the staging branch later with an
older journal timestamp, the build stops with "Migrations were skipped"; re-date their journal
entries after this one (see `migrations.md`).
