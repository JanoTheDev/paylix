#!/usr/bin/env node
/**
 * Proves the migrations on a real Postgres (15 or newer):
 *   - empty database to newest, and nothing changes on a second run
 *   - the result equals what `db:push` builds from the schema files
 *   - a database at 0034 with a row in every table keeps every row and amount,
 *     and each repair rule does what it says
 *   - the baseline script refuses an outdated database and writes nothing on --dry-run
 *
 * It creates and drops its own databases (paylix_migtest_*) on the server in
 * DATABASE_URL and touches nothing else there. Use a throwaway server anyway:
 *   DATABASE_URL=postgres://postgres:pg@127.0.0.1:5432/postgres node scripts/test-migrations.mjs
 *
 * `--write-baseline` rewrites baseline-schema.json from migrations 0000-0031.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { numeric, pgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(HERE, "..");
const MIGRATIONS = path.join(PKG, "migrations");
const BASELINE = path.join(HERE, "baseline-schema.json");
const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error("DATABASE_URL is not set");

const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paylix-migtest-"));
const opened = [];
const exec = promisify(execFile);

async function freshDb(name) {
  const db = `paylix_migtest_${name}`;
  await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${db}`);
  const url = new URL(adminUrl);
  url.pathname = `/${db}`;
  const warnings = [];
  const sql = postgres(url.href, {
    max: 1,
    onnotice: (n) => n.severity === "WARNING" && warnings.push(n.message),
  });
  opened.push({ db, sql });
  return { sql, url: url.href, warnings };
}

/** A copy of the migrations folder that ends at `lastTag`. */
function folderUntil(lastTag) {
  const dir = path.join(temp, lastTag);
  fs.cpSync(MIGRATIONS, dir, { recursive: true });
  const file = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(file, "utf8"));
  const end = journal.entries.findIndex((e) => e.tag === lastTag);
  assert.notEqual(end, -1, `${lastTag} is not in the journal`);
  journal.entries = journal.entries.slice(0, end + 1);
  fs.writeFileSync(file, JSON.stringify(journal));
  return dir;
}

const run = (sql, folder = MIGRATIONS) => migrate(drizzle(sql), { migrationsFolder: folder });

/** Everything about the public schema that matters, in a comparable form. */
async function catalog(sql) {
  const rows = await sql`
    SELECT 'column ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
           || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
           || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '') AS line
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0 AND contype <> 'n'
    UNION ALL
    SELECT 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
    FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY t.typname`;
  return rows.map((r) => r.line).sort();
}

