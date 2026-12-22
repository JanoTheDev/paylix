-- New columns and tables, and amounts that fit every token.
--
-- Data is only changed in the next migration. Every statement can run again,
-- also on a database whose schema came from `db:push`.

-- ---------------------------------------------------------------------------
-- 1. Amounts in a token's smallest unit. bigint stops at 9.22e18, which is
--    9.22 tokens at 18 decimals, so a price of 10 DAI could not be stored.
--    Every bigint value fits numeric(78,0) unchanged. The tables are rewritten
--    and locked while that happens.
-- ---------------------------------------------------------------------------
ALTER TABLE "checkout_sessions"
	ALTER COLUMN "amount" SET DATA TYPE numeric(78, 0),
	ALTER COLUMN "subtotal_amount" SET DATA TYPE numeric(78, 0),
	ALTER COLUMN "tax_amount" SET DATA TYPE numeric(78, 0);--> statement-breakpoint
ALTER TABLE "product_prices" ALTER COLUMN "amount" SET DATA TYPE numeric(78, 0);--> statement-breakpoint
ALTER TABLE "faucet_mints" ALTER COLUMN "amount" SET DATA TYPE numeric(78, 0);--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "amount_sats" SET DATA TYPE numeric(78, 0);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Types and new tables.
-- ---------------------------------------------------------------------------
ALTER TYPE "public"."checkout_status" ADD VALUE IF NOT EXISTS 'relaying' BEFORE 'abandoned';--> statement-breakpoint
DO $$ BEGIN
	CREATE TYPE "public"."payment_request_status" AS ENUM('open', 'paid', 'void');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"status" "payment_request_status" DEFAULT 'open' NOT NULL,
	"customer_id" uuid,
	"recipient_name" text,
	"recipient_email" text,
	"lines" jsonb NOT NULL,
	"subtotal_amount" numeric(78, 0) NOT NULL,
	"tax_amount" numeric(78, 0),
	"tax_rate_bps" integer,
	"tax_label" text,
	"amount" numeric(78, 0) NOT NULL,
	"network_key" text NOT NULL,
	"token_symbol" text NOT NULL,
	"note" text,
	"due_at" timestamp with time zone,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"checkout_session_id" uuid,
	"payment_id" uuid,
	"created_by" text,
	"livemode" boolean NOT NULL,
	"sent_at" timestamp with time zone,
	"due_reminder_sent_at" timestamp with time zone,
	"overdue_reminder_sent_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_requests_amount_positive" CHECK ("payment_requests"."amount" > 0)
);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Columns. client_secret and event_id get a different random value in every
--    existing row, because their defaults are volatile.
-- ---------------------------------------------------------------------------
ALTER TABLE "checkout_sessions"
	ADD COLUMN IF NOT EXISTS "client_secret" text DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') NOT NULL,
	ADD COLUMN IF NOT EXISTS "discount_amount" numeric(78, 0),
	ADD COLUMN IF NOT EXISTS "payment_link_id" uuid,
	ADD COLUMN IF NOT EXISTS "payment_request_id" uuid,
	ADD COLUMN IF NOT EXISTS "restarted_from" uuid,
	ADD COLUMN IF NOT EXISTS "relay_tx_hash" text,
	ADD COLUMN IF NOT EXISTS "relayed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions"
	ADD COLUMN IF NOT EXISTS "amount" numeric(78, 0),
	ADD COLUMN IF NOT EXISTS "subtotal_cents" integer,
	ADD COLUMN IF NOT EXISTS "tax_cents" integer DEFAULT 0 NOT NULL,
	ADD COLUMN IF NOT EXISTS "tax_rate_bps" integer,
	ADD COLUMN IF NOT EXISTS "tax_label" text,
	ADD COLUMN IF NOT EXISTS "charge_lease_until" timestamp with time zone,
	ADD COLUMN IF NOT EXISTS "last_charge_tx_hash" text,
	ADD COLUMN IF NOT EXISTS "cancel_requested_at" timestamp with time zone,
	ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp with time zone,
	ADD COLUMN IF NOT EXISTS "replaces_subscription_id" uuid,
	ADD COLUMN IF NOT EXISTS "renewal_reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "log_index" integer;--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "log_index" integer;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD COLUMN IF NOT EXISTS "discount_amount" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "is_internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "webhooks"
	ADD COLUMN IF NOT EXISTS "previous_secret" text,
	ADD COLUMN IF NOT EXISTS "previous_secret_expires_at" timestamp with time zone,
	ADD COLUMN IF NOT EXISTS "failure_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhook_deliveries"
	ADD COLUMN IF NOT EXISTS "event_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	ADD COLUMN IF NOT EXISTS "locked_until" timestamp with time zone,
	ADD COLUMN IF NOT EXISTS "last_error" text,
	ADD COLUMN IF NOT EXISTS "response_body" text;--> statement-breakpoint
