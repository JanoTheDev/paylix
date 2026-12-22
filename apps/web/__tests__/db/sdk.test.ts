/**
 * The real SDK against the real routes: its fetch goes straight to the
 * handlers. Every answer has to fit the schema the OpenAPI file shows.
 */
// First: it sets the database address before anything opens a connection.
import { call, db, hex, makeCustomer, makePayment, makeTeam, signIn, TEST_DB, type Team } from "./setup";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type ApiOperation, SDK_METHODS, type SdkMethod } from "@paylix/config/api-contract";
import { merchantPayoutWallets, merchantProfiles, refundRequests, subscriptions } from "@paylix/db/schema";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { responseSchema } from "@/lib/openapi";
import { __clearAllBuckets } from "@/lib/rate-limit";
import { Paylix } from "../../../../packages/sdk/src";

// A test deployment to sell on. Nothing in this file reaches a chain.
vi.hoisted(() => {
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;
  process.env.BETTER_AUTH_URL = "http://shop.test";
});

// The two reads from the contract; the lab covers those.
vi.mock("@/lib/contract-version", () => ({ areContractsCurrent: async () => true }));
vi.mock("@/lib/accepted-tokens", () => ({ isTokenAccepted: async () => true }));
vi.mock("@/app/api/_shared/platform-fee", async (original) => ({
  ...(await original<object>()),
  getPlatformFeeBps: async () => 50n,
}));

const API = resolve(__dirname, "../../app");
const ROUTES = Object.values(SDK_METHODS) as ApiOperation[];

/** The last answer as the server sent it; the SDK unwraps some. */
let sent: unknown;

async function toRoute(url: string, init: RequestInit): Promise<Response> {
  const { pathname, search } = new URL(url);
  // Fixed paths first: /subscriptions/gift is not a subscription with id "gift".
  const op = ROUTES.filter((r) => r.verb === init.method)
    .sort((a, b) => Number(a.path.includes("{")) - Number(b.path.includes("{")))
    .find((r) => new RegExp(`^${r.path.replace("{id}", "[^/]+")}$`).test(pathname));
  if (!op) throw new Error(`the SDK calls an unknown route: ${init.method} ${pathname}`);
  const file = `${API}${op.path.replace("{id}", "[id]")}/route.ts`;
  if (!existsSync(file)) throw new Error(`there is no route for ${op.path}`);
  const id = new RegExp(`^${op.path.replace("{id}", "([^/]+)")}$`).exec(pathname)?.[1];
  const handler = (await import(/* @vite-ignore */ file))[op.verb];
  const response = await call(handler, {
    method: op.verb,
    path: pathname + search,
    headers: init.headers as Record<string, string>,
    ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
    params: id === undefined ? {} : { id: decodeURIComponent(id) },
  });
  sent = await response.clone().json();
  return response;
}

const client = (team: Team) =>
  new Paylix({
    apiKey: team.key,
    backendUrl: "http://paylix.test",
    maxRetries: 0,
    fetch: toRoute as unknown as typeof fetch,
  });

const called = new Set<SdkMethod>();

/** Calls a method and holds its answer against the published schema. */
async function ask<M extends SdkMethod>(
  paylix: Paylix,
  method: M,
  ...args: Parameters<Paylix[M]>
): Promise<Awaited<ReturnType<Paylix[M]>>> {
  __clearAllBuckets();
  called.add(method);
  const answer = await (paylix[method] as (...a: unknown[]) => Promise<unknown>).apply(paylix, args);
  const result = responseSchema(method).safeParse(sent);
  expect(result.success ? [] : result.error.issues, method).toEqual([]);
  return answer as Awaited<ReturnType<Paylix[M]>>;
}

/** Need a chain: the end-to-end lab calls these. */
const NEEDS_CHAIN: SdkMethod[] = [
  "cancelSubscription",
  "changeSubscriptionPlan",
  "refundPayment",
  "retryTrial",
  "testFaucet",
  "updateSubscriptionWallet",
];

