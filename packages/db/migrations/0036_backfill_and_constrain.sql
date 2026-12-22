-- Fill the new columns from existing rows, then tighten the rules.
--
-- No money or customer row is ever deleted. Rows that break a new rule are
-- merged or kept aside, and each case is reported as a WARNING.

-- ---------------------------------------------------------------------------
-- 1. One membership per person and team. The strongest role survives.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
	n int;
BEGIN
	WITH ranked AS (
		SELECT "id", row_number() OVER (
			PARTITION BY "organization_id", "user_id"
			ORDER BY CASE WHEN "role" ~ '\mowner\M' THEN 0 WHEN "role" ~ '\madmin\M' THEN 1 ELSE 2 END,
				"created_at", "id"
		) AS rn
		FROM "member"
	)
	DELETE FROM "member" m USING ranked r WHERE r."id" = m."id" AND r.rn > 1;
	GET DIAGNOSTICS n = ROW_COUNT;
	IF n > 0 THEN RAISE WARNING '% duplicate team membership(s) merged, the strongest role was kept', n; END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_org_user_idx" ON "member" USING btree ("organization_id","user_id");--> statement-breakpoint
DROP INDEX IF EXISTS "member_org_idx";--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. The default payout wallet moves from a person to the team. Only owners
--    count, and only when they agree: guessing would send money to the wrong
--    person. An empty wallet makes checkout refuse, which is visible and safe.
-- ---------------------------------------------------------------------------
INSERT INTO "merchant_profiles" ("organization_id", "default_payout_wallet")
SELECT m."organization_id", min(u."wallet_address")
FROM "member" m
JOIN "user" u ON u."id" = m."user_id"
WHERE m."role" ~ '\mowner\M'
	AND u."wallet_address" ~ '^0x[0-9a-fA-F]{40}$'
	AND u."wallet_address" !~ '^0x0{40}$'
GROUP BY m."organization_id"
HAVING count(DISTINCT lower(u."wallet_address")) = 1
ON CONFLICT ("organization_id") DO UPDATE
SET "default_payout_wallet" = excluded."default_payout_wallet"
WHERE "merchant_profiles"."default_payout_wallet" IS NULL;--> statement-breakpoint
DO $$
DECLARE
	r record;
BEGIN
	FOR r IN
		SELECT m."organization_id" AS org
		FROM "member" m
		JOIN "user" u ON u."id" = m."user_id"
		LEFT JOIN "merchant_profiles" p ON p."organization_id" = m."organization_id"
		WHERE m."role" ~ '\mowner\M' AND coalesce(u."wallet_address", '') <> ''
			AND p."default_payout_wallet" IS NULL
		GROUP BY m."organization_id"
	LOOP
		RAISE WARNING 'team %: no default payout wallet was set (the owners have different wallets, or it is not an EVM address). An owner must choose one in Settings.', r.org;
	END LOOP;
END $$;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Test invoices used to share the live counter. Start their own counter
--    past every number already used.
-- ---------------------------------------------------------------------------
UPDATE "merchant_profiles" p SET "test_invoice_counter" = p."invoice_sequence"
WHERE p."test_invoice_counter" = 0
	AND EXISTS (SELECT 1 FROM "invoices" i WHERE i."organization_id" = p."organization_id" AND NOT i."livemode");--> statement-breakpoint

-- New notification switches; choices already made stay.
ALTER TABLE "merchant_profiles" ALTER COLUMN "notification_preferences" SET DEFAULT '{"invoice":true,"trialStarted":true,"trialEndingSoon":true,"trialConverted":true,"trialFailed":true,"subscriptionCreated":true,"subscriptionCancelled":true,"paymentReceipt":true,"pastDue":true,"checkoutRecovery":true,"renewalReminder":true,"paymentRequest":true,"merchantPayment":false,"merchantRenewalFailed":true,"merchantRefundRequested":true,"merchantWebhookFailing":true}'::jsonb;--> statement-breakpoint
UPDATE "merchant_profiles"
SET "notification_preferences" = '{"renewalReminder":true,"paymentRequest":true,"merchantPayment":false,"merchantRenewalFailed":true,"merchantRefundRequested":true,"merchantWebhookFailing":true}'::jsonb || "notification_preferences"
WHERE NOT "notification_preferences" ?& ARRAY['renewalReminder','paymentRequest','merchantPayment','merchantRenewalFailed','merchantRefundRequested','merchantWebhookFailing'];--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Discounts. Percent coupons stored token units in the cents column. Keep
--    the exact value in discount_amount and put real cents in discount_cents.
--    A row counts as "token units" only if the number matches the percentage.
-- ---------------------------------------------------------------------------
WITH s AS (
	SELECT cs."id", cs."discount_cents" AS stored, coalesce(cs."subtotal_amount", cs."amount") AS subtotal,
		(c."type" = 'percent'
			AND abs(cs."discount_cents" - coalesce(cs."subtotal_amount", cs."amount") * c."percent_off" / 100) <= 1) AS in_units,
		CASE
			WHEN cs."token_symbol" IN ('USDC', 'USDT') AND cs."network_key" = 'bnb' THEN 18
			WHEN cs."token_symbol" IN ('USDC', 'USDT', 'PYUSD') THEN 6
			WHEN cs."token_symbol" IN ('DAI', 'WETH') THEN 18
			WHEN cs."token_symbol" = 'WBTC' THEN 8
		END AS decimals
	FROM "checkout_sessions" cs
	JOIN "coupons" c ON c."id" = cs."applied_coupon_id"
	WHERE cs."discount_cents" IS NOT NULL AND cs."discount_amount" IS NULL
)
UPDATE "checkout_sessions" cs
SET "discount_amount" = CASE WHEN s.in_units THEN s.stored
		ELSE least(s.subtotal, s.stored * power(10::numeric, s.decimals - 2)) END,
	"discount_cents" = CASE WHEN s.in_units THEN round(s.stored / power(10::numeric, s.decimals - 2))
		ELSE s.stored END
