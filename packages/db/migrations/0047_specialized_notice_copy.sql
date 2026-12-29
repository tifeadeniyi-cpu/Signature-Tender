-- Removes the "DRAFT: pending attorney review." prefix from the specialized-documents notice that
-- senders confirm before a live send. The categories and confirmation wording are unchanged; the
-- version changes so the evidence log records which wording a sender confirmed.
UPDATE app_config
SET value = jsonb_set(
      jsonb_set(value, '{intro}', to_jsonb(regexp_replace(value->>'intro', '^DRAFT:[^.]*\.\s*', ''))),
      '{version}', '"2026-12-29"'::jsonb),
    updated_at = now()
WHERE key = 'legal.specialized_documents'
  AND value->>'intro' LIKE 'DRAFT:%';