describe.skipIf(!TEST_DB)("the SDK against the real routes", () => {
  let team: Team;
  let paylix: Paylix;
  let productId: string;
  let planId: string;
  let customer: Awaited<ReturnType<typeof makeCustomer>>;

  const price = { networkKey: "base-sepolia", tokenSymbol: "USDC", amount: "10000000" };
  const makeSubscription = async (values: Partial<typeof subscriptions.$inferInsert> = {}) => {
    const [row] = await db
      .insert(subscriptions)
      .values({
        organizationId: team.id,
        livemode: team.livemode,
        productId: planId,
        customerId: customer.id,
        subscriberAddress: hex(20),
        contractAddress: hex(20),
        networkKey: "base-sepolia",
        tokenSymbol: "USDC",
        status: "active",
        onChainId: String(Math.floor(Math.random() * 1e9)),
        intervalSeconds: 30 * 86_400,
        nextChargeDate: new Date(Date.now() + 10 * 86_400_000),
        ...values,
      })
      .returning();
    return row.id;
  };

  beforeAll(async () => {
    team = await makeTeam();
    await db
      .insert(merchantProfiles)
      .values({ organizationId: team.id, country: "NL", defaultPayoutWallet: hex(20) });
    await db
      .insert(merchantPayoutWallets)
      .values({ organizationId: team.id, networkKey: price.networkKey, walletAddress: null });
    paylix = client(team);
    productId = (await paylix.createProduct({ name: "Book", type: "one_time", prices: [price] })).id;
    planId = (
      await paylix.createProduct({
        name: "Pro",
        type: "subscription",
        billingInterval: "monthly",
        prices: [price],
      })
    ).id;
    customer = await makeCustomer(team);
  });
  beforeEach(() => signIn(null));

  it("products", async () => {
    const made = await ask(paylix, "createProduct", { name: "Mug", type: "one_time", prices: [price] });
    expect((await ask(paylix, "getProduct", made.id)).name).toBe("Mug");
    await ask(paylix, "updateProduct", made.id, { name: "Cup" });
    expect((await ask(paylix, "listProducts", { startingAfter: planId })).map((p) => p.name)).toEqual(["Cup"]);
  });

  it("customers", async () => {
    const made = await ask(paylix, "createCustomer", { email: "a@example.com" });
    await ask(paylix, "updateCustomer", made.id, { firstName: "Ada" });
    // Your own id works as well as ours.
    expect((await ask(paylix, "getCustomer", made.customerId)).customer.firstName).toBe("Ada");
    await ask(paylix, "getCustomerPortal", { customerId: made.customerId });
    expect((await ask(paylix, "createPortalSession", { customerId: made.customerId })).url).toContain("http");
    expect((await ask(paylix, "listCustomers", { limit: 1 })).has_more).toBe(true);
    await ask(paylix, "listCustomerInvoices", { customerId: made.customerId });
    await ask(paylix, "deleteCustomer", made.id);
    await expect(paylix.getCustomer(made.id)).rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  it("checkouts and coupons", async () => {
    const coupon = await ask(paylix, "createCoupon", { code: "TEN", type: "percent", percentOff: 10, duration: "once" });
    const checkout = await ask(paylix, "createCheckout", { productId, ...price, metadata: { order: "1" } });
    const applied = await ask(paylix, "applyCouponToCheckout", checkout.checkoutId, "ten");
    expect(applied.amount).toBe("9000000");
    expect((await ask(paylix, "getCheckout", checkout.checkoutId)).amount).toBe("9000000");
    await ask(paylix, "removeCouponFromCheckout", checkout.checkoutId);
    expect(await ask(paylix, "getCheckout", checkout.checkoutId)).toMatchObject({
      amount: "10000000",
      metadata: { order: "1" },
      paymentId: null,
    });
    await ask(paylix, "createSubscription", { productId: planId, ...price });
    expect(await ask(paylix, "listCoupons")).toHaveLength(1);
    await ask(paylix, "archiveCoupon", coupon.id);
  });

  it("payments, refunds and invoices", async () => {
    const payment = await makePayment(team, productId, customer.id);
    expect((await ask(paylix, "verifyPayment", { paymentId: payment.id })).verified).toBe(true);
    await ask(paylix, "getPayment", payment.id);
    expect(await ask(paylix, "listPayments", { customerId: customer.customerId })).toHaveLength(1);
    await db.insert(refundRequests).values({
      organizationId: team.id,
      livemode: team.livemode,
      paymentId: payment.id,
      customerId: customer.id,
      amount: 100,
    } as never);
    expect(await ask(paylix, "listRefundRequests", { status: "pending" })).toMatchObject([
      { customerId: customer.customerId },
    ]);
    await ask(paylix, "listRefunds");
    await ask(paylix, "listInvoices");
  });

  it("subscriptions", async () => {
    const id = await makeSubscription();
    expect((await ask(paylix, "getSubscription", id)).id).toBe(id);
    expect((await ask(paylix, "listSubscriptions", { status: "active" })).map((s) => s.id)).toContain(id);
    await ask(paylix, "pauseSubscription", id);
    await ask(paylix, "resumeSubscription", id);
    // Later than now planned: an earlier date is compared with the chain.
    await ask(paylix, "rescheduleSubscription", id, new Date(Date.now() + 15 * 86_400_000).toISOString());
    await ask(paylix, "compCharge", id);
    await ask(paylix, "scheduleSubscriptionCancellation", id);
    await ask(paylix, "resumeSubscriptionSchedule", id);
    await ask(paylix, "giftSubscription", { productId: planId, customerId: customer.customerId });
    const trial = await makeSubscription({
      status: "trialing",
      onChainId: null,
      trialEndsAt: new Date(Date.now() + 86_400_000),
    });
    await ask(paylix, "extendTrial", trial, 3);
    await ask(paylix, "cancelTrial", trial);
  });

  it("does an action once per idempotency key", async () => {
    const key = { idempotencyKey: "import-1" };
    const first = await paylix.createCustomer({ email: "once@example.com" }, key);
    expect(await paylix.createCustomer({ email: "once@example.com" }, key)).toEqual(first);
    await expect(paylix.createCustomer({ email: "other@example.com" }, key)).rejects.toMatchObject({
      status: 409,
      code: "idempotency_key_reused",
    });
  });

  it("does not find another team's rows", async () => {
    const stranger = client(await makeTeam());
    await expect(stranger.getProduct(productId)).rejects.toMatchObject({ status: 404 });
    await expect(stranger.getCustomer(customer.id)).rejects.toMatchObject({ status: 404 });
    expect(await stranger.listProducts()).toEqual([]);
  });

  it("payment links", async () => {
    const { link } = await ask(paylix, "createPaymentLink", { productId, name: "Shop" });
    await ask(paylix, "getPaymentLink", link.id);
    await ask(paylix, "updatePaymentLink", link.id, { maxRedemptions: 5 });
    expect(await ask(paylix, "listPaymentLinks")).toHaveLength(1);
    await ask(paylix, "archivePaymentLink", link.id);
  });

  it("payment requests", async () => {
    const made = await ask(paylix, "createPaymentRequest", {
      recipientEmail: "a@example.com",
      lines: [{ description: "Work", quantity: 2, unitAmount: "5000000" }],
      networkKey: price.networkKey,
      tokenSymbol: price.tokenSymbol,
    });
    expect(made).toMatchObject({ status: "open", amount: "10000000" });
    await ask(paylix, "getPaymentRequest", made.id);
    expect((await ask(paylix, "listPaymentRequests", { status: "open" })).paymentRequests).toHaveLength(1);
    expect((await ask(paylix, "voidPaymentRequest", made.id)).status).toBe("void");
  });

  it("blocklist", async () => {
    const entry = await ask(paylix, "addBlocklistEntry", { type: "email", value: "bad@example.com" });
    expect(await ask(paylix, "listBlocklist")).toHaveLength(1);
    await ask(paylix, "removeBlocklistEntry", entry.id);
  });

  it("webhooks", async () => {
    const hook = await ask(paylix, "createWebhook", { url: "https://example.com/h", events: ["payment.confirmed"] });
    expect(hook.secret).toMatch(/^whsec_/);
    expect(await ask(paylix, "getWebhook", hook.id)).not.toHaveProperty("secret");
    await ask(paylix, "listWebhooks");
    expect((await ask(paylix, "rotateWebhookSecret", hook.id)).secret).not.toBe(hook.secret);
    // Queued only: no sender runs here, so both come back as pending.
    const sent = await ask(paylix, "sendTestWebhook", hook.id, "payment.confirmed");
    expect((await ask(paylix, "listWebhookDeliveries", hook.id)).deliveries[0].id).toBe(sent.deliveryId);
    await ask(paylix, "replayWebhookDelivery", sent.deliveryId);
    await ask(paylix, "updateWebhook", hook.id, { isActive: false });
    await ask(paylix, "deleteWebhook", hook.id);
  }, 40_000);

  it("leaves no method out", () => {
    const missing = Object.keys(SDK_METHODS).filter((m) => !called.has(m as SdkMethod));
    expect(missing.sort()).toEqual([...NEEDS_CHAIN].sort());
  });
});
