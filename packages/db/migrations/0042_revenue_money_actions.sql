-- Transactions & Revenue, staff money actions: a hash-chained action log, finance alerts and
-- reconciliation runs. Only the billing system writes these tables, and staff code reaches the
-- billing system only after st_admin_require_perm('revenue.manage' or 'revenue.view').
CREATE TABLE "revenue_admin_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"action" text NOT NULL,
	"target_ref" text,
	"sale_id" uuid,
	"workspace_id" uuid,
	"stripe_object" text,
	"amount_cents" integer,
	"currency" text,
	"reason" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_user_id" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prev_hash" text DEFAULT '' NOT NULL,
	"hash" text DEFAULT '' NOT NULL,
	CONSTRAINT "revenue_admin_actions_reason" CHECK (length(btrim("revenue_admin_actions"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "revenue_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"severity" text DEFAULT 'warning' NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"sale_id" uuid,
	"target_ref" text,
	"status" text DEFAULT 'open' NOT NULL,
	"assigned_to" text,
	"dedupe_key" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	CONSTRAINT "revenue_alerts_kind" CHECK ("revenue_alerts"."kind" in ('flagged','reconciliation','refund_failed','dispute_due','payment_failures','webhook_backlog','chain_broken')),
	CONSTRAINT "revenue_alerts_severity" CHECK ("revenue_alerts"."severity" in ('info','warning','critical')),
	CONSTRAINT "revenue_alerts_status" CHECK ("revenue_alerts"."status" in ('open','acknowledged','resolved','dismissed'))
);
--> statement-breakpoint
CREATE TABLE "revenue_reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"checked" integer DEFAULT 0 NOT NULL,
	"exceptions" integer DEFAULT 0 NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"triggered_by" text
);
--> statement-breakpoint
ALTER TABLE "revenue_admin_actions" ADD CONSTRAINT "revenue_admin_actions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_admin_actions" ADD CONSTRAINT "revenue_admin_actions_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_alerts" ADD CONSTRAINT "revenue_alerts_assigned_to_user_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_alerts" ADD CONSTRAINT "revenue_alerts_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_reconciliation_runs" ADD CONSTRAINT "revenue_reconciliation_runs_triggered_by_user_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "revenue_admin_actions_seq_uq" ON "revenue_admin_actions" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "revenue_admin_actions_sale_idx" ON "revenue_admin_actions" USING btree ("sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "revenue_alerts_dedupe_uq" ON "revenue_alerts" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "revenue_alerts_status_idx" ON "revenue_alerts" USING btree ("status","created_at");--> statement-breakpoint

GRANT SELECT, INSERT ON "revenue_admin_actions" TO st_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "revenue_alerts", "revenue_reconciliation_runs" TO st_app;
--> statement-breakpoint
ALTER TABLE "revenue_admin_actions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "revenue_alerts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "revenue_reconciliation_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY revenue_admin_actions_system ON "revenue_admin_actions" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system() AND actor_user_id = st_current_user());
--> statement-breakpoint
CREATE POLICY revenue_alerts_system ON "revenue_alerts" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint
CREATE POLICY revenue_reconciliation_runs_system ON "revenue_reconciliation_runs" FOR ALL TO st_app
  USING (st_is_billing_system()) WITH CHECK (st_is_billing_system());
--> statement-breakpoint

-- The hash of one action row. Fixed field order; jsonb's text form is canonical.
CREATE OR REPLACE FUNCTION st_revenue_action_hash(r revenue_admin_actions) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    r.prev_hash, r.seq::text, r.id::text, r.action, coalesce(r.target_ref, ''), coalesce(r.sale_id::text, ''),
    coalesce(r.workspace_id::text, ''), coalesce(r.stripe_object, ''), coalesce(r.amount_cents::text, ''),
    coalesce(r.currency, ''), r.reason, r.details::text, r.actor_user_id,
    to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')), 'UTF8')), 'hex')
$$;
--> statement-breakpoint
-- Chains each new row to the last one. The lock makes concurrent inserts take turns, and seq is
-- assigned after it so the order of rows is the order of the chain.
CREATE OR REPLACE FUNCTION st_revenue_action_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE last revenue_admin_actions;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('revenue_admin_actions'));
  SELECT * INTO last FROM revenue_admin_actions ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last.seq, 0) + 1;
  NEW.prev_hash := coalesce(last.hash, 'genesis');
  NEW.occurred_at := date_trunc('microseconds', clock_timestamp());
  NEW.hash := st_revenue_action_hash(NEW);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER revenue_admin_actions_chain BEFORE INSERT ON revenue_admin_actions
  FOR EACH ROW EXECUTE FUNCTION st_revenue_action_chain();
