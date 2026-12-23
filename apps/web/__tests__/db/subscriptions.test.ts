/** What a merchant does to a subscription, against a real Postgres and a chain. */
import { and, eq } from "drizzle-orm";
import { getAddress } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkoutSessions,
  customers,
  emailOutbox,
  payments,
  type PendingPermitSignature,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import { call, db, hex, makeCustomer, makeProduct, makeTeam, TEST_DB, type Team } from "./setup";
import { checkRateLimitAsync, resetRateLimit } from "@/lib/rate-limit";
import { startSubscriptionChain } from "./subscription-chain";

const chain = await startSubscriptionChain();
Object.assign(process.env, {
  NEXT_PUBLIC_NETWORK: "base-sepolia",
  NEXT_PUBLIC_MOCK_USDC_ADDRESS: hex(20),
  BASE_SEPOLIA_RPC_URL: chain.url,
  BASE_SEPOLIA_PAYMENT_VAULT: hex(20),
  BASE_SEPOLIA_SUBSCRIPTION_MANAGER: hex(20),
  RELAYER_PRIVATE_KEY: generatePrivateKey(),
});

const DAY = 86_400_000;
const MONTH = 30 * DAY;
// Whole seconds, as on the chain.
const START = Math.floor(Date.now() / 1000) * 1000;
const inDays = (days: number) => new Date(START + days * DAY);

type Sub = typeof subscriptions.$inferSelect;
let team: Team;
let productId: string;

/** Its customer's profile holds another wallet than the one that subscribed. */
async function makeSub(values: Partial<typeof subscriptions.$inferInsert> = {}): Promise<Sub> {
  const customer = await makeCustomer(team, { walletAddress: hex(20) });
  const next = inDays(10);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      productId,
      customerId: customer.id,
      subscriberAddress: getAddress(hex(20) as `0x${string}`),
      contractAddress: process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER as string,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "active",
      onChainId: String(Math.floor(Math.random() * 1e12)),
      intervalSeconds: MONTH / 1000,
      nextChargeDate: next,
      currentPeriodStart: new Date(next.getTime() - MONTH),
      currentPeriodEnd: next,
      ...values,
    })
    .returning();
  if (sub.onChainId) {
    chain.add(sub.onChainId, {
      subscriber: sub.subscriberAddress,
      next: sub.nextChargeDate ?? undefined,
    });
  }
  return sub;
}
const read = async (id: string) =>
  (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0];
