/**
 * Every call the SDK offers, made with a real key against the real routes.
 * A method added to the SDK table is tested here without further work.
 */
// First: it sets the database address before anything opens a connection.
import {
  call,
  db,
  hex,
  makeCustomer,
  makeMember,
  makePayment,
  makeProduct,
  makeTeam,
  signIn,
  TEST_DB,
  type Team,
} from "./setup";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { API_ERROR_CODES, SDK_METHODS } from "@paylix/config/api-contract";
import {
  blocklistEntries,
  checkoutSessions,
  coupons,
  idempotencyKeys,
  paymentLinks,
  paymentRequests,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { __clearAllBuckets } from "@/lib/rate-limit";

type Method = (typeof SDK_METHODS)[keyof typeof SDK_METHODS];
const METHODS = Object.entries(SDK_METHODS).map(([name, method]) => ({
  name,
  ...(method as Method & { idempotent?: boolean; list?: string }),
}));

/**
 * Groups whose routes do not take a key yet. Take a group out when its routes
 * do; this set must be empty before the SDK is released.
 */
const NOT_YET: ReadonlySet<Method["group"]> = new Set([
  "checkout",
  "subscriptions",
  "payment-links",
  "payment-requests",
  "coupons",
  "test",
] as const);

const API = resolve(__dirname, "../../app");

/** The handler behind a path of the table. */
async function handlerOf({ verb, path }: { verb: string; path: string }) {
  const file = `${API}${path.replaceAll(/\{(\w+)}/g, "[$1]")}/route.ts`;
  if (!existsSync(file)) throw new Error(`there is no route for ${verb} ${path}`);
  const handler = (await import(/* @vite-ignore */ file))[verb];
  if (!handler) throw new Error(`${path} does not answer ${verb}`);
  return handler;
}

/** One row of everything an id can point at. */
async function fill(team: Team) {
  const base = { organizationId: team.id, livemode: team.livemode };
  const product = await makeProduct(team);
  const customer = await makeCustomer(team);
  const payment = await makePayment(team, product.id, customer.id);
  const subscription = await db
    .insert(subscriptions)
    .values({
      ...base,
      productId: product.id,
      customerId: customer.id,
      subscriberAddress: hex(20),
      contractAddress: hex(20),
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "active",
    })
    .returning();
  const checkout = await db
    .insert(checkoutSessions)
    .values({
      ...base,
      productId: product.id,
      merchantWallet: hex(20),
      amount: 1n,
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning();
  const link = await db
    .insert(paymentLinks)
    .values({ ...base, productId: product.id, name: "Link" } as never)
    .returning();
  const request = await db
    .insert(paymentRequests)
    .values({
      ...base,
      tokenHash: hex(32),
      lines: [],
      subtotalAmount: 1n,
      amount: 1n,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
    })
    .returning();
  const coupon = await db
    .insert(coupons)
    .values({ ...base, code: hex(4), type: "percent", percentOff: 10, duration: "once" } as never)
    .returning();
  const blocked = await db
    .insert(blocklistEntries)
    .values({ ...base, type: "email", value: "x@y.co" })
    .returning();
  const webhook = await db
    .insert(webhooks)
    .values({ ...base, url: "https://example.com/hook", secret: "whsec_1", events: [] })
    .returning();
  const delivery = await db
    .insert(webhookDeliveries)
    .values({
      webhookId: webhook[0].id,
      event: "payment.confirmed",
      payload: {},
      livemode: team.livemode,
    } as never)
    .returning();
  return {
    "/api/checkout/": checkout[0].id,
    "/api/subscriptions/": subscription[0].id,
    "/api/payments/": payment.id,
    "/api/customers/": customer.id,
    "/api/products/": product.id,
    "/api/payment-links/": link[0].id,
    "/api/payment-requests/": request[0].id,
    "/api/coupons/": coupon[0].id,
    "/api/blocklist/": blocked[0].id,
    // Before the shorter path: the first match counts.
    "/api/webhooks/deliveries/": delivery[0].id,
    "/api/webhooks/": webhook[0].id,
  };
}

describe.skipIf(!TEST_DB)("every SDK method", () => {
  let team: Team;
  let theirs: Awaited<ReturnType<typeof fill>>;
  let ours: Awaited<ReturnType<typeof fill>>;

  beforeAll(async () => {
    team = await makeTeam();
    const other = await makeTeam();
    ours = await fill(team);
    theirs = await fill(other);
  });
  beforeEach(() => {
    __clearAllBuckets();
    signIn(null);
  });

  const idFor = (ids: typeof ours, path: string) =>
    Object.entries(ids).find(([prefix]) => path.startsWith(prefix))?.[1] ?? "";
  const send = async (method: Method, options: Parameters<typeof call>[1] & { id?: string } = {}) =>
    call(await handlerOf(method), {
      method: method.verb,
      path: method.path.replace("{id}", options.id ?? "x"),
      params: options.id === undefined ? {} : { id: options.id },
      // A body that no route accepts, so that nothing is changed.
      ...(method.verb === "GET" || method.verb === "DELETE" ? {} : { body: [] }),
      ...options,
    });

  describe.each(METHODS.filter((m) => !NOT_YET.has(m.group)))("$name", (method) => {
    const takesId = method.path.includes("{id}");

    it("knows a key, and refuses everybody else", async () => {
      const id = takesId ? "00000000-0000-4000-8000-000000000000" : undefined;
      const known = await send(method, { key: team.key, id });
      expect([401, 403, 500]).not.toContain(known.status);
      expect(known.headers.get("ratelimit-limit")).toBeTruthy();

      expect((await send(method, { id })).status).toBe(401);
      // A bad key is not rescued by a browser session.
      signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
      expect((await send(method, { key: "sk_test_wrong", id })).status).toBe(401);
    });

    it.runIf(takesId)("does not find another team's id, or something that is no id", async () => {
      for (const id of [idFor(theirs, method.path), "abc"]) {
        const response = await send(method, { key: team.key, id });
        // A body may be judged before the id; both say nothing about the row.
        const allowed = method.verb === "GET" || method.verb === "DELETE" ? [404] : [400, 404];
        expect([id, allowed.includes(response.status), response.status]).toEqual([id, true, response.status]);
      }
    });

    it.runIf(method.verb === "GET" && takesId)("finds our own", async () => {
      const response = await send(method, { key: team.key, id: idFor(ours, method.path) });
      expect(response.status).toBe(200);
    });

    it.runIf(method.list)("answers in the promised shape, and refuses bad paging", async () => {
      const id = takesId ? idFor(ours, method.path) : undefined;
      const body = await (await send(method, { key: team.key, id })).json();
      const rows = method.list === "array" ? body : body[method.list as string];
      expect(Array.isArray(rows)).toBe(true);
      if (method.list !== "array") expect(body.has_more).toBe(false);
      const bad = await send(method, { key: team.key, id, path: `${method.path}?limit=-5` });
      expect(bad.status).toBe(400);
    });

    it.runIf(method.verb !== "GET" && method.verb !== "DELETE")(
      "answers bad input with a known code",
      async () => {
        const id = takesId ? idFor(ours, method.path) : undefined;
        const response = await send(method, { key: team.key, id });
        // Some calls take no body and may simply work.
        if (response.status < 400) return;
        expect(response.status).toBeLessThan(500);
        expect(Object.keys(API_ERROR_CODES)).toContain((await response.json()).error.code);
      },
      // A replay waits 12 seconds for the indexer, which does not run here.
      20_000,
    );
  });

  it.skipIf(NOT_YET.has("webhooks"))("never keeps a webhook secret for a repeated request", async () => {
    const response = await send(SDK_METHODS.createWebhook, {
      key: team.key,
      headers: { "idempotency-key": "hook-1" },
      body: { url: "https://example.com/new", events: ["payment.confirmed"] },
    });
    const { secret } = await response.json();
    expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify(await db.select().from(idempotencyKeys))).not.toContain(secret);
  });

  it.each([
    ["GET", "/api/keys"],
    ["POST", "/api/keys"],
    ["DELETE", "/api/keys/{id}"],
    ["POST", "/api/keys/{id}/rotate"],
    ["GET", "/api/settings"],
    ["PATCH", "/api/settings"],
    ["GET", "/api/settings/team"],
    ["GET", "/api/settings/audit-log"],
  ])("%s %s stays closed to keys", async (verb, path) => {
    const handler = await handlerOf({ verb, path });
    // Also with a session: the key decides.
    signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
    const response = await call(handler, {
      method: verb,
      path,
      key: team.key,
      params: { id: "00000000-0000-4000-8000-000000000000" },
      ...(verb === "GET" ? {} : { body: {} }),
    });
    expect(response.status).toBe(401);
  });
});