--> statement-breakpoint
CREATE TRIGGER revenue_admin_actions_append_only BEFORE UPDATE OR DELETE ON revenue_admin_actions
  FOR EACH ROW EXECUTE FUNCTION st_append_only();
--> statement-breakpoint
CREATE TRIGGER revenue_admin_actions_no_truncate BEFORE TRUNCATE ON revenue_admin_actions
  FOR EACH STATEMENT EXECUTE FUNCTION st_append_only();
--> statement-breakpoint

-- Recomputes the whole chain. Returns the first broken row's seq (or a gap), or null when intact.
CREATE OR REPLACE FUNCTION st_revenue_action_chain_check() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r revenue_admin_actions; prev text := 'genesis'; n int := 0; expect int := 1;
BEGIN
  IF NOT st_is_platform_admin() OR NOT st_admin_has('revenue.view') THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  FOR r IN SELECT * FROM revenue_admin_actions ORDER BY seq LOOP
    IF r.seq <> expect OR r.prev_hash <> prev OR r.hash <> st_revenue_action_hash(r) THEN
      RETURN jsonb_build_object('intact', false, 'rows', n, 'broken_at', r.seq);
    END IF;
    prev := r.hash; n := n + 1; expect := expect + 1;
  END LOOP;
  RETURN jsonb_build_object('intact', true, 'rows', n, 'broken_at', NULL);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_revenue_action_hash(revenue_admin_actions), st_revenue_action_chain(),
  st_revenue_action_chain_check() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_revenue_action_hash(revenue_admin_actions), st_revenue_action_chain_check() TO st_app;
--> statement-breakpoint

