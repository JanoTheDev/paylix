import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/**
 * Tests against a real Postgres run when TEST_DATABASE_URL names a throwaway
 * server. Each file gets a freshly migrated database of its own.
 */
export const testServerUrl = process.env.TEST_DATABASE_URL;

export interface TestDatabase {
  sql: postgres.Sql;
  drop(): Promise<void>;
}

/** Also points DATABASE_URL at it, so import the code under test afterwards. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!testServerUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `paylix_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin = postgres(testServerUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(testServerUrl);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  // config.ts wants a complete set; nothing here is ever contacted.
  process.env.KEEPER_PRIVATE_KEY = `0x${"1".repeat(64)}`;
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:9";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"2".repeat(40)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"3".repeat(40)}`;
  process.env.BASE_SEPOLIA_MOCK_USDC_ADDRESS = `0x${"4".repeat(40)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"4".repeat(40)}`;

  const sql = postgres(url.href, { max: 4, onnotice: () => {} });
  await migrate(drizzle(postgres(url.href, { max: 1, onnotice: () => {} })), {
    migrationsFolder: fileURLToPath(new URL("../../../db/migrations", import.meta.url)),
  });
  return {
    sql,
    async drop() {
      await sql.end();
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
