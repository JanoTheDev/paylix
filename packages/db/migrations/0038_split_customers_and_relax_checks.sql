-- ---------------------------------------------------------------------------
-- 1. One customer row used to serve test and live. Lookups now ask for the
--    mode, so give each mode its own row and move what belongs to it. The
--    shared row becomes the live one: links already sent carry its id.
--    Where a second row was already made, that one is used.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
	n int;
	t text;
BEGIN
	CREATE TEMP TABLE customer_use ON COMMIT DROP AS
	SELECT c."id", c."organization_id", c."customer_id", c."livemode",
		bool_or(u."livemode") AS has_live, bool_or(NOT u."livemode") AS has_test
	FROM "customers" c
	JOIN (
		SELECT "customer_id", "livemode" FROM "payments"
		UNION ALL SELECT "customer_id", "livemode" FROM "subscriptions"
		UNION ALL SELECT "customer_id", "livemode" FROM "invoices"
		UNION ALL SELECT "customer_id", "livemode" FROM "refund_requests"
		UNION ALL SELECT "customer_id", "livemode" FROM "payment_requests"
	) u ON u."customer_id" = c."id"
	GROUP BY c."id";

	-- keep_id ends up live, other_id is the test row (NULL: not there yet).
	CREATE TEMP TABLE customer_split ON COMMIT DROP AS
	SELECT s."id" AS keep_id, NOT s."livemode" AS was_test, o."id" AS other_id,
		s.has_test OR coalesce(ou.has_test, false) AS needs_test
	FROM customer_use s
	LEFT JOIN "customers" o ON o."organization_id" = s."organization_id"
		AND o."customer_id" = s."customer_id" AND o."id" <> s."id"
	LEFT JOIN customer_use ou ON ou."id" = o."id"
	WHERE (NOT s."livemode" AND s.has_live)
		-- A live row with test data, unless its test twin is picked above.
		OR (s."livemode" AND s.has_test AND NOT coalesce(ou.has_live, false));

	SELECT count(*) INTO n FROM customer_split;
	IF n > 0 THEN
		-- Swap the modes. The other row steps aside, because the key is unique.
		UPDATE "customers" c SET "customer_id" = c."customer_id" || ':' || c."id", "livemode" = false
		FROM customer_split s WHERE c."id" = s.other_id AND s.was_test;
		UPDATE "customers" c SET "livemode" = true FROM customer_split s WHERE c."id" = s.keep_id AND s.was_test;
		UPDATE "customers" c SET "customer_id" = k."customer_id"
		FROM customer_split s JOIN "customers" k ON k."id" = s.keep_id
		WHERE c."id" = s.other_id AND s.was_test;

		-- What a live checkout wrote on the other row in the meantime is newer.
		UPDATE "customers" k SET
			"email" = coalesce(o."email", k."email"), "first_name" = coalesce(o."first_name", k."first_name"),
			"last_name" = coalesce(o."last_name", k."last_name"), "phone" = coalesce(o."phone", k."phone"),
			"wallet_address" = coalesce(o."wallet_address", k."wallet_address"),
			"country" = coalesce(o."country", k."country"), "tax_id" = coalesce(o."tax_id", k."tax_id")
		FROM customer_split s JOIN "customers" o ON o."id" = s.other_id
		WHERE k."id" = s.keep_id AND s.was_test AND k."deleted_at" IS NULL;

		INSERT INTO "customers" ("organization_id", "customer_id", "email", "first_name", "last_name", "phone",
			"wallet_address", "country", "tax_id", "source", "metadata", "livemode", "created_at", "updated_at", "deleted_at")
		SELECT k."organization_id", k."customer_id", k."email", k."first_name", k."last_name", k."phone",
			k."wallet_address", k."country", k."tax_id", k."source", k."metadata", false, k."created_at", k."updated_at", k."deleted_at"
		FROM customer_split s JOIN "customers" k ON k."id" = s.keep_id
		WHERE s.other_id IS NULL AND s.needs_test;
		UPDATE customer_split s SET other_id = o."id"
		FROM "customers" k JOIN "customers" o ON o."organization_id" = k."organization_id"
			AND o."customer_id" = k."customer_id" AND NOT o."livemode"
		WHERE k."id" = s.keep_id AND s.other_id IS NULL;

		FOREACH t IN ARRAY ARRAY['payments', 'subscriptions', 'invoices', 'refund_requests', 'payment_requests'] LOOP
			EXECUTE format('UPDATE %I x SET "customer_id" = s.other_id FROM customer_split s
				WHERE x."customer_id" = s.keep_id AND NOT x."livemode"', t);
			EXECUTE format('UPDATE %I x SET "customer_id" = s.keep_id FROM customer_split s
				WHERE x."customer_id" = s.other_id AND x."livemode"', t);
		END LOOP;

		-- Both rows keep the wallets and mail choices of the shared one. A row
		-- that was live until now also hands over its own.
		INSERT INTO "customer_wallets" ("customer_id", "address", "nickname", "is_primary", "verified_at", "created_at")
		SELECT v.dst, w."address", w."nickname",
			w."is_primary" AND NOT EXISTS (SELECT 1 FROM "customer_wallets" p WHERE p."customer_id" = v.dst AND p."is_primary"),
			w."verified_at", w."created_at"
		FROM (
			SELECT keep_id AS src, other_id AS dst FROM customer_split WHERE other_id IS NOT NULL
			UNION ALL SELECT other_id, keep_id FROM customer_split WHERE other_id IS NOT NULL AND was_test
		) v JOIN "customer_wallets" w ON w."customer_id" = v.src
		ON CONFLICT ("customer_id", "address") DO NOTHING;
		INSERT INTO "customer_notification_preferences" ("customer_id", "category", "opted_in", "updated_at", "created_at")
		SELECT v.dst, p."category", p."opted_in", p."updated_at", p."created_at"
		FROM (
			SELECT keep_id AS src, other_id AS dst FROM customer_split WHERE other_id IS NOT NULL
			UNION ALL SELECT other_id, keep_id FROM customer_split WHERE other_id IS NOT NULL AND was_test
		) v JOIN "customer_notification_preferences" p ON p."customer_id" = v.src
		ON CONFLICT ("customer_id", "category") DO NOTHING;

		RAISE WARNING '% customer(s) were used in both test and live mode, or marked with the wrong one. Test and live data now have their own customer; the known id stays with the live one.', n;
	END IF;
	DROP TABLE customer_split;
	DROP TABLE customer_use;
END $$;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Checks also run when an old row is only switched off or closed, so they
--    let such rows pass. Old rows that break a rule are switched off here.
-- ---------------------------------------------------------------------------
ALTER TABLE "product_prices" DROP CONSTRAINT IF EXISTS "product_prices_amount_positive";--> statement-breakpoint
ALTER TABLE "coupons" DROP CONSTRAINT IF EXISTS "coupons_percent_off_range";--> statement-breakpoint
ALTER TABLE "coupons" DROP CONSTRAINT IF EXISTS "coupons_amount_off_positive";--> statement-breakpoint
ALTER TABLE "checkout_sessions" DROP CONSTRAINT IF EXISTS "checkout_sessions_amount_not_negative";--> statement-breakpoint
DO $$
DECLARE
	r record;
	n int;
BEGIN
	FOR r IN UPDATE "product_prices" SET "is_active" = false WHERE "is_active" AND "amount" <= 0
		RETURNING "product_id", "network_key", "token_symbol", "amount" LOOP
		RAISE WARNING 'product %: the price of % % on % was switched off, a price must be above zero', r."product_id", r."amount", r."token_symbol", r."network_key";
	END LOOP;
	FOR r IN UPDATE "coupons" SET "is_active" = false
		WHERE "is_active" AND ("percent_off" NOT BETWEEN 1 AND 100 OR "amount_off_cents" <= 0)
		RETURNING "id", "code" LOOP
		RAISE WARNING 'coupon % (%) was switched off, its discount is not a valid number', r."code", r."id";
	END LOOP;
	UPDATE "checkout_sessions" SET "status" = 'expired' WHERE "amount" < 0 AND "status" NOT IN ('expired', 'completed');
	GET DIAGNOSTICS n = ROW_COUNT;
	IF n > 0 THEN RAISE WARNING '% checkout(s) with a negative amount were closed', n; END IF;
END $$;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_amount_positive" CHECK ("product_prices"."amount" > 0 OR NOT "product_prices"."is_active");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_percent_off_range" CHECK ("coupons"."percent_off" IS NULL OR ("coupons"."percent_off" >= 1 AND "coupons"."percent_off" <= 100) OR NOT "coupons"."is_active");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_amount_off_positive" CHECK ("coupons"."amount_off_cents" IS NULL OR "coupons"."amount_off_cents" > 0 OR NOT "coupons"."is_active");--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_amount_not_negative" CHECK ("checkout_sessions"."amount" >= 0 OR "checkout_sessions"."status" IN ('expired', 'completed'));--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. The stored RPC address, often with the operator's key, was also copied
--    into webhook payloads, and a replay would send it to a merchant.
-- ---------------------------------------------------------------------------
UPDATE "webhook_deliveries"
SET "payload" = jsonb_set("payload", '{data,lastChargeError}',
	to_jsonb(regexp_replace("payload" #>> '{data,lastChargeError}', '(https?|wss?)://\S+', '[address removed]', 'gi')))
WHERE "payload" #>> '{data,lastChargeError}' ~* '(https?|wss?)://';