-- What a refund of one sale would involve: how much can still be refunded, and what it would
-- take back (credits, a Signature Studio download right). For the refund form; manage only.
CREATE OR REPLACE FUNCTION st_admin_revenue_refund_context(p_sale uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.manage', 'revenue_refund');
  SELECT * INTO s FROM st_rev_sales() x WHERE x.id = p_sale;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT jsonb_build_object(
    'id', s.id, 'ref', st_rev_txn_ref(s.id), 'source', s.source, 'product', s.product,
    'category', s.category, 'status', s.status, 'paid', s.paid, 'amount', s.amount_cents,
    'currency', s.currency, 'occurred_at', s.occurred_at, 'payment_intent', s.stripe_payment_intent_id,
    'workspace_id', s.workspace_id,
    'account', coalesce(st_rev_org_ref(s.workspace_id), st_rev_user_ref(s.owner_user_id)),
    'refunded', coalesce((SELECT sum(r.amount_cents) FROM st_rev_refunds() r WHERE r.sale_id = s.id AND r.status = 'succeeded'), 0),
    'pending', coalesce((SELECT sum(r.amount_cents) FROM payment_refunds r
      WHERE (r.payment_id = s.id OR r.studio_purchase_id = s.id) AND r.status IN ('requested', 'pending', 'requires_action')), 0),
    'open_dispute', EXISTS (SELECT 1 FROM st_rev_disputes() d WHERE d.sale_id = s.id AND d.outcome = 'open'),
    'lost_dispute', EXISTS (SELECT 1 FROM st_rev_disputes() d WHERE d.sale_id = s.id AND d.outcome = 'lost'),
    'credits', s.credits,
    'credits_reversed', coalesce((SELECT -sum(c.delta) FROM credit_ledger c WHERE c.payment_id = s.id AND c.entry_type = 'reversal'), 0),
    'purchased_balance', CASE WHEN s.workspace_id IS NULL THEN NULL ELSE
      (SELECT coalesce(sum(c.delta), 0) FROM credit_ledger c WHERE c.workspace_id = s.workspace_id AND c.bucket = 'purchased') END,
    'entitlement_active', CASE WHEN s.source = 'studio' THEN
      EXISTS (SELECT 1 FROM signature_entitlements e WHERE e.purchase_id = s.id AND e.access_status = 'active') END,
    'livemode', (SELECT bool_or(c.livemode) FROM payment_charges c WHERE c.payment_id = s.id OR c.studio_purchase_id = s.id),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('amount', r.amount_cents, 'status', r.status, 'origin', r.origin,
        'requested_at', r.requested_at, 'processed_at', r.processed_at, 'failure', r.failure_reason) ORDER BY r.requested_at DESC)
      FROM payment_refunds r WHERE r.payment_id = s.id OR r.studio_purchase_id = s.id), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('at', a.occurred_at, 'action', a.action, 'amount', a.amount_cents,
        'reason', a.reason, 'by', (SELECT u.name FROM "user" u WHERE u.id = a.actor_user_id)) ORDER BY a.seq)
      FROM revenue_admin_actions a WHERE a.sale_id = s.id), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint
