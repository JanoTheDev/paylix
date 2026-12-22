/**
 * Runs the real route handlers against a real Postgres. Only the browser
 * session and Next's request scope are replaced.
 *
 * Needs a throwaway database with the migrations applied:
 *   TEST_DATABASE_URL=postgres://postgres:pg@127.0.0.1:5432/postgres
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createDb } from "@paylix/db/client";
import {
  apiKeys,
  customers,
  member,
  organization,
  payments,
  products,
  user,
} from "@paylix/db/schema";
import { vi } from "vitest";
import { generateApiKey } from "@/lib/api-key-utils";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "";
if (process.env.CI && !TEST_DB) {
  throw new Error("TEST_DATABASE_URL is not set: these tests must not be skipped in CI");
}

const state = vi.hoisted(() => {
  process.env.DATABASE_URL =
    process.env.TEST_DATABASE_URL ?? "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
  process.env.BETTER_AUTH_SECRET = "a-test-secret-that-is-long-enough-000000";
  return {
    headers: new Headers(),
    cookies: new Map<string, string>(),
    session: null as null | {
      user: { id: string };
      session: { activeOrganizationId: string | null };
    },
  };
});

vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({
    get: (name: string) => {
      const value = state.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));
// A server has one mode, that of its network. These tests want both on one server.
vi.mock("@/lib/request-mode", async (original) => ({
  ...(await original<typeof import("@/lib/request-mode")>()),
  getDashboardLivemode: async () => state.cookies.get("paylix_mode") === "live",
}));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: async () => state.session } },
}));

export const db = createDb(process.env.DATABASE_URL!);

export interface Team {
  id: string;
  livemode: boolean;
  key: string;
  keyId: string;
}

export async function makeTeam(livemode = false): Promise<Team> {
  const id = `org_${randomUUID()}`;
  await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
  return { ...(await makeKey(id, livemode)), id, livemode };
}

export async function makeKey(organizationId: string, livemode: boolean) {
  const { key, prefix, hash } = generateApiKey("secret", livemode ? "live" : "test");
  const [row] = await db
    .insert(apiKeys)
    .values({ organizationId, name: "test key", keyHash: hash, prefix, type: "secret", livemode })
    .returning({ id: apiKeys.id });
  return { key, keyId: row.id };
}

export async function makeMember(organizationId: string, role: string | null) {
  const id = `user_${randomUUID()}`;
  await db.insert(user).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  if (role) {
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId, userId: id, role, createdAt: new Date() });
  }
  return id;
}

export async function makeProduct(
  team: Team,
  values: Partial<typeof products.$inferInsert> = {},
) {
  const [row] = await db
    .insert(products)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      name: "Pro",
      type: "one_time",
      ...values,
    })
    .returning();
  return row;
}

export async function makeCustomer(
  team: Team,
  values: Partial<typeof customers.$inferInsert> = {},
) {
  const [row] = await db
    .insert(customers)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      customerId: `cust_${randomUUID()}`,
      ...values,
    })
    .returning();
  return row;
}

export const hex = (bytes: number) => `0x${randomBytes(bytes).toString("hex")}`;

export async function makePayment(
  team: Team,
  productId: string,
  customerId: string,
  values: Partial<typeof payments.$inferInsert> = {},
) {
  const [row] = await db
    .insert(payments)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      productId,
      customerId,
      amount: 1000,
      status: "confirmed",
      chain: "base-sepolia",
      token: "USDC",
      txHash: hex(32),
      logIndex: 0,
      fromAddress: hex(20),
      toAddress: hex(20),
      ...values,
    })
    .returning();
  return row;
}

/** Who sends the next request. `null` clears it. */
export function signIn(session: { userId: string; organizationId: string; live?: boolean } | null) {
  state.session = session && {
    user: { id: session.userId },
    session: { activeOrganizationId: session.organizationId },
  };
  state.cookies.clear();
  if (session?.live) state.cookies.set("paylix_mode", "live");
}

type Handler = (
  request: Request,
  context: { params: Promise<never> },
) => Promise<Response>;

export async function call(
  // biome-ignore lint/suspicious/noExplicitAny: every route has its own params type
  handler: (request: Request, context: any) => Promise<Response>,
  options: {
    method?: string;
    path?: string;
    key?: string;
    headers?: Record<string, string>;
    body?: unknown;
    params?: Record<string, string>;
  } = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.key) headers.set("authorization", `Bearer ${options.key}`);
  state.headers = headers;
  const request = new Request(`http://test${options.path ?? "/api/x"}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return (handler as Handler)(request, {
    params: Promise.resolve(options.params ?? {}) as Promise<never>,
  });
}
