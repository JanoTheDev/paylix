import { type ApiOperation, SDK_METHODS } from "@paylix/config/api-contract";
import { describe, expect, it, vi } from "vitest";
import { Paylix } from "../client";

const ID = "7f0c1d5e-3a52-4d0c-9b55-0a5a4f0c9b11";
const byId = { subscriptionId: ID, paymentId: ID, customerId: ID, productId: ID };

/** Arguments before `options` for the methods that do not take just an id. */
const ARGS: Partial<Record<keyof typeof SDK_METHODS, unknown[]>> = {
  createCheckout: [byId],
  createSubscription: [byId],
  applyCouponToCheckout: [ID, "WELCOME10"],
  giftSubscription: [byId],
  cancelSubscription: [byId],
  changeSubscriptionPlan: [byId],
  updateSubscriptionWallet: [{ ...byId, newWallet: "0x1" }],
  extendTrial: [ID, 7],
  rescheduleSubscription: [ID, "2026-10-01T00:00:00Z"],
  verifyPayment: [byId],
  refundPayment: [{ ...byId, amount: 1, txHash: "0x1" }],
  createCustomer: [{}],
  updateCustomer: [ID, {}],
  getCustomerPortal: [byId],
  createPortalSession: [byId],
  listCustomerInvoices: [{ ...byId }],
  createProduct: [{}],
  updateProduct: [ID, {}],
  createPaymentLink: [{}],
  updatePaymentLink: [ID, {}],
  createPaymentRequest: [{}],
  createCoupon: [{}],
  addBlocklistEntry: [{}],
  createWebhook: [{}],
  updateWebhook: [ID, {}],
  sendTestWebhook: [ID, "payment.confirmed"],
  testFaucet: [{}],
};
/** Lists that belong to one row take its id too. */
const PAGE = { limit: 5, startingAfter: ID, createdAfter: "2026-01-01T00:00:00Z", createdBefore: "2026-02-01T00:00:00Z" };
const LIST_ARGS: Partial<Record<keyof typeof SDK_METHODS, unknown[]>> = {
  listCustomerInvoices: [{ customerId: ID, ...PAGE }],
  listWebhookDeliveries: [ID, PAGE],
};

async function send(name: string, args: unknown[]) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}", { status: 200 }));
  const paylix = new Paylix({
    apiKey: "sk_test_1",
    backendUrl: "http://paylix.test",
    fetch: spy as unknown as typeof fetch,
  });
  await (paylix as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args);
  const [url, init] = spy.mock.calls[0];
  return { url: new URL(url), init };
}

describe("the SDK against the server's list of methods", () => {
  it("has every method and no other", () => {
    const mine = Object.getOwnPropertyNames(Paylix.prototype).filter(
      (n) => n !== "constructor" && n !== "network",
    );
    expect(mine.sort()).toEqual(Object.keys(SDK_METHODS).sort());
  });

  const methods = Object.entries(SDK_METHODS) as [keyof typeof SDK_METHODS, ApiOperation][];

  it.each(methods)("%s calls its route", async (name, op) => {
    const args = ARGS[name] ?? (op.path.includes("{id}") ? [ID] : []);
    const { url, init } = await send(name, op.idempotent ? [...args, { idempotencyKey: "mine" }] : args);
    expect(`${init.method} ${url.pathname}`).toBe(`${op.verb} ${op.path.replace("{id}", ID)}`);
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(op.idempotent ? "mine" : undefined);
  });

  it.each(methods.filter(([, op]) => op.list))("%s passes the page on", async (name) => {
    const { url } = await send(name, LIST_ARGS[name] ?? [PAGE]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "5",
      starting_after: ID,
      created_after: PAGE.createdAfter,
      created_before: PAGE.createdBefore,
    });
  });

  it.each(methods.filter(([, op]) => op.path.includes("{id}")))(
    "%s refuses an id that would become another route",
    async (name) => {
      const args = ARGS[name] ?? [ID];
      for (const bad of ["", " ", ".", ".."]) {
        const [first, ...rest] = args;
        const wrong =
          typeof first === "string"
            ? bad
            : Object.fromEntries(
                Object.entries(first as object).map(([k, v]) => [k, v === ID ? bad : v]),
              );
        await expect(send(name, [wrong, ...rest]), `"${bad}"`).rejects.toThrow("is not an id");
      }
    },
  );

  it.each(["listPayments", "listSubscriptions"])("%s refuses an empty customer", async (name) => {
    await expect(send(name, [{ customerId: "" }])).rejects.toThrow("customerId must not be empty");
  });

  it.each(["networkKey", "tokenSymbol"])("a checkout refuses an empty %s", async (field) => {
    await expect(send("createCheckout", [{ productId: ID, [field]: "" }])).rejects.toThrow(field);
  });
});
