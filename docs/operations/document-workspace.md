# Document Workspace (staging only)

Chain several Document Tools on one upload: upload once, add tools in order, configure each,
run one step or the whole workflow, and get every result without uploading again. Built on top of
Document Tools (`document-tools.md`): every step runs through the same `runTool`, so processing,
credit charging, idempotent retries and usage records are the existing ones.

**Staging only.** Flag `document_workspace_enabled` is on for development, test and staging. The
branch `claude/project-thread-zbukya` has Vercel deployments switched off in `apps/web/vercel.json`,
because a generic preview would run this branch's migrations on the production database.
Test it on staging after it is merged into the staging branch.

## Model

| Table                       | What it holds                                                                  |
| --------------------------- | ------------------------------------------------------------------------------ |
| `document_workflows`        | Owner, title, originals (`sources`, never overwritten), screen state, revision |
| `document_workflow_steps`   | Position, tool, settings (never passwords), input, its tool session, results   |
| `document_workflow_presets` | Saved tool lists (personal or shared with the workspace), no files             |

`document_tool_operations.workflow_id` / `workflow_step_id` link each run to its workflow, so the
Sales & Usage Ledger can show one usage line per executed step.

Row-level security: workflows and steps only for their creator while they can create documents in
the workspace; presets readable by the workspace when shared.

## Rules the engine enforces

- **Derived state.** A step is "completed" only while its stored fingerprint (tool, settings and
  exact input hashes) matches. Change an earlier step and later results show "needs a new run".
- **No double charges.** A current step is skipped by Run Entire Workflow; the same `runId` never
  charges twice; credits are reserved, charged only after the result is stored, released on
  failure.
- **Approved price.** The client sends `maxCredits` (the price shown). A higher quote is refused
  with `quote_changed`, before anything is reserved.
- **Several outputs.** After Split, the next step needs an explicit choice of file(s).
- **Order checks.** Send for Signature must be last; PDF tools after a Word/Excel/PowerPoint output
  are "incompatible" with a suggestion to add Convert to PDF.
- **Passwords** are stripped from saved settings and supplied when the step runs.
- **Send for Signature** saves the final result as a new, unsigned document and opens the
  existing wizard. It is billed there, once, when the request is actually sent.
- **Partial failure.** Earlier results stay; the failed step shows its reason and can be retried.

## API (`/api/tools/workflows`)

| Method and path                        | Purpose                                                        |
| -------------------------------------- | -------------------------------------------------------------- |
| `GET /`, `POST /`                      | History; start (tools, preset or library document)             |
| `GET/PATCH/DELETE /:id`                | View with states, prices, gallery; autosave (revision); delete |
| `POST/DELETE /:id/sources`             | Add (upload or `documentId`) or remove an original             |
| `POST/DELETE /:id/steps/:stepId/files` | Extra files for one step (Merge)                               |
| `POST /:id/run`                        | Run one step `{ stepId, runId, maxCredits?, secrets? }`        |
| `GET /:id/files/:fileId`               | Original, input or result (inline or `?download=1`)            |
| `POST /:id/save`                       | Save result as a document, or `forSigning` for the wizard      |
| `POST /:id/preset`, `POST /:id/branch` | Save as preset; start a new workflow from a version            |
| `GET /api/tools/workflow-presets`      | Built-in and saved presets                                     |

Limits: `app_config` `document_workflows.limits` (`maxSteps` 10, `retentionDays` 7).

## Prices

Staging baseline = the founder's schedule of 2026-12-12 (Create PDF 100, Merge 50, Split 50,
Edit 100, Compress 100, Convert to PDF 100, Convert from PDF 200, Protect 200, Watermark 50,
Redact 100, Send for Signature 200, OCR 300). Founder Admin → Document Credits overrides them.
Reorder Pages and other tools keep their earlier staging rate until the founder sets one.

## Migration

`0052_document_workflows.sql`. Renumber at merge time: production already used 0040-0043 for
other work, and the staging branch's own 0040-0051 need renumbering too.
