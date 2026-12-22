import { unmatchedEvents } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  db,
  event,
  HAS_DB,
  hex,
  keptEvent,
  makeSession,
  makeSubscription,
  makeTeam,
  MANAGER,
  paymentFor,
  reloadSession,
  state,
  USDC,
  VAULT,
} from "./setup-db";
import { applyOrKeep, MAX_UNMATCHED_ATTEMPTS, retryDelayMs, retryUnmatchedEvents } from "../unmatched";

const due = (txHash: string, values = {}) =>
  db
    .update(unmatchedEvents)
    .set({ nextAttemptAt: new Date(0), ...values })
    .where(eq(unmatchedEvents.txHash, txHash));

it("waits longer each time and gives up after about a week", () => {
  expect([1, 2, 3].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000]);
  const total = Array.from({ length: MAX_UNMATCHED_ATTEMPTS }, (_, i) => retryDelayMs(i + 1));
  const days = total.reduce((a, b) => a + b, 0) / 86_400_000;
  expect(days).toBeGreaterThan(5);
  expect(days).toBeLessThan(10);
});

describe.skipIf(!HAS_DB)("events without an order", () => {
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    await db.delete(unmatchedEvents);
    state.alerts.length = 0;
  });

  it("keeps money with the wrong amount, tells the operator once and names the team", async () => {
    const team = await makeTeam();
    const session = await makeSession(team);
    const paid = paymentFor(session, { amount: 1n });
    await applyOrKeep(paid);
    await applyOrKeep(paid);
    expect(await keptEvent(paid.txHash)).toMatchObject({
      status: "pending",
      organizationId: team.id,
      networkKey: "base-sepolia",
      reason: expect.stringContaining("Paid 1 base units"),
    });

    await due(paid.txHash);
    await retryUnmatchedEvents();
    await retryUnmatchedEvents();
    expect((await keptEvent(paid.txHash)).status).toBe("abandoned");
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts[0]).toMatchObject({
      event: "system.unmatched_event_abandoned",
      data: { count: 1 },
    });
  });

  it("applies a kept event once its order is there", async () => {
    const team = await makeTeam();
    const session = await makeSession(team);
    const [late, waiting] = [await makeSession(team), paymentFor(session)];
    const { checkoutSessions } = await import("@paylix/db/schema");
    await db.delete(checkoutSessions).where(eq(checkoutSessions.id, session.id));
    await applyOrKeep(waiting);
    expect((await keptEvent(waiting.txHash)).reason).toContain("No checkout");

    await makeSession(team, { id: session.id, customerIdHash: session.customerIdHash });
    await due(waiting.txHash);
    await retryUnmatchedEvents();
    expect(await keptEvent(waiting.txHash)).toBeUndefined();
    expect((await reloadSession(session.id)).status).toBe("completed");
    expect((await reloadSession(late.id)).status).toBe("viewed");
  });

  it("gives up after the last try and leaves the row to look at", async () => {
    const lost = paymentFor({ id: "gone", merchantWallet: hex(20), amount: 5n });
    await applyOrKeep(lost);
    await due(lost.txHash, { attempts: MAX_UNMATCHED_ATTEMPTS - 1 });
    await retryUnmatchedEvents();
    expect(await keptEvent(lost.txHash)).toMatchObject({
      status: "abandoned",
      attempts: MAX_UNMATCHED_ATTEMPTS,
    });
    expect(state.alerts).toHaveLength(1);
  });

  it("lets only one of two sweeps take an event", async () => {
    const lost = paymentFor({ id: "gone", merchantWallet: hex(20), amount: 5n });
    await applyOrKeep(lost);
    await due(lost.txHash);
    await Promise.all([retryUnmatchedEvents(), retryUnmatchedEvents()]);
    expect((await keptEvent(lost.txHash)).attempts).toBe(1);
  });

  it("replays rows written by the version before", async () => {
    const team = await makeTeam();
    const session = await makeSession(team);
    const { args, txHash } = paymentFor(session);
    await db.insert(unmatchedEvents).values({
      eventType: "PaymentReceived",
      txHash,
      blockNumber: 12,
      logIndex: 1,
      livemode: false,
      nextAttemptAt: new Date(0),
      payload: {
        ...JSON.parse(JSON.stringify(args, (_k, v) => (typeof v === "bigint" ? `${v}` : v))),
        _ctx: {
          networkKey: "base-sepolia",
          livemode: false,
          paymentVault: VAULT,
          subscriptionManager: MANAGER,
        },
      },
    });
    await retryUnmatchedEvents();
    expect((await reloadSession(session.id)).status).toBe("completed");
  });

  it("keeps the event when the database or the RPC fails, without the RPC address", async () => {
    const team = await makeTeam();
    const sub = await makeSubscription(team);
    state.chain = { error: new Error("fetch failed: https://rpc.example.com/v2/secret-key") };
    const paid = event("SubscriptionPaymentReceived", {
      subscriptionId: BigInt(sub.onChainId!),
      subscriber: sub.subscriberAddress,
      merchant: team.wallet,
      token: USDC,
      amount: 10_000_000n,
      fee: 0n,
      timestamp: 1_700_000_000n,
    });
    await applyOrKeep(paid);
    const kept = await keptEvent(paid.txHash);
    expect(kept.reason).toBe("fetch failed: [address]");
    expect(kept.status).toBe("pending");
  });

  it.each([
    ["an unknown type", { eventType: "SomethingElse", payload: { _ctx: { contract: VAULT } } }],
    ["no context", { eventType: "PaymentReceived", payload: {} }],
  ])("gives up on a row with %s, and keeps it", async (_name, values) => {
    const txHash = hex(32);
    await db
      .insert(unmatchedEvents)
      .values({ txHash, livemode: false, nextAttemptAt: new Date(0), ...values });
    await retryUnmatchedEvents();
    expect(await keptEvent(txHash)).toMatchObject({ status: "abandoned" });
  });
});