const tables = async (sql) =>
  (await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`).map((r) => r.tablename);

async function counts(sql, names) {
  const out = {};
  for (const t of names) out[t] = (await sql`SELECT count(*)::int AS n FROM ${sql(t)}`)[0].n;
  return out;
}

async function contents(sql) {
  const out = {};
  for (const t of await tables(sql)) {
    out[t] = (await sql`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${sql(t)} x`)[0].h;
  }
  return out;
}

const AMOUNTS = {
  checkout_sessions: ["amount", "subtotal_amount", "tax_amount"],
  product_prices: ["amount"],
  faucet_mints: ["amount"],
  payments: ["amount", "fee", "tax_cents", "refunded_cents", "amount_sats"],
  refunds: ["amount"],
  refund_requests: ["amount"],
  invoices: ["subtotal_cents", "tax_cents", "total_cents"],
};
async function sums(sql) {
  const out = {};
  for (const [t, cols] of Object.entries(AMOUNTS)) {
    for (const c of cols) out[`${t}.${c}`] = (await sql`SELECT sum(${sql(c)})::text AS s FROM ${sql(t)}`)[0].s;
  }
  return out;
}

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const WALLET_A = `0x${"aA".repeat(20)}`;
const WALLET_B = `0x${"bB".repeat(20)}`;
const HASH = `0x${"ab".repeat(32)}`;

/** One row or more in every table of 0034, including the ones a repair must catch. */
async function seed(sql) {
  await sql.unsafe(`
    INSERT INTO "user" (id, name, email, wallet_address) VALUES
      ('u_owner','Owner','owner@x.test','${WALLET_A}'), ('u_member','Member','member@x.test','${WALLET_B}'),
      ('u_owner2','Owner 2','owner2@x.test','${WALLET_B}'), ('u_sol','Sol','sol@x.test','So11111111111111111111111111111111111111112');
    INSERT INTO organization (id, name, slug) VALUES ('o1','One','one'), ('o2','Two','two'), ('o3','Three','three'), ('o4','Four','four');
    INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES
      ('m0','o1','u_owner','member','2026-01-01'), ('m1','o1','u_owner','owner','2026-01-02'), ('m2','o1','u_member','admin','2026-01-01'),
      ('m3','o2','u_owner','owner','2026-01-01'), ('m4','o2','u_owner2','owner','2026-01-02'),
      ('m5','o3','u_member','member','2026-01-01'), ('m6','o4','u_sol','owner','2026-01-01');
    INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s1', now(), 't1', now(), 'u_owner');
    INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a1','a1','credential','u_owner', now());
    INSERT INTO verification (id, identifier, value, expires_at) VALUES ('v1','i','v', now());
    INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES ('i1','o1','new@x.test','pending', now(), 'u_owner');
    INSERT INTO products (id, organization_id, name, type) VALUES ('${id(1)}','o1','P','one_time');
    INSERT INTO product_prices (product_id, network_key, token_symbol, amount) VALUES
      ('${id(1)}','base','USDC', 9223372036854775807), ('${id(1)}','base','DAI', 0);
    INSERT INTO merchant_payout_wallets (organization_id, network_key) VALUES ('o1','base');
    INSERT INTO merchant_profiles (organization_id, invoice_sequence, notification_preferences) VALUES
      ('o1', 7, '{"invoice":false}'), ('o3', 3, '{"invoice":true}');
    INSERT INTO customers (id, organization_id, customer_id, livemode) VALUES ('${id(2)}','o1','cus', false);
    INSERT INTO payments (id, product_id, organization_id, customer_id, amount, fee, tax_cents, tx_hash, chain, amount_sats, status) VALUES
      ('${id(3)}','${id(1)}','o1','${id(2)}', 1000, 5, 100, '${HASH}', 'arbitrum', 2100000000000000, 'confirmed'),
      ('${id(4)}','${id(1)}','o1','${id(2)}', 0, 0, 0, NULL, 'base', NULL, 'confirmed'),
      ('${id(5)}','${id(1)}','o1','${id(2)}', 0, 0, 0, NULL, 'base', NULL, 'confirmed');
    INSERT INTO invoices (organization_id, payment_id, customer_id, hosted_token, number, subtotal_cents, tax_cents, total_cents)
      VALUES ('o1','${id(3)}','${id(2)}','h','INV-7', 900, 100, 1000);
    INSERT INTO invoice_line_items (invoice_id, description, unit_amount_cents, amount_cents) SELECT id, 'x', 900, 900 FROM invoices;
    INSERT INTO coupons (id, organization_id, code, type, percent_off, amount_off_cents, duration) VALUES
      ('${id(6)}','o1','TEN','percent', 10, NULL, 'once'), ('${id(7)}','o1','FIVE','fixed', NULL, 500, 'once'), ('${id(8)}','o1','BAD','percent', 150, NULL, 'once');
    INSERT INTO subscriptions (id, product_id, organization_id, customer_id, subscriber_address, contract_address, network_key, token_symbol, status, on_chain_id, updated_at, last_charge_error, trial_conversion_last_error) VALUES
      ('${id(9)}','${id(1)}','o1','${id(2)}','0x1','0xc','base','USDC','cancelled','1','2026-02-03T00:00:00Z','failed URL: https://rpc.test/v2/SECRET now', NULL),
      ('${id(10)}','${id(1)}','o1','${id(2)}','0x1','0xc','base','USDC','active','2','2026-02-03T00:00:00Z', NULL, 'wss://rpc.test/SECRET');
    INSERT INTO checkout_sessions (id, organization_id, product_id, merchant_wallet, amount, subtotal_amount, tax_amount, applied_coupon_id, discount_cents, network_key, token_symbol, expires_at) VALUES
      ('${id(11)}','o1','${id(1)}','0xm', 18000000, 20000000, NULL, '${id(6)}', 2000000, 'base','USDC', now()),
      ('${id(12)}','o1','${id(1)}','0xm', 15000000, 20000000, NULL, '${id(7)}', 500, 'base','USDC', now()),
      ('${id(13)}','o1','${id(1)}','0xm', 0, 3000000, NULL, '${id(7)}', 500, 'base','USDC', now()),
      ('${id(14)}','o1','${id(1)}','0xm', 9223372036854775807, NULL, 9223372036854775807, NULL, NULL, 'bnb','USDC', now()),
      ('${id(15)}','o1','${id(1)}','0xm', 18000000, 20000000, NULL, '${id(6)}', 200, 'base','USDC', now());
    INSERT INTO coupon_redemptions (id, coupon_id, organization_id, checkout_session_id, discount_cents, created_at) VALUES
      ('${id(16)}','${id(6)}','o1','${id(11)}', 2000000, '2026-01-01'), ('${id(17)}','${id(6)}','o1','${id(11)}', 2000000, '2026-01-02');
    INSERT INTO api_keys (organization_id, name, key_hash, prefix, type) VALUES ('o1','k','h','p','secret');
    INSERT INTO webhooks (id, organization_id, url, secret, events, livemode) VALUES ('${id(18)}','o1','https://x.test','s','{payment.confirmed}', true);
    INSERT INTO webhook_deliveries (id, webhook_id, event, payload, status, created_at) VALUES
      ('${id(19)}','${id(18)}','e','{}','pending', now()), ('${id(20)}','${id(18)}','e','{}','pending', now() - interval '9 days'),
      ('${id(21)}','${id(18)}','e','{}','delivered', now());
    INSERT INTO refunds (id, payment_id, organization_id, amount, tx_hash, created_at) VALUES
      ('${id(22)}','${id(3)}','o1', 10, '${HASH.toUpperCase().replace("0X", "0x")}', '2026-01-01'),
      ('${id(23)}','${id(3)}','o1', 20, '${HASH}', '2026-01-02'),
      ('${id(24)}','${id(4)}','o1', 30, '5SolanaSigAbC', '2026-01-02');
    INSERT INTO refund_requests (organization_id, payment_id, customer_id, amount) VALUES ('o1','${id(3)}','${id(2)}', 10);
    INSERT INTO system_status (key, value) VALUES ('k','v');
    INSERT INTO unmatched_events (event_type, tx_hash, payload) VALUES ('PaymentReceived','0x1','{}');
    INSERT INTO audit_logs (organization_id, action, resource_type) VALUES ('o1','a','r');
    INSERT INTO idempotency_keys (organization_id, key, request_hash, expires_at) VALUES ('o1','k','h', now());
    INSERT INTO faucet_mints (wallet_address, amount, tx_hash, chain_id, source) VALUES ('0x1', 9223372036854775807, '0x1', 1, 's');
    INSERT INTO payment_links (id, organization_id, product_id, name) VALUES ('${id(25)}','o1','${id(1)}','l');
    INSERT INTO blocklist_entries (organization_id, type, value) VALUES ('o1','email','x');
    INSERT INTO customer_notification_preferences (customer_id, category) VALUES ('${id(2)}','marketing');
    INSERT INTO customer_wallets (customer_id, address) VALUES ('${id(2)}','0x1');`);
}

const refused = (promise, constraint) =>
  assert.rejects(promise, (e) => e.constraint_name === constraint || assert.fail(`${constraint}: ${e.message}`));

const baseline = (url, ...args) =>
  exec(process.execPath, [path.join(HERE, "baseline-stamp.mjs"), ...args], {
    env: { ...process.env, DATABASE_URL: url },
  }).then((r) => ({ status: 0, ...r }), (e) => ({ status: e.code, stdout: e.stdout, stderr: e.stderr }));

async function baselineShape(sql) {
  const group = (rows) => Object.fromEntries(rows.map((r) => [r.name, r.items]));
  return {
    columns: group(await sql`SELECT table_name AS name, json_agg(column_name ORDER BY column_name) AS items
      FROM information_schema.columns WHERE table_schema = 'public' GROUP BY 1 ORDER BY 1`),
    enums: group(await sql`SELECT t.typname AS name, json_agg(e.enumlabel ORDER BY e.enumsortorder) AS items
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY 1 ORDER BY 1`),
  };
}

const tests = {
  async "empty database to newest, twice"() {
    const { sql } = await freshDb("empty");
    await run(sql);
    const first = await catalog(sql);
    await run(sql);
    assert.deepEqual(await catalog(sql), first);

    const pushed = await freshDb("pushed");
    const kit = path.join(PKG, "node_modules", "drizzle-kit", "bin.cjs");
    await exec(process.execPath, [kit, "push", "--force"], {
      cwd: PKG, env: { ...process.env, DATABASE_URL: pushed.url },
    });
    assert.deepEqual(first, await catalog(pushed.sql), "migrations and schema files differ");
  },

  async "0034 with data to newest"() {
    const { sql, warnings } = await freshDb("upgrade");
    await run(sql, folderUntil("0034_add_max_fee_bps"));
    await seed(sql);
    const names = await tables(sql);
    const before = await counts(sql, names);
    assert.deepEqual(Object.entries(before).filter(([, n]) => n === 0), [], "every table needs a seeded row");
    const amounts = await sums(sql);
    await run(sql);

    assert.deepEqual(await counts(sql, names), { ...before, member: before.member - 1, merchant_profiles: before.merchant_profiles });
    assert.deepEqual(await sums(sql), amounts);
    const one = async (q) => (await q)[0];

    // Teams and payout wallets.
    assert.equal((await one(sql`SELECT role FROM member WHERE organization_id='o1' AND user_id='u_owner'`)).role, "owner");
    const wallet = Object.fromEntries((await sql`SELECT organization_id AS o, default_payout_wallet AS w FROM merchant_profiles`).map((r) => [r.o, r.w]));
    assert.deepEqual(wallet, { o1: WALLET_A, o3: null }, "only an owner's wallet, only when owners agree");
    assert.equal(warnings.filter((w) => /team o[24]: no default payout wallet/.test(w)).length, 2);
    const profile = await one(sql`SELECT test_invoice_counter AS n, notification_preferences AS p FROM merchant_profiles WHERE organization_id='o1'`);
    assert.equal(profile.n, 7);
    assert.equal(profile.p.invoice, false);
    assert.equal(profile.p.merchantPayment, false);
    assert.equal((await one(sql`SELECT test_invoice_counter AS n FROM merchant_profiles WHERE organization_id='o3'`)).n, 0);

    // Discounts: percent rows were in token units, fixed rows in cents.
    const discounts = await sql`SELECT discount_cents AS c, discount_amount AS a FROM checkout_sessions ORDER BY id`;
    assert.deepEqual(discounts.map((r) => [r.c, r.a]), [
      [200, "2000000"], [500, "5000000"], [500, "3000000"], [null, null], [200, "2000000"],
    ]);
    const redemptions = await sql`SELECT discount_cents AS c, discount_amount AS a, checkout_session_id IS NULL AS detached FROM coupon_redemptions ORDER BY id`;
    assert.deepEqual(redemptions.map((r) => [r.c, r.a, r.detached]), [[200, "2000000", false], [200, "2000000", true]]);

    // Refunds: right chain, one proof per transfer, nothing lost.
    const refunds = await sql`SELECT network_key AS n, tx_hash AS h, log_index AS l FROM refunds ORDER BY id`;
    assert.deepEqual(refunds.map((r) => [r.n, r.h, r.l]), [["arbitrum", HASH, null], ["arbitrum", HASH, -1], ["base", "5SolanaSigAbC", null]]);
    assert.ok(warnings.some((w) => w.includes(id(23))), "the repeated refund is reported");

    // Subscriptions, deliveries, secrets.
    const subs = await sql`SELECT cancelled_at AS c, last_charge_error AS e, trial_conversion_last_error AS t FROM subscriptions ORDER BY id`;
    assert.equal(new Date(subs[0].c).toISOString(), "2026-02-03T00:00:00.000Z");
    assert.equal(subs[0].e, "failed URL: [address removed] now");
    assert.deepEqual([subs[1].c, subs[1].t], [null, "[address removed]"]);
    const deliveries = await sql`SELECT status AS s, next_retry_at IS NOT NULL AS due, livemode AS l FROM webhook_deliveries ORDER BY id`;
    assert.deepEqual(deliveries.map((r) => [r.s, r.due, r.l]), [["pending", true, true], ["failed", false, true], ["delivered", false, true]]);
    const secrets = await one(sql`SELECT count(DISTINCT client_secret)::int AS n, min(length(client_secret)) AS len FROM checkout_sessions`);
    assert.deepEqual([secrets.n, secrets.len], [before.checkout_sessions, 64]);
    assert.ok(warnings.some((w) => w.includes("coupons_percent_off_range")), "a bad old coupon is reported, not fatal");

    // The migration's own SQL can run again without changing a row.
    const settled = await contents(sql);
    const schema = await catalog(sql);
    for (const f of fs.readdirSync(MIGRATIONS).filter((f) => /^003[5-7]_.*\.sql$/.test(f))) {
      for (const stmt of fs.readFileSync(path.join(MIGRATIONS, f), "utf8").split("--> statement-breakpoint")) {
        await sql.unsafe(stmt);
      }
    }
    assert.deepEqual(await contents(sql), settled);
    assert.deepEqual(await catalog(sql), schema);

    // The new rules hold.
    const TEN_DAI = "10000000000000000000";
    const [price] = await sql`INSERT INTO product_prices (product_id, network_key, token_symbol, amount, livemode)
      VALUES (${id(1)}, 'ethereum', 'DAI', ${TEN_DAI}, false) RETURNING amount`;
    assert.equal(price.amount, TEN_DAI);
    const typed = pgTable("product_prices", { amount: numeric("amount", { precision: 78, scale: 0, mode: "bigint" }) });
    const rows = await drizzle(sql).select().from(typed).where(eq(typed.amount, 10n ** 19n));
    assert.deepEqual(rows, [{ amount: 10n ** 19n }], "drizzle writes and reads the exact bigint");
    await refused(sql`INSERT INTO product_prices (product_id, network_key, token_symbol, amount, livemode) VALUES (${id(1)}, 'x', 'DAI', 0, false)`, "product_prices_amount_positive");
    await refused(sql`INSERT INTO member (id, organization_id, user_id, role) VALUES ('dup','o1','u_owner','member')`, "member_org_user_idx");
    await sql`INSERT INTO customers (organization_id, customer_id, livemode) VALUES ('o1','cus', true)`;
    await refused(sql`INSERT INTO customers (organization_id, customer_id, livemode) VALUES ('o1','cus', true)`, "customers_org_customer_idx");
    await sql`INSERT INTO customers (organization_id, customer_id, livemode, email) VALUES ('o1','cus', false, 'test@x.test')
      ON CONFLICT (organization_id, customer_id, livemode) DO UPDATE SET email = excluded.email`;
    assert.equal((await one(sql`SELECT email FROM customers WHERE customer_id = 'cus' AND livemode`)).email, null, "a test checkout must not touch the live customer");
    const pay = (hash, log) => sql`INSERT INTO payments (product_id, organization_id, customer_id, amount, chain, tx_hash, log_index, livemode)
      VALUES (${id(1)}, 'o1', ${id(2)}, 1, 'base', ${hash}, ${log}, false)`;
    await pay("0x2", 1);
    await pay("0x2", 4);
    await refused(pay("0x2", 4), "payments_chain_tx_log_idx");
    await pay("0x3", null);
    await refused(pay("0x3", null), "payments_chain_tx_no_log_idx");
    const refund = (hash, log) => sql`INSERT INTO refunds (payment_id, organization_id, amount, network_key, tx_hash, log_index, livemode)
      VALUES (${id(3)}, 'o1', 1, 'arbitrum', ${hash}, ${log}, false)`;
    await refused(refund(HASH, null), "refunds_network_tx_no_log_idx");
    await refused(refund("0xAB", 1), "refunds_tx_hash_lowercase");
    const subscribe = (network) => sql`INSERT INTO subscriptions (product_id, organization_id, customer_id, subscriber_address, contract_address, network_key, token_symbol, on_chain_id, livemode)
      VALUES (${id(1)}, 'o1', ${id(2)}, '0x1', '0xc', ${network}, 'USDC', '1', false)`;
    await subscribe("arbitrum");
    await refused(subscribe("arbitrum"), "subscriptions_network_contract_on_chain_id_idx");
    await refused(sql`UPDATE webhook_deliveries SET next_retry_at = NULL WHERE status = 'pending'`, "webhook_deliveries_pending_is_due");
    const mail = () => sql`INSERT INTO email_outbox (kind, dedupe_key, organization_id) VALUES ('receipt', 'receipt:1', 'o1') RETURNING next_attempt_at`;
    assert.ok((await one(mail())).next_attempt_at, "a new mail is due at once");
    await refused(mail(), "email_outbox_dedupe_idx");
    await assert.rejects(sql`INSERT INTO audit_logs (organization_id, action, resource_type) VALUES ('o1','a','r')`, /livemode/);
  },

  async "baseline of a database built by db:push"() {
    const { sql, url } = await freshDb("baseline");
    await run(sql, folderUntil("0031_rename_owner_to_organization"));
    const shape = await baselineShape(sql);
    if (process.argv.includes("--write-baseline")) fs.writeFileSync(BASELINE, `${JSON.stringify(shape, null, 2)}\n`);
    assert.deepEqual(JSON.parse(fs.readFileSync(BASELINE, "utf8")), shape, "run with --write-baseline");
    // db:push leaves no migration table behind.
    await sql`DROP SCHEMA drizzle CASCADE`;
    const managed = async () => (await sql`SELECT to_regnamespace('drizzle') IS NOT NULL AS m`)[0].m;

    await sql`ALTER TABLE checkout_sessions DROP COLUMN quantity`;
    const outdated = await baseline(url);
    assert.equal(outdated.status, 1, outdated.stdout);
    assert.match(outdated.stderr, /checkout_sessions\.quantity/);
    assert.equal(await managed(), false);
    await sql`ALTER TABLE checkout_sessions ADD COLUMN quantity integer NOT NULL DEFAULT 1`;

    const dry = await baseline(url, "--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(await managed(), false, "--dry-run must not write");

    const real = await baseline(url);
    assert.equal(real.status, 0, real.stderr);
    await run(sql);
    assert.equal((await baseline(url)).status, 1, "a second stamp is refused");
    const fresh = await freshDb("baseline_expected");
    await run(fresh.sql);
    assert.deepEqual(await catalog(sql), await catalog(fresh.sql));
  },
};

let failed = 0;
try {
  await Promise.all(Object.entries(tests).map(async ([name, test]) => {
    try {
      await test();
      console.log(`ok    ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  ${name}\n${err.stdout ?? ""}${err.stderr ?? ""}${err.stack}`);
    }
  }));
} finally {
  for (const { db, sql } of opened) {
    await sql.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  }
  await admin.end();
  fs.rmSync(temp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
