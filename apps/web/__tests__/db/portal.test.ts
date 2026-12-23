/** What a customer can do in the portal, against a real Postgres and a chain. */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkoutSessions,
  coupons,
  customers,
  merchantPayoutWallets,
  type PendingPermitSignature,
  productPrices,
  products,
  refundRequests,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import { call, db, hex, makeCustomer, makePayment, makeProduct, makeTeam, TEST_DB, type Team } from "./setup";
import { startSubscriptionChain } from "./subscription-chain";

const mails = vi.hoisted(() => [] as { to: string; text: string; html: string }[]);
vi.mock("@paylix/mailer", async (original) => ({
  ...(await original<typeof import("@paylix/mailer")>()),
  sendMail: async (mail: { to: string; text: string; html: string }) => {
    mails.push(mail);
    return { ok: true };
  },
}));

const chain = await startSubscriptionChain();
const MANAGER = getAddress(hex(20) as `0x${string}`);
const USDC = getAddress(hex(20) as `0x${string}`);
Object.assign(process.env, {
  NEXT_PUBLIC_NETWORK: "base-sepolia",
  NEXT_PUBLIC_MOCK_USDC_ADDRESS: USDC,
  BASE_SEPOLIA_RPC_URL: chain.url,
  BASE_SEPOLIA_PAYMENT_VAULT: hex(20),
  BASE_SEPOLIA_SUBSCRIPTION_MANAGER: MANAGER,
  RELAYER_PRIVATE_KEY: generatePrivateKey(),
});

const { signPortalToken } = await import("@/lib/portal-tokens");
const { portalCookieName } = await import("@/lib/portal-auth");
const { __clearAllBuckets } = await import("@/lib/rate-limit");
const typed = await import("@/lib/typed-data");
const relay = await import("@/app/api/checkout/[id]/relay/route");
const session = await import("@/app/api/portal/session/[customerId]/route");
const link = await import("@/app/api/portal/link/route");
const data = await import("@/app/api/portal/[customerId]/route");
const change = await import("@/app/api/portal/change-subscription/route");
const refunds = await import("@/app/api/portal/refund-requests/route");

const DAY = 86_400_000;
const START = Math.floor(Date.now() / 1000) * 1000;
const inDays = (days: number) => new Date(START + days * DAY);
const MERCHANT = getAddress(hex(20) as `0x${string}`);
const PLAN = { type: "subscription", billingInterval: "monthly" } as const;

let team: Team;
type Customer = typeof customers.$inferSelect;
type Sub = typeof subscriptions.$inferSelect;

async function makePlan(amount = 10_000_000n, values = {}) {
  const product = await makeProduct(team, { ...PLAN, ...values });
  await db.insert(productPrices).values({
    productId: product.id,
    livemode: false,
    networkKey: "base-sepolia",
    tokenSymbol: "USDC",
    amount,
  });
  return product;
}

async function makeSub(customer: Customer, values: Partial<typeof subscriptions.$inferInsert> = {}) {
  const [sub] = await db
    .insert(subscriptions)
    .values({
      organizationId: team.id,
      livemode: false,
      productId: values.productId ?? (await makePlan()).id,
      customerId: customer.id,
      subscriberAddress: getAddress(hex(20) as `0x${string}`),
      contractAddress: MANAGER,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "active",
      amount: 10_000_000n,
      onChainId: String(Math.floor(Math.random() * 1e12)),
      intervalSeconds: 30 * 86_400,
      nextChargeDate: inDays(10),
      currentPeriodEnd: inDays(10),
      ...values,
    })
    .returning();
  if (sub.onChainId) {
    chain.add(sub.onChainId, { subscriber: sub.subscriberAddress, next: sub.nextChargeDate ?? undefined });
  }
  return sub;
}
const read = async (id: string) =>
  (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0];
const events = async (event: string) =>
  (
    await db
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(and(eq(webhooks.organizationId, team.id), eq(webhookDeliveries.event, event)))
  ).map(({ payload }) => (payload as { data: Record<string, unknown> }).data);