ALTER TABLE "unmatched_events"
	ADD COLUMN IF NOT EXISTS "organization_id" text,
	ADD COLUMN IF NOT EXISTS "network_key" text,
	ADD COLUMN IF NOT EXISTS "reason" text;--> statement-breakpoint
ALTER TABLE "merchant_profiles"
	ADD COLUMN IF NOT EXISTS "default_payout_wallet" text,
	ADD COLUMN IF NOT EXISTS "test_invoice_counter" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "user"
	ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean DEFAULT false,
	ADD COLUMN IF NOT EXISTS "last_organization_id" text;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Foreign keys of the new columns.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
	fk record;
BEGIN
	FOR fk IN SELECT * FROM (VALUES
		('two_factor', 'user_id', 'user', 'cascade'),
		('user', 'last_organization_id', 'organization', 'set null'),
		('unmatched_events', 'organization_id', 'organization', 'set null'),
		('payment_requests', 'organization_id', 'organization', 'cascade'),
		('payment_requests', 'customer_id', 'customers', 'set null'),
		('payment_requests', 'checkout_session_id', 'checkout_sessions', 'set null'),
		('payment_requests', 'payment_id', 'payments', 'set null'),
		('checkout_sessions', 'payment_link_id', 'payment_links', 'set null'),
		('checkout_sessions', 'payment_request_id', 'payment_requests', 'set null'),
		('checkout_sessions', 'restarted_from', 'checkout_sessions', 'set null'),
		('subscriptions', 'replaces_subscription_id', 'subscriptions', 'set null')
	) AS v(tbl, col, ref, action) LOOP
		IF NOT EXISTS (
			SELECT 1 FROM pg_constraint
			WHERE conname = left(fk.tbl || '_' || fk.col || '_' || fk.ref || '_id_fk', 63)
		) THEN
			EXECUTE format(
				'ALTER TABLE "public".%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES "public".%I("id") ON DELETE %s ON UPDATE no action',
				fk.tbl, fk.tbl || '_' || fk.col || '_' || fk.ref || '_id_fk', fk.col, fk.ref, fk.action
			);
		END IF;
	END LOOP;
END $$;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Indexes that cannot fail on existing data.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS "two_factor_secret_idx" ON "two_factor" USING btree ("secret");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "two_factor_user_idx" ON "two_factor" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_requests_token_hash_idx" ON "payment_requests" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_requests_payment_idx" ON "payment_requests" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_requests_org_created_idx" ON "payment_requests" USING btree ("organization_id","livemode","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_requests_customer_idx" ON "payment_requests" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_requests_due_idx" ON "payment_requests" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "checkout_sessions_payment_link_idx" ON "checkout_sessions" USING btree ("payment_link_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "checkout_sessions_payment_request_idx" ON "checkout_sessions" USING btree ("payment_request_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "checkout_sessions_restarted_from_idx" ON "checkout_sessions" USING btree ("restarted_from");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscriptions_replaces_idx" ON "subscriptions" USING btree ("replaces_subscription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhooks_org_idx" ON "webhooks" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_keys_org_idx" ON "api_keys" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_requests_customer_idx" ON "refund_requests" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unmatched_events_org_idx" ON "unmatched_events" USING btree ("organization_id","created_at");
