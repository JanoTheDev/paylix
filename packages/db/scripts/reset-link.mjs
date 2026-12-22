#!/usr/bin/env node
/**
 * Makes a link with which somebody chooses a new password. For servers without
 * a mail server, and for people who lost their second step.
 *
 *   DATABASE_URL=... BETTER_AUTH_URL=https://pay.example.com \
 *     node scripts/reset-link.mjs <email> [--without-two-step]
 *
 * The link works once, for one hour. Give it only to the person it is for.
 */
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";

const [email, option] = process.argv.slice(2);
const { DATABASE_URL, BETTER_AUTH_URL } = process.env;
if (!email || (option && option !== "--without-two-step")) {
  console.error("Usage: node scripts/reset-link.mjs <email> [--without-two-step]");
  process.exit(2);
}
if (!DATABASE_URL || !BETTER_AUTH_URL) {
  console.error("Set DATABASE_URL and BETTER_AUTH_URL to the values the web app uses.");
  process.exit(2);
}

const sql = postgres(DATABASE_URL, { max: 1 });
try {
  const [user] = await sql`SELECT id, email FROM "user" WHERE lower(email) = lower(${email})`;
  if (!user) {
    console.error(`There is no account for ${email}.`);
    process.exitCode = 1;
  } else {
    const token = randomBytes(24).toString("base64url");
    await sql.begin(async (tx) => {
      await tx`INSERT INTO verification (id, identifier, value, expires_at)
        VALUES (${randomUUID()}, ${`reset-password:${token}`}, ${user.id}, (now() at time zone 'utc') + interval '1 hour')`;
      if (option) {
        await tx`DELETE FROM two_factor WHERE user_id = ${user.id}`;
        await tx`UPDATE "user" SET two_factor_enabled = false WHERE id = ${user.id}`;
      }
    });
    if (option) console.log(`Two-step login is off for ${user.email}.`);
    console.log(`${BETTER_AUTH_URL.replace(/\/+$/, "")}/reset-password?token=${token}`);
  }
} finally {
  await sql.end();
}