const cookieOf = (customer: Customer) =>
  `${portalCookieName(customer.id)}=${signPortalToken(customer.id)}`;

async function act(customer: Customer, action: string, body: Record<string, unknown>, headers = {}) {
  const { POST } = await import(`../../app/api/portal/${action}/route.ts`);
  const response = await call(POST, {
    body: { customerId: customer.id, ...body },
    headers: { cookie: cookieOf(customer), ...headers },
  });
  return { status: response.status, body: await response.json() };
}

describe.skipIf(!TEST_DB)("customer portal", () => {
  beforeAll(async () => {
    team = await makeTeam();
    await db.insert(merchantPayoutWallets).values({
      organizationId: team.id,
      networkKey: "base-sepolia",
      walletAddress: MERCHANT,
    });
    await db.insert(webhooks).values({
      organizationId: team.id,
      livemode: false,
      url: "https://example.com/hook",
      secret: "whsec_x",
      events: Object.keys(WEBHOOK_EVENTS),
    });
  });
  beforeEach(() => {
    chain.reset();
    mails.length = 0;
    __clearAllBuckets();
  });
  afterAll(() => chain.close());

  describe("signing in", () => {
    const open = (customerId: string, token: string) =>
      session.GET(new Request(`http://test/portal/${customerId}?token=${token}`), {
        params: Promise.resolve({ customerId }),
      });

    it("swaps the token for a cookie and leaves it out of the address", async () => {
      const customer = await makeCustomer(team);
      const response = await open(customer.id, signPortalToken(customer.id));
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(`/portal/${customer.id}`);
      const cookie = response.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=lax/i);

      const answer = await call(data.GET, {
        params: { customerId: customer.id },
        headers: { cookie: cookie.split(";")[0] },
      });
      expect(answer.status).toBe(200);
    });

    it("gives no cookie for a wrong, an old or somebody else's token", async () => {
      const customer = await makeCustomer(team);
      for (const token of ["x", signPortalToken(customer.id, -1), signPortalToken(randomUUID())]) {
        expect((await open(customer.id, token)).headers.get("set-cookie")).toBeNull();
      }
    });

    it("links live a day at most", async () => {
      vi.useFakeTimers({ now: Date.now() });
      const id = randomUUID();
      const token = signPortalToken(id);
      vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
      const cookie = (await open(id, token)).headers.get("set-cookie");
      vi.useRealTimers();
      expect(cookie).toBeNull();
    });

    it("refuses a request from another site that brings the cookie along", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer);
      const answer = await act(customer, "pause-subscription", { subscriptionId: sub.id }, {
        "sec-fetch-site": "same-site",
      });
      expect(answer.status).toBe(401);
      expect((await read(sub.id)).status).toBe("active");
    });

    it("mails a link to the address on file and answers the same for strangers", async () => {
      const customer = await makeCustomer(team, { email: `${randomUUID()}@shop.test` });
      await makeSub(customer);
      const ask = async (body: object) => {
        const response = await call(link.POST, { body });
        return `${response.status} ${await response.text()}`;
      };
      const known = await ask({ customerId: customer.id });
      expect(await ask({ customerId: randomUUID() })).toBe(known);
      expect(await ask({ email: "nobody@shop.test" })).toBe(known);
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      expect(mails[0].to).toBe(customer.email);
      expect(mails[0].text).toContain(`/portal/${customer.id}?token=`);

      await ask({ email: customer.email?.toUpperCase() });
      await vi.waitFor(() => expect(mails).toHaveLength(2));
    });

    it("mails a deleted customer who is still charged, and no other", async () => {
      const email = `${randomUUID()}@gone.test`;
      const paying = await makeCustomer(team, { email, deletedAt: new Date() });
      await makeSub(paying);
      const done = await makeCustomer(team, { email, deletedAt: new Date() });
      await makeSub(done, { status: "cancelled" });
      await call(link.POST, { body: { customerId: done.id } });
      await call(link.POST, { body: { customerId: paying.id } });
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      expect(mails[0].text).toContain(`/portal/${paying.id}?token=`);
    });

    it("stops somebody who has mails sent again and again", async () => {
      const customer = await makeCustomer(team);
      const codes = [];
      for (let i = 0; i < 4; i++) {
        codes.push((await call(link.POST, { body: { customerId: customer.id } })).status);
      }
      expect(codes).toEqual([200, 200, 200, 429]);
    });
  });

  it("lets a deleted customer cancel, and nothing else", async () => {
    const customer = await makeCustomer(team, { deletedAt: new Date() });
    const sub = await makeSub(customer);
    for (const action of ["pause-subscription", "change-subscription", "pay-now", "resume-schedule"]) {
      expect((await act(customer, action, { subscriptionId: sub.id })).status).toBe(401);
    }
    const page = await call(data.GET, {
      params: { customerId: customer.id },
      headers: { cookie: cookieOf(customer) },
    });
    expect(page.status).toBe(401);
    expect((await act(customer, "cancel-subscription", { subscriptionId: sub.id })).status).toBe(200);
    expect((await read(sub.id)).status).toBe("cancelled");
  });

  it("never touches another customer's subscription", async () => {
    const mine = await makeCustomer(team);
    const sub = await makeSub(await makeCustomer(team));
    for (const action of ["cancel-subscription", "pause-subscription", "change-subscription", "pay-now"]) {
      expect((await act(mine, action, { subscriptionId: sub.id })).status).toBe(404);
    }
    expect((await read(sub.id)).status).toBe("active");
  });

  it("cancels on the chain, and says so when that fails", async () => {
    const customer = await makeCustomer(team);
    const sub = await makeSub(customer);
    chain.cancels = "revert";
    const failed = await act(customer, "cancel-subscription", { subscriptionId: sub.id });
    expect(failed).toMatchObject({ status: 502, body: { error: { code: "cancel_failed" } } });
    expect((await read(sub.id)).status).not.toBe("cancelled");
    chain.cancels = "land";
    expect((await act(customer, "cancel-subscription", { subscriptionId: sub.id })).status).toBe(200);
    expect(await read(sub.id)).toMatchObject({ status: "cancelled" });
  });

  it("does not resume what the merchant paused", async () => {
    const customer = await makeCustomer(team);
    const sub = await makeSub(customer, { status: "paused", pausedAt: new Date(), pausedBy: "merchant" });
    expect((await act(customer, "resume-subscription", { subscriptionId: sub.id })).status).toBe(403);
  });

  it("asks for a refund once, also with two quick clicks", async () => {
    const customer = await makeCustomer(team);
    const payment = await makePayment(team, (await makePlan()).id, customer.id);
    const ask = () => act(customer, "refund-requests", { paymentId: payment.id, amount: 400 });
    const codes = (await Promise.all([ask(), ask()])).map((a) => a.status).sort();
    expect(codes).toEqual([201, 409]);
    expect(await db.select().from(refundRequests).where(eq(refundRequests.paymentId, payment.id))).toHaveLength(1);
    const [event] = (await events("refund.requested")).filter((e) => e.paymentId === payment.id);
    expect(event).toMatchObject({ customerId: customer.customerId, amount: 400, metadata: {} });
    const list = await call(refunds.GET, {
      path: `/x?customerId=${customer.id}`,
      headers: { cookie: cookieOf(customer) },
    });
    expect(await list.json()).toHaveLength(1);
  });

  describe("another plan or wallet", () => {
    const buyer = privateKeyToAccount(generatePrivateKey());

    async function startChange(customer: Customer, sub: Sub, productId?: string) {
      const { status, body } = await act(customer, "change-subscription", {
        subscriptionId: sub.id,
        productId,
      });
      if (status !== 200) return { status, body, checkout: null };
      const id = new URL(body.checkoutUrl).pathname.split("/").pop() as string;
      const [checkout] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
      return { status, body, checkout };
    }

    async function signAndSend(
      checkout: typeof checkoutSessions.$inferSelect,
      startsAt: Date | null,
      interval = 30 * 86_400,
    ) {
      const deadline = startsAt ? typed.trialDeadline(startsAt) : typed.paymentDeadline();
      const permitValue = checkout.amount * 1000n;
      const intentSignature = await buyer.signTypedData(
        typed.subscriptionIntent({
          chainId: 84532,
          contract: MANAGER,
          settlement: "eip2612",
          buyer: buyer.address,
          token: USDC,
          merchant: checkout.merchantWallet as `0x${string}`,
          amount: checkout.amount,
          ...typed.sessionHashes(checkout),
          maxFeeBps: BigInt(checkout.maxFeeBps ?? 0),
          nonce: typed.sessionIntentNonce(checkout.id),
          deadline,
          interval: BigInt(interval),
          permitValue,
        }) as never,
      );
      const response = await call(relay.POST, {
        params: { id: checkout.id },
        headers: { "x-checkout-key": checkout.clientSecret },
        body: {
          buyer: buyer.address,
          deadline: deadline.toString(),
          permitValue: permitValue.toString(),
          v: 27,
          r: `0x${"1".repeat(64)}`,
          s: `0x${"2".repeat(64)}`,
          intentSignature,
          networkKey: "base-sepolia",
          tokenSymbol: "USDC",
          acceptPaid: startsAt === null,
        },
      });
      return { status: response.status, body: await response.json() };
    }

    it("offers what the shop sells, and nothing it hides", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer);
      const other = await makePlan(25_000_000n);
      const hidden = await makePlan(1n, { isInternal: true });
      const off = await makePlan(1n, { isActive: false });
      const answer = await call(change.GET, {
        path: `/x?${new URLSearchParams({ customerId: customer.id, subscriptionId: sub.id })}`,
        headers: { cookie: cookieOf(customer) },
      });
      const ids = (await answer.json()).plans.map((p: { id: string }) => p.id);
      expect(ids).toContain(other.id);
      for (const id of [hidden.id, off.id, sub.productId]) expect(ids).not.toContain(id);
      expect((await startChange(customer, sub, hidden.id)).status).toBe(404);
      // One they have already would be charged twice.
      await makeSub(customer, { productId: other.id });
      expect((await startChange(customer, sub, other.id)).status).toBe(404);
      const { createChangeCheckout } = await import("@/lib/subscription-change");
      expect(await createChangeCheckout(sub, { productId: other.id })).toMatchObject({ code: "invalid_state" });
    });

    it("starts the new one at the next period and ends the old one on the chain", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer);
      const { checkout } = await startChange(customer, sub, (await makePlan(25_000_000n)).id);
      expect(checkout).toMatchObject({ replacesSubscriptionId: sub.id, amount: 25_000_000n });

      const answer = await signAndSend(checkout!, sub.nextChargeDate);
      expect(answer).toMatchObject({ status: 200, body: { trial: true } });

      const next = await read(answer.body.subscriptionId);
      expect(next).toMatchObject({
        status: "trialing",
        customerId: customer.id,
        trialEndsAt: sub.nextChargeDate,
        replacesSubscriptionId: sub.id,
        subscriberAddress: buyer.address,
      });
      // No mail that welcomes them to a trial.
      expect(next.trialStartedEmailSentAt).not.toBeNull();
      // The answer does not wait for the block.
      await vi.waitFor(async () => expect((await read(sub.id)).status).toBe("cancelled"), 10_000);
      expect(chain.subs.get(sub.onChainId!)!.status).toBe(3);

      const [event] = (await events("subscription.changed")).filter((e) => e.subscriptionId === next.id);
      expect(event).toMatchObject({
        previousSubscriptionId: sub.id,
        previousProductId: sub.productId,
        nextChargeDate: sub.nextChargeDate!.toISOString(),
      });
      const started = await events("subscription.trial_started");
      expect(started.filter((e) => e.subscriptionId === next.id)).toHaveLength(0);
      const ended = (await events("subscription.cancelled")).filter((e) => e.subscriptionId === sub.id);
      expect(ended).toMatchObject([{ reason: "replaced" }]);
    });

    it("keeps the change when the chain does not answer: nothing charges the old one", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer);
      const { checkout } = await startChange(customer, sub);
      chain.cancels = "revert";
      expect((await signAndSend(checkout!, sub.nextChargeDate)).status).toBe(200);
      expect((await read(sub.id)).cancelRequestedAt).not.toBeNull();
    });

    it("refuses a signature from before a renewal", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer);
      const { checkout } = await startChange(customer, sub);
      await db.update(subscriptions).set({ nextChargeDate: inDays(40) }).where(eq(subscriptions.id, sub.id));
      expect((await signAndSend(checkout!, sub.nextChargeDate)).status).toBe(400);
      expect(await read(sub.id)).toMatchObject({ status: "active", cancelRequestedAt: null });
    });

    it("takes the payment now after a failed renewal, and keeps the keeper away", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer, { status: "past_due", nextChargeDate: inDays(-2) });
      const { checkout } = await startChange(customer, sub);
      const answer = await signAndSend(checkout!, null);
      expect(answer.status).toBe(200);
      expect(answer.body.txHash).toMatch(/^0x/);
      expect((await read(sub.id)).chargeLeaseUntil!.getTime()).toBeGreaterThan(Date.now());
    });

    it("holds the old one until the new signature ends, unless it changed meanwhile", async () => {
      const { loadChange, holdOldCharge } = await import("@/lib/subscription-change");
      const until = typed.paymentDeadline();
      const plan = async (values: Partial<typeof subscriptions.$inferInsert>) => {
        const sub = await makeSub(await makeCustomer(team), {
          status: "past_due",
          nextChargeDate: inDays(-2),
          ...values,
        });
        const planned = await loadChange({ replacesSubscriptionId: sub.id });
        if (!planned?.ok) throw new Error("no plan");
        return { sub, planned };
      };
      const held = await plan({});
      const lease = await holdOldCharge(held.planned, until);
      expect(lease!.getTime()).toBeGreaterThan(Number(until) * 1000);

      for (const meanwhile of [
        { status: "active" as const, nextChargeDate: inDays(28) },
        { cancelRequestedAt: new Date() },
      ]) {
        const { sub, planned } = await plan({});
        await db.update(subscriptions).set(meanwhile).where(eq(subscriptions.id, sub.id));
        expect(await holdOldCharge(planned, until)).toBeNull();
      }
    });

    it("works for one that began as a trial, once its first charge is in", async () => {
      const customer = await makeCustomer(team);
      const stamp = { trialConversionSubmittedAt: inDays(-20), trialConversionTxHash: hex(32) };
      const sub = await makeSub(customer, stamp);
      expect((await startChange(customer, sub)).status).toBe(200);
      const first = await makeSub(customer, { ...stamp, status: "trialing", onChainId: null, trialEndsAt: inDays(3) });
      expect((await startChange(customer, first)).status).toBe(409);
    });

    it.each(["active", "past_due"] as const)("signs a plan again that is no longer sold (%s)", async (status) => {
      const customer = await makeCustomer(team);
      const plan = await makePlan();
      const sub = await makeSub(customer, { status, productId: plan.id });
      await db.update(products).set({ isActive: false }).where(eq(products.id, plan.id));
      expect((await startChange(customer, sub)).status).toBe(200);
      const other = await makeSub(customer);
      expect((await startChange(customer, other, plan.id)).body.error.code).toBe("not_found");
    });

    it("keeps a discount without redeeming it again", async () => {
      const customer = await makeCustomer(team, { walletAddress: buyer.address });
      const [coupon] = await db
        .insert(coupons)
        .values({
          organizationId: team.id,
          livemode: false,
          code: randomUUID().slice(0, 8).toUpperCase(),
          type: "percent",
          percentOff: 10,
          duration: "forever",
          firstTimeCustomerOnly: true,
          redemptionCount: 1,
        })
        .returning();
      const sub = await makeSub(customer, { appliedCouponId: coupon.id });
      await makePayment(team, sub.productId, customer.id);
      const { checkout } = await startChange(customer, sub);
      expect(checkout!.amount).toBe(9_000_000n);
      const answer = await signAndSend(checkout!, sub.nextChargeDate);
      expect(answer.status).toBe(200);
      expect((await read(answer.body.subscriptionId)).appliedCouponId).toBe(coupon.id);
      const [after] = await db.select().from(coupons).where(eq(coupons.id, coupon.id));
      expect(after.redemptionCount).toBe(1);
    });

    it("stores no checkout for a coin that cannot wait", async () => {
      const { createChangeCheckout } = await import("@/lib/subscription-change");
      const sub = await makeSub(await makeCustomer(team));
      const currency = { networkKey: "base", tokenSymbol: "DAI" };
      expect(await createChangeCheckout(sub, { currency })).toMatchObject({ code: "not_supported" });
      const stored = await db
        .select()
        .from(checkoutSessions)
        .where(eq(checkoutSessions.replacesSubscriptionId, sub.id));
      expect(stored).toHaveLength(0);
    });

    it("lets a customer change only a few times a day", async () => {
      const customer = await makeCustomer(team, { walletAddress: buyer.address });
      const statuses = [];
      for (let i = 0; i < 6; i++) {
        const sub = await makeSub(customer);
        const { checkout } = await startChange(customer, sub);
        statuses.push((await signAndSend(checkout!, sub.nextChargeDate)).status);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it("keeps a stranger's address off a customer that a public checkout names", async () => {
      const { createCheckoutSession } = await import("@/lib/checkout-sessions");
      const make = async (customerId: string | null, restartedFrom: string | null) => {
        const productId = (await makePlan(10_000_000n, { trialDays: 14 })).id;
        const made = await createCheckoutSession({
          organizationId: team.id,
          livemode: false,
          productId,
          currency: "first",
          ttlMs: DAY,
          customerId,
          restartedFrom,
        });
        if (!made.ok) throw new Error(made.message);
        return made.session;
      };
      const customerId = `cust_${randomUUID()}`;
      const checkout = await make(customerId, (await make(null, null)).id);
      await db
        .update(checkoutSessions)
        .set({ buyerEmail: `${randomUUID()}@stranger.test` })
        .where(eq(checkoutSessions.id, checkout.id));
      const answer = await signAndSend(checkout, new Date(Date.now() + 14 * DAY));
      expect(answer).toMatchObject({ status: 200, body: { trial: true } });
      const [named] = await db.select().from(customers).where(eq(customers.customerId, customerId));
      expect(named.email).toBeNull();

      // Their own wallet proves who pays, not who typed the address.
      const known = await makeCustomer(team);
      await db
        .update(customers)
        .set({ email: null, walletAddress: buyer.address })
        .where(eq(customers.id, known.id));
      const second = await make(known.customerId, checkout.id);
      await db
        .update(checkoutSessions)
        .set({ buyerEmail: `${randomUUID()}@stranger.test` })
        .where(eq(checkoutSessions.id, second.id));
      const again = await signAndSend(second, new Date(Date.now() + 14 * DAY));
      expect(again).toMatchObject({ status: 200, body: { trial: true } });
      const [after] = await db.select().from(customers).where(eq(customers.id, known.id));
      expect(after.email).toBeNull();
    });

    it("is refused where it would charge twice or change nothing", async () => {
      const customer = await makeCustomer(team);
      for (const values of [
        { nextChargeDate: new Date(Date.now() + 60_000) },
        { cancelRequestedAt: new Date() },
        { status: "cancelled" as const },
        { status: "paused" as const, pausedAt: new Date() },
        { lastChargeTxHash: hex(32) },
      ]) {
        const sub = await makeSub(customer, values);
        expect((await startChange(customer, sub)).status).toBe(409);
      }
    });

    it("is there for the merchant too", async () => {
      const sub = await makeSub(await makeCustomer(team));
      const plan = await makePlan(5_000_000n);
      const post = async (action: string, body: object) => {
        const { POST } = await import(`../../app/api/subscriptions/[id]/${action}/route.ts`);
        const response = await call(POST, { key: team.key, body, params: { id: sub.id } });
        return { status: response.status, body: await response.json() };
      };
      for (const answer of [
        await post("change-plan", { productId: plan.id }),
        await post("update-wallet", { newWallet: buyer.address }),
      ]) {
        expect(answer).toMatchObject({
          status: 201,
          body: { checkoutUrl: expect.stringContaining("/checkout/"), checkoutId: expect.any(String) },
        });
      }
      const same = await post("update-wallet", { newWallet: sub.subscriberAddress });
      expect(same.body.error.code).toBe("same_wallet");
    });
  });

  describe("after a failed payment", () => {
    it("looks at the wallet before it uses up a try", async () => {
      const customer = await makeCustomer(team);
      const sub = await makeSub(customer, {
        status: "past_due",
        nextChargeDate: inDays(-2),
        lastChargeAttemptAt: new Date(),
      });
      chain.node.balance = 1_000_000n;
      const poor = await act(customer, "pay-now", { subscriptionId: sub.id });
      expect(poor.body.error).toMatchObject({ code: "insufficient_balance" });
      expect(poor.body.error.message).toContain("1.00 USDC");
      expect((await read(sub.id)).lastChargeAttemptAt).not.toBeNull();

      chain.node.balance = 10n ** 12n;
      chain.node.allowance = 10n ** 12n;
      expect((await act(customer, "pay-now", { subscriptionId: sub.id })).status).toBe(200);
      expect((await read(sub.id)).lastChargeAttemptAt).toBeNull();
    });

    const failedTrial = (customer: Customer, values: Partial<typeof subscriptions.$inferInsert> = {}) =>
      makeSub(customer, {
        status: "trial_conversion_failed",
        onChainId: null,
        pendingPermitSignature: {
          permit: { deadline: Date.now() / 1000 + 86_400 },
        } as unknown as PendingPermitSignature,
        ...values,
      });

    it("does not try what cannot work", async () => {
      const customer = await makeCustomer(team);
      const pay = (sub: Sub) => act(customer, "pay-now", { subscriptionId: sub.id });

      chain.node.balance = 1_000_000n;
      expect((await pay(await failedTrial(customer))).body.error.code).toBe("insufficient_balance");
      chain.node.balance = 10n ** 12n;
      chain.node.allowance = 10n ** 12n;
      const outdated = await failedTrial(customer, { trialConversionLastError: "intent_schema_outdated" });
      expect((await pay(outdated)).status).toBe(409);
      // Held, because its replacement is being paid.
      const held = await failedTrial(customer, { chargeLeaseUntil: inDays(1) });
      expect((await pay(held)).status).toBe(409);
      expect((await read(held.id)).status).toBe("trial_conversion_failed");

      const stuck = await makeSub(customer, { status: "past_due", nextChargeDate: inDays(-2) });
      chain.subs.get(stuck.onChainId!)!.status = 2;
      chain.node.version = "1";
      expect((await pay(stuck)).body.error.code).toBe("approval_required");
      chain.node.version = "2";
      expect((await pay(stuck)).status).toBe(200);
    });

    it("tries a failed trial again", async () => {
      const customer = await makeCustomer(team);
      const sub = await failedTrial(customer);
      chain.node.balance = 10n ** 12n;
      expect((await act(customer, "pay-now", { subscriptionId: sub.id })).status).toBe(200);
      expect((await read(sub.id)).status).toBe("trialing");
    });
  });
});