const events = async (id: string) =>
  (
    await db
      .select({ event: webhookDeliveries.event, payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(eq(webhooks.organizationId, team.id))
  )
    .map(({ event, payload }) => ({
      event,
      ...(payload as { data: Record<string, unknown> }).data,
    }))
    .filter((e) => (e as { subscriptionId?: unknown }).subscriptionId === id);

async function act(id: string, action: string, body?: unknown, key = team.key) {
  const { POST } = await import(`../../app/api/subscriptions/[id]/${action}/route.ts`);
  const response = await call(POST, { key, method: "POST", body, params: { id } });
  return { status: response.status, body: await response.json() };
}

const signature = (deadline: Date) =>
  ({ permit: { deadline: deadline.getTime() / 1000 } }) as unknown as PendingPermitSignature;

describe.skipIf(!TEST_DB)("subscriptions", () => {
  beforeAll(async () => {
    team = await makeTeam();
    productId = (await makeProduct(team, { type: "subscription", billingInterval: "monthly" })).id;
    await db.insert(webhooks).values({
      organizationId: team.id,
      livemode: team.livemode,
      url: "https://example.com/hook",
      secret: "whsec_x",
      events: Object.keys(WEBHOOK_EVENTS),
    });
  });
  beforeEach(() => chain.reset());
  afterAll(() => chain.close());

  describe("cancel now", () => {
    it.each(["cancel", "cancel-gasless"])("%s ends it on the chain, whatever wallet the profile holds", async (action) => {
      const sub = await makeSub();
      const answer = await act(sub.id, action);
      expect(answer.status).toBe(200);
      expect(answer.body.txHash).toMatch(/^0x/);
      expect(chain.subs.get(sub.onChainId!)!.status).toBe(3);
      expect(await read(sub.id)).toMatchObject({
        status: "cancelled",
        cancelRequestedAt: null,
        nextChargeDate: null,
        cancelledAt: expect.any(Date),
      });
      expect(await events(sub.id)).toMatchObject([
        { event: "subscription.cancelled", status: "cancelled", reason: "requested" },
      ]);
      const mails = await db
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.dedupeKey, `subscription-cancelled:${sub.id}`));
      expect(mails).toHaveLength(1);
    });

    it("also on one of the first contracts", async () => {
      const sub = await makeSub();
      chain.first = true;
      expect((await act(sub.id, "cancel")).status).toBe(200);
      expect(chain.subs.get(sub.onChainId!)!.status).toBe(3);
      expect((await read(sub.id)).status).toBe("cancelled");
    });

    it.each(["paused", "past_due"] as const)("also when it is %s", async (status) => {
      const sub = await makeSub({ status });
      expect((await act(sub.id, "cancel-gasless")).status).toBe(200);
      expect(chain.subs.get(sub.onChainId!)!.status).toBe(3);
    });

    it.each(["revert", "down"])("shows a failure as a failure: %s", async (problem) => {
      const sub = await makeSub();
      if (problem === "down") chain.node.down = true;
      else chain.cancels = "revert";
      const answer = await act(sub.id, "cancel-gasless");
      expect(answer).toMatchObject({ status: 502, body: { error: { code: "cancel_failed" } } });
      expect(JSON.stringify(answer.body)).not.toContain(chain.url);
      // Still running, but the keeper charges nothing more and finishes it.
      expect(await read(sub.id)).toMatchObject({ status: "active", cancelRequestedAt: expect.any(Date) });
      expect(await events(sub.id)).toEqual([]);

      chain.reset();
      expect((await act(sub.id, "cancel-gasless")).status).toBe(200);
      expect((await read(sub.id)).status).toBe("cancelled");
    });

    it("stops the merchant from charging while the daily limit is used up", async () => {
      const sub = await makeSub();
      chain.cancels = "limit";
      expect((await act(sub.id, "cancel-gasless")).status).toBe(502);
      expect(chain.subs.get(sub.onChainId!)!.status).toBe(2);
      expect(await read(sub.id)).toMatchObject({ cancelRequestedAt: expect.any(Date) });

      // Once is enough, and the cancel still goes through later.
      expect((await act(sub.id, "cancel-gasless")).status).toBe(502);
      expect(chain.sent).toBe(1);
      chain.cancels = "land";
      expect((await act(sub.id, "cancel-gasless")).status).toBe(200);
      expect((await read(sub.id)).status).toBe("cancelled");
    });

    it("leaves other teams their share of what the contract cancels in a day", async () => {
      const [first, second] = [await makeSub(), await makeSub()];
      await resetRateLimit(`relay-cancel:${team.id}`);
      for (let i = 0; i < 49; i++) await checkRateLimitAsync(`relay-cancel:${team.id}`, 50, DAY);
      chain.cancels = "limit";
      expect((await act(first.id, "cancel-gasless")).status).toBe(502);
      expect((await act(second.id, "cancel-gasless")).status).toBe(429);
      expect((await read(second.id)).cancelRequestedAt).toBeNull();
      // Asked before, so it is counted already. A customer always may.
      chain.cancels = "land";
      expect((await act(first.id, "cancel-gasless")).status).toBe(200);
      const { cancelNow } = await import("@/lib/subscription-actions");
      const owns = eq(subscriptions.customerId, second.customerId);
      expect((await cancelNow({ by: "customer", owns }, second.id)).ok).toBe(true);
      await resetRateLimit(`relay-cancel:${team.id}`);
    });

    it("accepts that somebody else has just cancelled it", async () => {
      const sub = await makeSub();
      chain.meanwhile = async () => {
        chain.subs.get(sub.onChainId!)!.status = 3;
      };
      expect(await act(sub.id, "cancel-gasless")).toEqual({ status: 200, body: { txHash: null } });
      expect((await read(sub.id)).status).toBe("cancelled");
    });

    it("ends gifts and trials without the chain", async () => {
      const gift = await makeSub({ isGift: true, onChainId: null });
      const trial = await makeSub({ status: "trialing", onChainId: null, trialEndsAt: inDays(3) });
      expect((await act(gift.id, "cancel-gasless")).status).toBe(200);
      expect((await act(trial.id, "cancel")).status).toBe(200);
      expect((await read(gift.id)).status).toBe("cancelled");
      expect((await read(trial.id)).status).toBe("cancelled");
      expect((await events(trial.id)).map((e) => e.event)).toEqual(["subscription.trial_cancelled"]);
      expect(chain.sent).toBe(0);
    });

    it("refuses one that has ended", async () => {
      const sub = await makeSub({ status: "cancelled" });
      expect((await act(sub.id, "cancel-gasless")).status).toBe(409);
      expect(chain.sent).toBe(0);
    });
  });

  it("does not cancel a trial whose first charge is on its way", async () => {
    const sub = await makeSub({
      status: "trialing",
      onChainId: null,
      trialConversionSubmittedAt: new Date(),
      pendingPermitSignature: signature(inDays(12)),
    });
    expect((await act(sub.id, "cancel-trial")).status).toBe(409);
    expect((await read(sub.id)).pendingPermitSignature).not.toBeNull();
  });

  it("schedules a cancellation and takes it back", async () => {
    const sub = await makeSub();
    expect((await act(sub.id, "cancel", { when: "period_end" })).body).toEqual({
      success: true,
      cancelAtPeriodEnd: true,
      cancelAt: sub.nextChargeDate!.toISOString(),
    });
    await act(sub.id, "cancel", { when: "period_end" });
    expect((await events(sub.id)).map((e) => e.event)).toEqual(["subscription.cancel_scheduled"]);
    expect((await act(sub.id, "resume-schedule")).status).toBe(200);
    expect((await act(sub.id, "resume-schedule")).status).toBe(409);
    expect((await read(sub.id)).cancelAtPeriodEnd).toBe(false);
  });

  it("only who scheduled the end may take it back", async () => {
    const actions = await import("@/lib/subscription-actions");
    const owns = eq(subscriptions.organizationId, team.id);
    const sub = await makeSub();
    await act(sub.id, "cancel", { when: "period_end" });
    expect((await actions.undoScheduledCancel({ by: "customer", owns }, sub.id)).ok).toBe(false);
    // The customer asks for it as well, and the shop cannot undo that.
    await actions.scheduleCancel({ by: "customer", owns }, sub.id);
    await act(sub.id, "cancel", { when: "period_end" });
    expect((await act(sub.id, "resume-schedule")).status).toBe(403);
    expect((await read(sub.id)).cancelAtPeriodEnd).toBe(true);

    const beingEnded = inDays(1);
    await db.update(subscriptions).set({ chargeLeaseUntil: beingEnded }).where(eq(subscriptions.id, sub.id));
    expect((await actions.undoScheduledCancel({ by: "customer", owns }, sub.id)).ok).toBe(false);
    await db
      .update(subscriptions)
      .set({ chargeLeaseUntil: null, cancelScheduledBy: null })
      .where(eq(subscriptions.id, sub.id));
    expect((await act(sub.id, "resume-schedule")).status).toBe(403);
    expect((await actions.undoScheduledCancel({ by: "customer", owns }, sub.id)).ok).toBe(true);
  });

  it("a pause and a scheduled end stop the merchant's wallet on the chain too", async () => {
    const paused = await makeSub();
    await act(paused.id, "pause");
    const ending = await makeSub();
    await act(ending.id, "cancel", { when: "period_end" });
    for (const sub of [paused, ending]) expect(chain.subs.get(sub.onChainId!)!.status).toBe(2);
    // The chain not answering does not undo the pause.
    const offline = await makeSub();
    chain.node.down = true;
    expect((await act(offline.id, "pause")).status).toBe(200);
  });

  it("a paused subscription stands in the way of a second one and of another free trial", async () => {
    const { checkExistingSubscription } = await import("@/app/api/checkout/[id]/relay/dedup");
    const sub = await makeSub({ status: "paused", productId: (await makeProduct(team, { type: "subscription" })).id });
    for (const intent of ["subscription", "trial"] as const) {
      const found = await checkExistingSubscription({
        organizationId: team.id,
        livemode: team.livemode,
        productId: sub.productId,
        buyerWallet: sub.subscriberAddress as `0x${string}`,
        customerIdentifier: null,
        buyerEmail: null,
        intent,
      });
      expect(found.exists, intent).toBe(true);
    }
  });

  it("subscribing again starts from a normal checkout, and never from a replaced one", async () => {
    const { loadPortal } = await import("@/app/portal/[customerId]/load-portal");
    const first = await makeSub({ status: "cancelled" });
    const second = await makeSub({
      status: "cancelled",
      customerId: first.customerId,
      replacesSubscriptionId: first.id,
    });
    const checkout = async (sub: Sub, replacesSubscriptionId: string | null) => {
      const [made] = await db
        .insert(checkoutSessions)
        .values({
          organizationId: team.id,
          livemode: team.livemode,
          productId,
          subscriptionId: sub.id,
          replacesSubscriptionId,
          merchantWallet: hex(20),
          amount: 10n,
          type: "subscription",
          status: "completed",
          expiresAt: inDays(1),
        })
        .returning();
      return made.id;
    };
    const normal = await checkout(first, null);
    await checkout(second, first.id);
    const [customer] = await db.select().from(customers).where(eq(customers.id, first.customerId));
    const shown = (await loadPortal(customer)).subscriptions;
    const startOf = (id: string) => shown.find((s) => s.id === id)!.checkoutId;
    expect(startOf(first.id)).toBeNull();
    expect(startOf(second.id)).toBe(normal);
  });

  it("a pause moves the next charge and the end of the period alike", async () => {
    const sub = await makeSub();
    expect((await act(sub.id, "pause")).status).toBe(200);
    expect((await act(sub.id, "pause")).status).toBe(409);
    await db
      .update(subscriptions)
      .set({ pausedAt: inDays(-4) })
      .where(eq(subscriptions.id, sub.id));
    expect((await act(sub.id, "resume")).status).toBe(200);
    const after = await read(sub.id);
    expect(Math.round((after.nextChargeDate!.getTime() - sub.nextChargeDate!.getTime()) / DAY)).toBe(4);
    expect(after.currentPeriodEnd).toEqual(after.nextChargeDate);
    expect((await events(sub.id)).map((e) => e.event).sort()).toEqual([
      "subscription.paused",
      "subscription.resumed",
    ]);
  });

  it("two clicks at the same time pause once", async () => {
    const sub = await makeSub();
    const answers = await Promise.all([act(sub.id, "pause"), act(sub.id, "pause"), act(sub.id, "pause")]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
  });

  describe("a free period", () => {
    it("moves our date one period past the chain's", async () => {
      const sub = await makeSub();
      const answer = await act(sub.id, "comp-charge");
      expect(answer.body).toMatchObject({
        success: true,
        nextChargeDate: new Date(sub.nextChargeDate!.getTime() + MONTH).toISOString(),
      });
      const [payment] = await db.select().from(payments).where(eq(payments.id, answer.body.paymentId));
      expect(payment.amount).toBe(0);
    });

    it("forgives an overdue payment completely", async () => {
      const sub = await makeSub({
        status: "past_due",
        nextChargeDate: inDays(-2),
        pastDueSince: inDays(-2),
        chargeFailureCount: 3,
        lastChargeError: "insufficient_funds",
      });
      expect((await act(sub.id, "comp-charge")).status).toBe(200);
      expect(await read(sub.id)).toMatchObject({
        status: "active",
        pastDueSince: null,
        chargeFailureCount: 0,
        nextChargeDate: new Date(sub.nextChargeDate!.getTime() + MONTH),
      });
    });

    it("is refused when the contract has given up, or a charge is on its way", async () => {
      const failed = await makeSub({ status: "past_due" });
      chain.subs.get(failed.onChainId!)!.status = 2;
      chain.node.version = "1";
      expect((await act(failed.id, "comp-charge")).status).toBe(409);
      // Newer contracts are charged again by the keeper.
      const held = await makeSub({ status: "past_due" });
      chain.subs.get(held.onChainId!)!.status = 2;
      chain.node.version = "2";
      expect((await act(held.id, "comp-charge")).status).toBe(200);
      const busy = await makeSub({ lastChargeTxHash: hex(32) });
      expect((await act(busy.id, "comp-charge")).status).toBe(409);
      const free = await db
        .select()
        .from(payments)
        .where(and(eq(payments.customerId, busy.customerId), eq(payments.amount, 0)));
      expect(free).toEqual([]);
    });
  });

  it("moves the next charge only to a date the contract accepts", async () => {
    const sub = await makeSub();
    const move = (days: number) =>
      act(sub.id, "reschedule", { nextChargeDate: inDays(days).toISOString() });
    expect((await move(5)).body.error.code).toBe("date_out_of_range");
    expect((await move(45)).body.error.code).toBe("date_out_of_range");
    expect((await move(20)).status).toBe(200);
    // Back, but not before the chain's own date.
    expect((await move(12)).status).toBe(200);
    expect((await move(9)).status).toBe(409);
    chain.node.down = true;
    expect((await move(11)).status).toBe(503);
    expect((await read(sub.id)).nextChargeDate).toEqual(inDays(12));
  });

  it("a trial cannot outlive the customer's signature", async () => {
    const sub = await makeSub({
      status: "trialing",
      onChainId: null,
      trialEndsAt: inDays(2),
      pendingPermitSignature: signature(inDays(14)),
    });
    expect((await act(sub.id, "extend-trial", { days: 30 })).body.error.code).toBe("date_out_of_range");
    expect((await act(sub.id, "extend-trial", { days: 5 })).status).toBe(200);
    expect((await read(sub.id)).trialEndsAt).toEqual(inDays(7));

    const late = await makeSub({
      status: "trial_conversion_failed",
      onChainId: null,
      pendingPermitSignature: signature(inDays(-1)),
    });
    expect((await act(late.id, "retry-trial")).body.error.code).toBe("missing_signature");

    // Its replacement is being paid.
    const held = await makeSub({
      status: "trial_conversion_failed",
      onChainId: null,
      chargeLeaseUntil: inDays(1),
      pendingPermitSignature: signature(inDays(14)),
    });
    expect((await act(held.id, "extend-trial", { days: 1 })).status).toBe(409);
  });

  it("lists those of one customer, by the merchant's id or ours", async () => {
    const { GET } = await import("@/app/api/subscriptions/route");
    const sub = await makeSub();
    const [customer] = await db.select().from(customers).where(eq(customers.id, sub.customerId));
    for (const id of [customer.id, customer.customerId]) {
      const answer = await call(GET, { key: team.key, path: `/x?customerId=${id}` });
      expect(await answer.json()).toMatchObject([{ id: sub.id }]);
    }
  });

  it("never shows a stored signature, and does not find another team's rows", async () => {
    const sub = await makeSub({ amount: 5n, pendingPermitSignature: signature(inDays(1)) });
    const { GET, PATCH } = await import("@/app/api/subscriptions/[id]/route");
    const patched = await call(PATCH, {
      key: team.key,
      method: "PATCH",
      body: { metadata: { plan: "pro" } },
      params: { id: sub.id },
    });
    expect(patched.status).toBe(200);
    expect(await patched.text()).not.toContain("ermitSignature");
    const other = await makeTeam();
    expect((await call(GET, { key: other.key, params: { id: sub.id } })).status).toBe(404);
    expect((await act(sub.id, "cancel-gasless", undefined, other.key)).status).toBe(404);
    expect((await read(sub.id)).cancelRequestedAt).toBeNull();
  });
});