-- Resolves an organization reference (ORG-…, at least 8 characters) to exactly one workspace.
CREATE OR REPLACE FUNCTION st_admin_revenue_org(p_ref text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE hits uuid[]; ws uuid;
BEGIN
  PERFORM st_admin_require_perm('revenue.manage', 'revenue_credit_adjustment');
  IF p_ref IS NULL OR upper(p_ref) NOT LIKE 'ORG-%' OR length(p_ref) < 12 THEN RETURN NULL; END IF;
  SELECT array_agg(w.id) INTO hits FROM workspaces w WHERE md5(w.id::text) LIKE lower(substr(p_ref, 5)) || '%';
  IF coalesce(array_length(hits, 1), 0) <> 1 THEN
    RETURN jsonb_build_object('matches', coalesce(array_length(hits, 1), 0));
  END IF;
  ws := hits[1];
  RETURN jsonb_build_object('matches', 1, 'workspace_id', ws, 'ref', st_rev_org_ref(ws),
    'balances', (SELECT coalesce(jsonb_object_agg(b, n), '{}'::jsonb) FROM
      (SELECT c.bucket::text AS b, sum(c.delta) AS n FROM credit_ledger c WHERE c.workspace_id = ws GROUP BY c.bucket) q),
    'recent', coalesce((SELECT jsonb_agg(jsonb_build_object('at', a.occurred_at, 'action', a.action, 'amount', a.amount_cents,
        'reason', a.reason, 'details', a.details) ORDER BY a.seq DESC)
      FROM (SELECT * FROM revenue_admin_actions a WHERE a.workspace_id = ws ORDER BY seq DESC LIMIT 10) a), '[]'::jsonb));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_admin_revenue_refund_context(uuid), st_admin_revenue_org(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_admin_revenue_refund_context(uuid), st_admin_revenue_org(text) TO st_app;
--> statement-breakpoint
-- Whether a sale exists, for flagging (staff with revenue.view).
CREATE OR REPLACE FUNCTION st_admin_revenue_sale_exists(p_sale uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT st_is_platform_admin() AND st_admin_has('revenue.view')
    AND (EXISTS (SELECT 1 FROM payments WHERE id = p_sale) OR EXISTS (SELECT 1 FROM signature_purchases WHERE id = p_sale))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_admin_revenue_sale_exists(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_admin_revenue_sale_exists(uuid) TO st_app;
--> statement-breakpoint

-- Reconciliation: compares our purchase records with the Stripe records the webhook stored and
-- with the credit ledger, and raises one alert per exception (re-runs never duplicate an open
-- alert). Runs from the daily job (billing system) or on demand by staff with revenue.view.
-- p_stripe carries the Stripe-side check done by the app (charges Stripe has that we lack).
CREATE OR REPLACE FUNCTION st_revenue_reconcile(p_stripe jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  run_id uuid; staff text := NULL; n_checked int := 0; n_exc int := 0; chain jsonb; x record;
  v_details jsonb := '{}'::jsonb;
BEGIN
  IF st_is_billing_system() AND st_current_user() IS NULL THEN
    NULL;
  ELSIF st_is_platform_admin() AND st_admin_has('revenue.view') THEN
    staff := st_current_user();
    PERFORM st_admin_require_perm('revenue.view', 'revenue_reconcile');
  ELSE
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  INSERT INTO revenue_reconciliation_runs (triggered_by) VALUES (staff) RETURNING id INTO run_id;

  CREATE TEMP TABLE _exc (kind text, severity text, title text, detail text, sale_id uuid, ref text, key text) ON COMMIT DROP;

  -- 1. Paid purchases older than a day with no Stripe charge recorded (fees and receipts missing).
  INSERT INTO _exc
  SELECT 'reconciliation', 'info', st_rev_txn_ref(s.id) || ' has no Stripe charge record',
    'Paid, but the charge (fee, receipt, card brand) was never recorded. The next Stripe event or a manual sync fills it in.',
    s.id, st_rev_txn_ref(s.id), 'no_charge:' || s.id
  FROM st_rev_sales() s
  WHERE s.paid AND s.amount_cents > 0 AND s.occurred_at < now() - interval '1 day' AND s.occurred_at > now() - interval '90 days'
    AND NOT EXISTS (SELECT 1 FROM payment_charges c WHERE c.payment_id = s.id OR c.studio_purchase_id = s.id);

  -- 2. Charge amount differs from what the purchase says was paid.
  INSERT INTO _exc
  SELECT 'reconciliation', 'warning', st_rev_txn_ref(s.id) || ': charged amount differs from the purchase',
    format('Stripe charged %s %s; our purchase record says %s %s.', c.amount_cents, c.currency, s.amount_cents, s.currency),
    s.id, st_rev_txn_ref(s.id), 'amount:' || s.id
  FROM st_rev_sales() s
  JOIN LATERAL (SELECT sum(amount_cents) AS amount_cents, max(upper(currency)) AS currency FROM payment_charges c
                WHERE (c.payment_id = s.id OR c.studio_purchase_id = s.id) AND c.status = 'succeeded') c ON c.amount_cents IS NOT NULL
  WHERE s.paid AND (c.amount_cents <> s.amount_cents OR c.currency <> s.currency);

  -- 3. Refund total on the purchase differs from the Stripe-confirmed refunds recorded.
  INSERT INTO _exc
  SELECT 'reconciliation', 'warning', st_rev_txn_ref(s.id) || ': refund totals disagree',
    format('Purchase shows %s refunded; confirmed refund records add up to %s.', s.refunded_cents, r.total),
    s.id, st_rev_txn_ref(s.id), 'refund_total:' || s.id
  FROM st_rev_sales() s
  JOIN LATERAL (SELECT sum(amount_cents) AS total FROM payment_refunds r
                WHERE (r.payment_id = s.id OR r.studio_purchase_id = s.id) AND r.status = 'succeeded') r ON r.total IS NOT NULL
  WHERE r.total <> s.refunded_cents;

  -- 4. Staff refunds still waiting for Stripe after an hour.
  INSERT INTO _exc
  SELECT 'refund_failed', 'warning', st_rev_txn_ref(coalesce(r.payment_id, r.studio_purchase_id)) || ': refund not confirmed by Stripe',
    format('Requested %s; status is still %s.', to_char(r.requested_at, 'YYYY-MM-DD HH24:MI "UTC"'), r.status),
    coalesce(r.payment_id, r.studio_purchase_id), st_rev_txn_ref(coalesce(r.payment_id, r.studio_purchase_id)), 'refund_stale:' || r.id
  FROM payment_refunds r
  WHERE r.status IN ('requested', 'pending', 'requires_action') AND r.requested_at < now() - interval '1 hour';

  -- 5. Disputes whose evidence deadline is within three days with no evidence submitted.
  INSERT INTO _exc
  SELECT 'dispute_due', CASE WHEN d.evidence_due_by < now() + interval '1 day' THEN 'critical' ELSE 'warning' END,
    'Dispute ' || d.id || ': evidence due ' || to_char(d.evidence_due_by, 'Mon DD HH24:MI "UTC"'),
    format('%s %s, reason %s. Submit evidence in Stripe before the deadline or the dispute is lost.', d.amount_cents, d.currency, coalesce(d.reason, 'unknown')),
    coalesce(d.payment_id, d.studio_purchase_id), d.id, 'dispute_due:' || d.id
  FROM payment_disputes d
  WHERE d.status IN ('needs_response', 'warning_needs_response') AND NOT d.evidence_submitted
    AND d.evidence_due_by IS NOT NULL AND d.evidence_due_by < now() + interval '3 days';

  -- 6. Paid credit purchases whose credits never reached the ledger.
  INSERT INTO _exc
  SELECT 'reconciliation', 'critical', st_rev_txn_ref(p.id) || ': credits not granted',
    format('Paid for %s credits but the ledger has no purchase entry.', p.credits),
    p.id, st_rev_txn_ref(p.id), 'no_grant:' || p.id
  FROM payments p
  WHERE p.status IN ('paid', 'partially_refunded') AND p.credits > 0 AND p.kind = 'credits'
    AND p.paid_at < now() - interval '15 minutes'
    AND NOT EXISTS (SELECT 1 FROM credit_ledger c WHERE c.payment_id = p.id AND c.entry_type = 'purchase');

  -- 7. Any workspace with a negative balance in a bucket.
  INSERT INTO _exc
  SELECT 'reconciliation', 'critical', st_rev_org_ref(q.workspace_id) || ': negative ' || q.bucket || ' credit balance',
    format('Balance is %s.', q.bal), NULL, st_rev_org_ref(q.workspace_id), 'negative:' || q.workspace_id || ':' || q.bucket
  FROM (SELECT workspace_id, bucket::text, sum(delta) AS bal FROM credit_ledger GROUP BY 1, 2) q WHERE q.bal < 0;

  -- 8. Stripe events received but not processed for more than 10 minutes.
  INSERT INTO _exc
  SELECT 'webhook_backlog', 'critical', count(*) || ' Stripe event(s) not processed',
    'Oldest received ' || to_char(min(received_at), 'YYYY-MM-DD HH24:MI "UTC"') || '. Figures may be incomplete until they are processed.',
    NULL, NULL, 'webhook_backlog'
  FROM stripe_events WHERE processed_at IS NULL AND received_at < now() - interval '10 minutes'
  HAVING count(*) > 0;

  -- 9. Failed payments in the last 24 hours well above the usual rate (at least 5 and 3x the
  -- daily average of the previous 14 days).
  INSERT INTO _exc
  SELECT 'payment_failures', 'warning', f.n || ' failed payments in the last 24 hours',
    format('The daily average over the previous 14 days was %s.', round(f.avg14, 1)), NULL, NULL,
    'failures:' || to_char(now(), 'YYYY-MM-DD')
  FROM (SELECT (SELECT count(*) FROM st_rev_sales() WHERE status = 'failed' AND created_at > now() - interval '1 day') AS n,
               (SELECT count(*) / 14.0 FROM st_rev_sales() WHERE status = 'failed' AND created_at > now() - interval '15 days' AND created_at <= now() - interval '1 day') AS avg14) f
  WHERE f.n >= 5 AND f.n >= 3 * greatest(f.avg14, 0.34);

  -- 10. Charges Stripe has that match no purchase of ours (passed in by the app).
  INSERT INTO _exc
  SELECT 'reconciliation', 'critical', 'Stripe charge ' || (c->>'id') || ' matches no purchase',
    format('%s %s on %s. Check it in Stripe; it may be a payment taken outside Signature Tender.', c->>'amount', upper(c->>'currency'), c->>'created'),
    NULL, c->>'id', 'orphan_charge:' || (c->>'id')
  FROM jsonb_array_elements(coalesce(p_stripe->'orphans', '[]'::jsonb)) c;

  -- 11. The staff action log's hash chain.
  chain := (SELECT CASE WHEN bool_and(ok) IS DISTINCT FROM false THEN jsonb_build_object('intact', true)
                   ELSE jsonb_build_object('intact', false, 'broken_at', min(seq) FILTER (WHERE NOT ok)) END
            FROM (SELECT a.seq, a.hash = st_revenue_action_hash(a)
                         AND a.prev_hash = coalesce(lag(a.hash) OVER (ORDER BY a.seq), 'genesis')
                         AND a.seq = row_number() OVER (ORDER BY a.seq) AS ok
                  FROM revenue_admin_actions a) q);
  IF NOT (chain->>'intact')::boolean THEN
    INSERT INTO _exc VALUES ('chain_broken', 'critical', 'Staff money-action log failed its integrity check',
      'Row ' || (chain->>'broken_at') || ' does not match its recorded hash: a past action record was altered.', NULL, NULL, 'chain_broken');
  END IF;

  SELECT count(*) INTO n_exc FROM _exc;
  n_checked := (SELECT count(*) FROM st_rev_sales() WHERE created_at > now() - interval '90 days')
             + coalesce((p_stripe->>'checked')::int, 0);
  INSERT INTO revenue_alerts (kind, severity, title, detail, sale_id, target_ref, dedupe_key, created_by)
  SELECT kind, severity, title, detail, sale_id, ref, key, NULL FROM _exc
  ON CONFLICT (dedupe_key) DO NOTHING;

  v_details := jsonb_build_object('chain', chain, 'stripe_checked', coalesce((p_stripe->>'checked')::int, 0),
    'stripe_error', p_stripe->'error',
    'by_kind', (SELECT coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) FROM (SELECT kind, count(*) AS n FROM _exc GROUP BY kind) q));
  UPDATE revenue_reconciliation_runs SET finished_at = now(), status = 'completed', checked = n_checked,
    exceptions = n_exc, details = v_details WHERE id = run_id;
  RETURN jsonb_build_object('run', run_id, 'checked', n_checked, 'exceptions', n_exc, 'details', v_details);
END $$;
--> statement-breakpoint

-- The Alerts panel: open and recent alerts, the last reconciliation run and the chain status.
CREATE OR REPLACE FUNCTION st_admin_revenue_alerts(p_status text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE out jsonb;
BEGIN
  PERFORM st_admin_require_perm('revenue.view', 'revenue_alerts');
  SELECT jsonb_build_object(
    'counts', (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE status IN ('open', 'acknowledged')),
        'critical', count(*) FILTER (WHERE status IN ('open', 'acknowledged') AND severity = 'critical'))
      FROM revenue_alerts),
    'alerts', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('id', a.id, 'kind', a.kind, 'severity', a.severity, 'title', a.title,
        'detail', a.detail, 'sale_id', a.sale_id, 'ref', a.target_ref, 'status', a.status,
        'assignee', (SELECT u.name FROM "user" u WHERE u.id = a.assigned_to), 'mine', a.assigned_to = st_current_user(),
        'created_by', (SELECT u.name FROM "user" u WHERE u.id = a.created_by),
        'created_at', a.created_at, 'resolved_at', a.resolved_at, 'note', a.resolution_note) AS x
      FROM revenue_alerts a
      WHERE CASE coalesce(p_status, 'open')
              WHEN 'open' THEN a.status IN ('open', 'acknowledged')
              WHEN 'closed' THEN a.status IN ('resolved', 'dismissed')
              ELSE true END
      ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.created_at DESC
      LIMIT 200) q), '[]'::jsonb),
    'last_run', (SELECT jsonb_build_object('started_at', r.started_at, 'finished_at', r.finished_at, 'status', r.status,
        'checked', r.checked, 'exceptions', r.exceptions, 'details', r.details,
        'by', (SELECT u.name FROM "user" u WHERE u.id = r.triggered_by))
      FROM revenue_reconciliation_runs r ORDER BY r.started_at DESC LIMIT 1),
    'actions', coalesce((SELECT jsonb_agg(x) FROM (
      SELECT jsonb_build_object('seq', a.seq, 'at', a.occurred_at, 'action', a.action, 'ref', a.target_ref,
        'amount', a.amount_cents, 'currency', a.currency, 'reason', a.reason,
        'by', (SELECT u.name FROM "user" u WHERE u.id = a.actor_user_id), 'hash', left(a.hash, 12)) AS x
      FROM revenue_admin_actions a ORDER BY a.seq DESC LIMIT 25) q), '[]'::jsonb)
  ) INTO out;
  RETURN out;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_revenue_reconcile(jsonb), st_admin_revenue_alerts(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_revenue_reconcile(jsonb), st_admin_revenue_alerts(text) TO st_app;
--> statement-breakpoint
-- Payment intents of recent paid purchases with no charge recorded, for the reconciliation job to
-- fetch from Stripe (fills in fees and receipts for purchases made before charges were stored).
CREATE OR REPLACE FUNCTION st_revenue_missing_charges(p_limit int) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.stripe_payment_intent_id FROM st_rev_sales() s
  WHERE (st_is_billing_system() OR (st_is_platform_admin() AND st_admin_has('revenue.view')))
    AND s.paid AND s.amount_cents > 0 AND s.stripe_payment_intent_id IS NOT NULL
    AND s.occurred_at > now() - interval '90 days'
    AND NOT EXISTS (SELECT 1 FROM payment_charges c WHERE c.payment_id = s.id OR c.studio_purchase_id = s.id)
  ORDER BY s.occurred_at DESC LIMIT least(greatest(p_limit, 1), 200)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_revenue_missing_charges(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_revenue_missing_charges(int) TO st_app;
--> statement-breakpoint
-- Of these Stripe charges (id with its payment intent), the ones that match a purchase of ours.
CREATE OR REPLACE FUNCTION st_revenue_known_charges(p_ids text[], p_pis text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM unnest(p_ids, p_pis) AS c(id, pi)
  WHERE (st_is_billing_system() OR (st_is_platform_admin() AND st_admin_has('revenue.view')))
    AND (EXISTS (SELECT 1 FROM payment_charges x WHERE x.id = c.id AND (x.payment_id IS NOT NULL OR x.studio_purchase_id IS NOT NULL))
      OR (c.pi <> '' AND (EXISTS (SELECT 1 FROM payments p WHERE p.stripe_payment_intent_id = c.pi)
        OR EXISTS (SELECT 1 FROM signature_purchases s WHERE s.stripe_payment_intent_id = c.pi))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION st_revenue_known_charges(text[], text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION st_revenue_known_charges(text[], text[]) TO st_app;