FROM s
WHERE s."id" = cs."id" AND s.decimals IS NOT NULL;--> statement-breakpoint
UPDATE "coupon_redemptions" r
SET "discount_amount" = cs."discount_amount", "discount_cents" = cs."discount_cents"
FROM "checkout_sessions" cs
WHERE cs."id" = r."checkout_session_id" AND cs."applied_coupon_id" = r."coupon_id"
	AND cs."discount_amount" IS NOT NULL AND r."discount_amount" IS NULL;--> statement-breakpoint

-- One redemption per checkout. Extra rows stay, without the link to it.
DO $$
DECLARE
	n int;
BEGIN
	WITH ranked AS (
		SELECT "id", row_number() OVER (PARTITION BY "checkout_session_id" ORDER BY "created_at", "id") AS rn
		FROM "coupon_redemptions" WHERE "checkout_session_id" IS NOT NULL
	)
	UPDATE "coupon_redemptions" c SET "checkout_session_id" = NULL FROM ranked r WHERE r."id" = c."id" AND r.rn > 1;
	GET DIAGNOSTICS n = ROW_COUNT;
	IF n > 0 THEN RAISE WARNING '% repeated coupon redemption(s) kept, but no longer linked to their checkout', n; END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "coupon_redemptions_session_idx" ON "coupon_redemptions" USING btree ("checkout_session_id");--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Payments and refunds: one row per event in a transaction, not one per
--    transaction. Rows without a log index keep today's rule.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "payments_chain_tx_log_idx" ON "payments" USING btree ("chain","tx_hash","log_index");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_chain_tx_no_log_idx" ON "payments" USING btree ("chain","tx_hash") WHERE log_index IS NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "payments_chain_tx_idx";--> statement-breakpoint

DROP INDEX IF EXISTS "refunds_network_tx_hash_idx";--> statement-breakpoint
-- Refunds were filed under 'base' whatever the payment's chain was.
UPDATE "refunds" r SET "network_key" = p."chain"
FROM "payments" p WHERE p."id" = r."payment_id" AND r."network_key" <> p."chain";--> statement-breakpoint
-- The same transfer typed in other letter case could prove two refunds. The
-- first row keeps the proof; later ones stay, marked with a negative log index.
DO $$
DECLARE
	r record;
BEGIN
	FOR r IN
		SELECT x."id", x."payment_id", x."tx_hash", x.rn FROM (
			SELECT "id", "payment_id", "tx_hash", row_number() OVER (
				PARTITION BY "network_key", CASE WHEN "tx_hash" ILIKE '0x%' THEN lower("tx_hash") ELSE "tx_hash" END
				ORDER BY "created_at", "id"
			) AS rn
			FROM "refunds" WHERE "log_index" IS NULL
		) x WHERE x.rn > 1
	LOOP
		UPDATE "refunds" SET "log_index" = 1 - r.rn WHERE "id" = r."id";
		RAISE WARNING 'refund % (payment %) uses transaction %, which already proves another refund. It was kept with log_index %; please check it.', r."id", r."payment_id", r."tx_hash", 1 - r.rn;
	END LOOP;
