#!/usr/bin/env node
/**
 * Applies the migrations, for the `migrate` container. Same journal and same
 * single transaction as `drizzle-kit migrate`, which without a terminal ends
 * with code 1 and prints no reason.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const sql = postgres(url, {
  max: 1,
  // Some migrations warn about rows somebody has to look at.
  onnotice: (n) => n.severity === "WARNING" && console.warn(`WARNING: ${n.message}`),
});
const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
try {
  await migrate(drizzle(sql), { migrationsFolder });
  console.log("The database is up to date.");
} catch (error) {
  const cause = error.cause ?? error;
  console.error(`The migration failed and changed nothing: ${cause.message || cause.code}`);
  if (cause.detail) console.error(cause.detail);
  if (cause.message?.includes('type "billing_interval" already exists')) {
    console.error("This database was made with db:push. See SELFHOST.md, \"Once, for a database made before December 2026\".");
  }
  process.exitCode = 1;
} finally {
  await sql.end();
}
