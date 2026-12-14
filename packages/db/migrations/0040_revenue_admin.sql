CREATE TABLE "payment_charges" (
	"id" text PRIMARY KEY NOT NULL,
	"stripe_payment_intent_id" text,
	"stripe_invoice_id" text,
	"payment_id" uuid,
	"studio_purchase_id" uuid,
	"workspace_id" uuid,
	"owner_user_id" text,
	"status" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"amount_refunded_cents" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"payment_method_type" text,
	"card_brand" text,
	"card_last4" text,
	"failure_code" text,
	"receipt_url" text,
	"balance_transaction_id" text,
	"fee_cents" integer,
	"net_cents" integer,
	"settlement_currency" text,
	"available_on" timestamp with time zone,
	"livemode" boolean DEFAULT false NOT NULL,
	"charged_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_charges_amount_nonneg" CHECK ("payment_charges"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payment_disputes" (
	"id" text PRIMARY KEY NOT NULL,
	"charge_id" text,
	"stripe_payment_intent_id" text,
	"payment_id" uuid,
	"studio_purchase_id" uuid,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"reason" text,
	"status" text NOT NULL,
	"evidence_due_by" timestamp with time zone,
	"evidence_submitted" boolean DEFAULT false NOT NULL,
	"is_charge_refundable" boolean,
	"assigned_to" text,
	"livemode" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stripe_refund_id" text,
	"charge_id" text,
	"stripe_payment_intent_id" text,
	"payment_id" uuid,
	"studio_purchase_id" uuid,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"reason_code" text,
	"reason" text,
	"origin" text DEFAULT 'stripe' NOT NULL,
	"requested_by" text,
	"idempotency_key" text,
	"failure_reason" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_refunds_amount_pos" CHECK ("payment_refunds"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "subscription_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"stripe_subscription_id" text,
	"event" text NOT NULL,
	"from_plan" text,
	"to_plan" text,
	"from_status" text,
	"to_status" text,
	"cancel_at_period_end" boolean,
	"period_end" timestamp with time zone,
	"backfilled" boolean DEFAULT false NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_history_event" CHECK ("subscription_history"."event" in ('started','plan_changed','status_changed','cancel_scheduled','cancel_withdrawn','ended'))
);
--> statement-breakpoint
ALTER TABLE "payment_charges" ADD CONSTRAINT "payment_charges_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_charges" ADD CONSTRAINT "payment_charges_studio_purchase_id_signature_purchases_id_fk" FOREIGN KEY ("studio_purchase_id") REFERENCES "public"."signature_purchases"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_charges" ADD CONSTRAINT "payment_charges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_charges" ADD CONSTRAINT "payment_charges_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_studio_purchase_id_signature_purchases_id_fk" FOREIGN KEY ("studio_purchase_id") REFERENCES "public"."signature_purchases"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_assigned_to_user_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_studio_purchase_id_signature_purchases_id_fk" FOREIGN KEY ("studio_purchase_id") REFERENCES "public"."signature_purchases"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subscription_history" ADD CONSTRAINT "subscription_history_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "payment_charges_intent_idx" ON "payment_charges" USING btree ("stripe_payment_intent_id");
--> statement-breakpoint
CREATE INDEX "payment_charges_payment_idx" ON "payment_charges" USING btree ("payment_id");
--> statement-breakpoint
CREATE INDEX "payment_charges_studio_idx" ON "payment_charges" USING btree ("studio_purchase_id");
--> statement-breakpoint
CREATE INDEX "payment_charges_charged_idx" ON "payment_charges" USING btree ("charged_at");
--> statement-breakpoint
CREATE INDEX "payment_disputes_payment_idx" ON "payment_disputes" USING btree ("payment_id");
--> statement-breakpoint
CREATE INDEX "payment_disputes_studio_idx" ON "payment_disputes" USING btree ("studio_purchase_id");
--> statement-breakpoint
CREATE INDEX "payment_disputes_opened_idx" ON "payment_disputes" USING btree ("opened_at");
--> statement-breakpoint
CREATE INDEX "payment_disputes_intent_idx" ON "payment_disputes" USING btree ("stripe_payment_intent_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_stripe_uq" ON "payment_refunds" USING btree ("stripe_refund_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_idem_uq" ON "payment_refunds" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "payment_refunds_payment_idx" ON "payment_refunds" USING btree ("payment_id");
--> statement-breakpoint
CREATE INDEX "payment_refunds_studio_idx" ON "payment_refunds" USING btree ("studio_purchase_id");
--> statement-breakpoint
CREATE INDEX "payment_refunds_requested_idx" ON "payment_refunds" USING btree ("requested_at");
--> statement-breakpoint
CREATE INDEX "subscription_history_workspace_idx" ON "subscription_history" USING btree ("workspace_id","occurred_at");
--> statement-breakpoint
CREATE INDEX "subscription_history_occurred_idx" ON "subscription_history" USING btree ("occurred_at");