END $$;--> statement-breakpoint
UPDATE "refunds" SET "tx_hash" = lower("tx_hash")
WHERE "tx_hash" ILIKE '0x%' AND "tx_hash" <> lower("tx_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_network_tx_log_idx" ON "refunds" USING btree ("network_key","tx_hash","log_index");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_network_tx_no_log_idx" ON "refunds" USING btree ("network_key","tx_hash") WHERE log_index IS NULL;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 6. Keys that gain a column. That only relaxes them, so nothing can collide.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS "customers_org_customer_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customers_org_customer_idx" ON "customers" USING btree ("organization_id","customer_id","livemode");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_network_contract_on_chain_id_idx" ON "subscriptions" USING btree ("network_key","contract_address","on_chain_id");--> statement-breakpoint
DROP INDEX IF EXISTS "subscriptions_contract_on_chain_id_idx";--> statement-breakpoint

-- The last change of a cancelled row is the best date there is; the analytics
-- page used it until now.
UPDATE "subscriptions" SET "cancelled_at" = "updated_at"
WHERE "status" = 'cancelled' AND "cancelled_at" IS NULL;--> statement-breakpoint
-- Errors were stored with the full RPC address, often with the operator's key.
UPDATE "subscriptions" SET "last_charge_error" = regexp_replace("last_charge_error", '(https?|wss?)://\S+', '[address removed]', 'gi')
WHERE "last_charge_error" ~* '(https?|wss?)://';--> statement-breakpoint
UPDATE "subscriptions" SET "trial_conversion_last_error" = regexp_replace("trial_conversion_last_error", '(https?|wss?)://\S+', '[address removed]', 'gi')
WHERE "trial_conversion_last_error" ~* '(https?|wss?)://';--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 7. Webhook deliveries. The indexer never wrote the mode. Rows a crash left
--    waiting are sent if they are recent; older ones are marked failed, so a
--    receiver is not flooded with old events. They can still be replayed.
-- ---------------------------------------------------------------------------
UPDATE "webhook_deliveries" d SET "livemode" = w."livemode"
FROM "webhooks" w WHERE w."id" = d."webhook_id" AND d."livemode" <> w."livemode";--> statement-breakpoint
UPDATE "webhook_deliveries" SET "next_retry_at" = now()
WHERE "status" = 'pending' AND "next_retry_at" IS NULL AND "created_at" > now() - interval '1 day';--> statement-breakpoint
UPDATE "webhook_deliveries" SET "status" = 'failed'
WHERE "status" = 'pending' AND "next_retry_at" IS NULL;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ALTER COLUMN "next_retry_at" SET DEFAULT now();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 8. Checks. New rows must pass; if an old row does not, the check stays
--    unvalidated and the table is named, instead of the upgrade failing.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
	c record;
BEGIN
	FOR c IN SELECT * FROM (VALUES
		('checkout_sessions', 'checkout_sessions_amount_not_negative', '"checkout_sessions"."amount" >= 0'),
		('product_prices', 'product_prices_amount_positive', '"product_prices"."amount" > 0'),
		('coupons', 'coupons_percent_off_range', '"coupons"."percent_off" IS NULL OR ("coupons"."percent_off" >= 1 AND "coupons"."percent_off" <= 100)'),
		('coupons', 'coupons_amount_off_positive', '"coupons"."amount_off_cents" IS NULL OR "coupons"."amount_off_cents" > 0'),
		('refunds', 'refunds_tx_hash_lowercase', '"refunds"."tx_hash" NOT LIKE ''0x%'' OR "refunds"."tx_hash" = lower("refunds"."tx_hash")'),
		('webhook_deliveries', 'webhook_deliveries_pending_is_due', '"webhook_deliveries"."status" <> ''pending'' OR "webhook_deliveries"."next_retry_at" IS NOT NULL')
	) AS v(tbl, name, rule) LOOP
		IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = c.name) THEN
			EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', c.tbl, c.name, c.rule);
		END IF;
		BEGIN
			EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', c.tbl, c.name);
		EXCEPTION WHEN check_violation THEN
			RAISE WARNING 'table % holds old rows that break the rule %: correct them, then run ALTER TABLE % VALIDATE CONSTRAINT %', c.tbl, c.name, c.tbl, c.name;
		END;
	END LOOP;
END $$;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 9. Test or live must always be said. A forgotten value used to mean test.
--    The same for the chain of a refund.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY[
		'api_keys', 'audit_logs', 'blocklist_entries', 'checkout_sessions', 'coupon_redemptions', 'coupons',
		'customers', 'faucet_mints', 'idempotency_keys', 'invoice_line_items', 'invoices', 'payment_links',
		'payments', 'product_prices', 'products', 'refund_requests', 'refunds', 'subscriptions',
		'unmatched_events', 'webhook_deliveries', 'webhooks'
	] LOOP
		EXECUTE format('ALTER TABLE %I ALTER COLUMN "livemode" DROP DEFAULT', t);
	END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "refunds" ALTER COLUMN "network_key" DROP DEFAULT;
