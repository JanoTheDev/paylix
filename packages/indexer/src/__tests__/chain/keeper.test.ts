import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canRun, DAY, MONTH, PRICE, startLab, type Lab } from "./lab";

const mails: Array<{ kind: string; subscriptionId: string }> = [];
vi.mock("../../invoices/send-email", () => ({ sendInvoiceEmail: async () => {} }));
vi.mock("../../emails/send-subscription-email", () => ({
  sendSubscriptionEmail: async (mail: (typeof mails)[number]) => {
    mails.push(mail);
  },
}));

describe.skipIf(!canRun)("renewals on a real chain", () => {
  let lab: Lab;
  let keeper: typeof import("../../keeper");

  beforeAll(async () => {
    lab = await startLab();
    keeper = await import("../../keeper");
  });
  afterAll(() => lab?.stop());
  beforeEach(async () => {
    mails.length = 0;
    vi.restoreAllMocks();
    lab.gateway.lies = false;
    // Nothing of an earlier test may be due in this one.
    await lab.db.update(lab.schema.subscriptions).set({ isGift: true, giftExpiresAt: new Date("9000-01-01") });
  });

  const charged = async (sub: { onChainId: string | null }) =>
    (await lab.onChain(sub.onChainId as string)).charged;
  /** Lets every lease run out. */
  const later = (seconds = 11 * 60) => lab.travel(seconds);

  it("charges once per period and never moves a date itself", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    for (let period = 1; period <= 3; period++) {
      await lab.travel(MONTH);
      const due = (await lab.reload(sub.id)).nextChargeDate;
      await keeper.runKeeper();
      await keeper.runKeeper();
      expect(await charged(sub)).toBe(1 + period);
      expect((await lab.reload(sub.id)).nextChargeDate).toEqual(due);
      await lab.listen();
      await keeper.runKeeper();
      expect(await charged(sub)).toBe(1 + period);
    }
  });

  it("does not charge again while the listener is behind, however long", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    // Three periods missed: version 1 would take the next one right away.
    await lab.travel(3 * MONTH + DAY);
    await keeper.runKeeper();
    for (let i = 0; i < 4; i++) {
      await later();
      await keeper.runKeeper();
    }
    expect(await charged(sub)).toBe(2);
    await lab.listen();
    await later();
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  it("takes a crash between lease and send as a delay", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.change(sub.id, { chargeLeaseUntil: new Date(Date.now() + 5 * 60_000) });
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(1);
    await later();
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  it("takes a crash after the hash was stored, before the send, as a delay", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.change(sub.id, { lastChargeTxHash: lab.randomHash(), lastChargeAttemptAt: new Date() });
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  it("replaces a stuck charge under the same nonce", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.chain.setAutomine(false);
    try {
      await keeper.runKeeper();
      const first = (await lab.reload(sub.id)).lastChargeTxHash as `0x${string}`;
      const { nonce } = await lab.chain.getTransaction({ hash: first });
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await keeper.runKeeper();
      const second = (await lab.reload(sub.id)).lastChargeTxHash as `0x${string}`;
      expect(second).not.toBe(first);
      expect((await lab.chain.getTransaction({ hash: second })).nonce).toBe(nonce);
    } finally {
      await lab.chain.setAutomine(true);
      await lab.travel(1);
    }
    expect(await charged(sub)).toBe(2);
  });

  it("two keepers at once charge once", async () => {
    const rows = [];
    for (let i = 0; i < 3; i++) rows.push(await lab.subscribe(await lab.makeBuyer()));
    await lab.travel(MONTH);
    await Promise.all([keeper.runKeeper(), keeper.runKeeper()]);
    for (const row of rows) expect(await charged(row)).toBe(2);
  });

  it("tells everybody at once when the wallet is empty, and keeps the chain active", async () => {
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer);
    await lab.drainWallet(buyer);
    await lab.travel(MONTH);
    await keeper.runKeeper();
    await keeper.runKeeper();
    expect(await lab.reload(sub.id)).toMatchObject({
      status: "past_due",
      chargeFailureCount: 1,
      lastChargeError: "insufficient_funds",
      pastDueSince: expect.any(Date),
    });
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("active");
    expect(await lab.events(sub.id)).toMatchObject([
      { event: "subscription.past_due", data: { reason: "insufficient_funds", customerId: expect.stringMatching(/^cust_/) } },
    ]);
    expect(mails).toEqual([{ kind: "past-due-reminder", subscriptionId: sub.id }]);

    // Refilled: nothing before the first retry, paid with it.
    await lab.token("mint", [buyer.address, 5n * PRICE]);
    await lab.travel(DAY - 3600);
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(1);
    await lab.travel(3600);
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
    await lab.listen();
    expect((await lab.reload(sub.id)).status).toBe("active");
  });

  it("retries after 24, 72 and 168 hours, then cancels on the chain too", async () => {
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer);
    await lab.drainWallet(buyer);
    await lab.travel(MONTH);
    const counts: number[] = [];
    for (const hours of [0, 24, 72, 168]) {
      await lab.travel(hours * 3600);
      await keeper.runKeeper();
      counts.push((await lab.reload(sub.id)).chargeFailureCount);
      if (hours < 168) {
        await keeper.sweepLongPastDue();
        expect((await lab.onChain(sub.onChainId as string)).status).toBe("active");
      }
    }
    expect(counts).toEqual([1, 2, 3, 4]);
    await keeper.sweepLongPastDue();
    await keeper.sweepLongPastDue();
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("cancelled");
    expect(await lab.reload(sub.id)).toMatchObject({ status: "cancelled", cancelledAt: expect.any(Date), nextChargeDate: null });
    expect((await lab.events(sub.id)).map((e) => [e.event, e.data.reason])).toEqual([
      ["subscription.past_due", "insufficient_funds"],
      ["subscription.cancelled", "past_due_dunning"],
    ]);
  });

  it("sees a withdrawn approval", async () => {
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer);
    await lab.token("approve", [lab.managerAddress, 0n], buyer);
    await lab.travel(MONTH);
    await keeper.runKeeper();
    expect((await lab.reload(sub.id)).lastChargeError).toBe("allowance_too_low");
  });

  it("asks a backup wallet, and sees an approval withdrawn from Permit2", async () => {
    const reads = await import("../../chain-subscription");
    const route = reads.getRoutes()[0];
    const buyer = await lab.makeBuyer();
    const backup = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer);
    const id = BigInt(sub.onChainId as string);
    const ask = async () => reads.whyCannotPay(route, id, await reads.readSubscription(route, id));
    // The contract is asked for real, only these three answers of it are made up.
    const real = route.client.readContract;
    const answers: Record<string, unknown> = {};
    vi.spyOn(route.client, "readContract").mockImplementation((async (args: { functionName: string; args?: unknown[] }) =>
      args.functionName in answers && args.args?.length !== 3
        ? answers[args.functionName]
        : args.functionName === "allowance" && args.args?.length === 3
          ? answers.permit2
          : real(args as never)) as never);

    await lab.drainWallet(buyer);
    expect(await ask()).toBe("insufficient_funds");
    answers.getSubscriptionBackups = [backup.address];
    answers.backupPayerMaxAmount = PRICE;
    expect(await ask()).toBe("insufficient_funds");
    await lab.token("approve", [lab.managerAddress, PRICE], backup);
    expect(await ask()).toBeNull();
    answers.backupPayerMaxAmount = PRICE - 1n;
    expect(await ask()).toBe("insufficient_funds");

    // Through Permit2 the backup does not count, and both approvals must stand.
    answers.isPermit2Subscription = true;
    answers.permit2 = [PRICE, Math.floor(Date.now() / 1000) + DAY, 0];
    await lab.token("mint", [buyer.address, PRICE]);
    expect(await ask()).toBe("allowance_too_low");
    await lab.token("approve", ["0x000000000022D473030F116dDEE9F6B43aC78BA3", PRICE], buyer);
    expect(await ask()).toBeNull();
    answers.permit2 = [PRICE, Math.floor(Date.now() / 1000) - 1, 0];
    expect(await ask()).toBe("allowance_too_low");
  });

  it("our own faults never count against the customer and leave no address behind", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.send("pause", []);
    await keeper.runKeeper();
    expect(await lab.reload(sub.id)).toMatchObject({
      status: "active",
      chargeFailureCount: 0,
      lastChargeError: "operator_error",
    });
    await lab.send("unpause", []);
    const gas = await lab.chain.getBalance({ address: lab.keeper });
    await lab.chain.setBalance({ address: lab.keeper, value: 0n });
    await later();
    await keeper.runKeeper();
    expect(await lab.reload(sub.id)).toMatchObject({ status: "active", chargeFailureCount: 0, lastChargeTxHash: null });
    await lab.chain.setBalance({ address: lab.keeper, value: gas });
    await later();
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  it("ends a subscription at the end of its period on the chain, without charging", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { cancelAtPeriodEnd: true });
    await keeper.sweepLongPastDue();
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("active");
    await lab.travel(MONTH);
    await keeper.runKeeper();
    await keeper.sweepLongPastDue();
    const chain = await lab.onChain(sub.onChainId as string);
    expect(chain).toMatchObject({ status: "cancelled", charged: 1 });
    expect((await lab.events(sub.id)).map((e) => e.data.reason)).toEqual(["scheduled"]);
    expect(mails).toEqual([{ kind: "subscription-cancelled", subscriptionId: sub.id }]);
  });

  it("does not end a period that was paid a moment ago", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await keeper.runKeeper();
    // Cancelled while the listener has not recorded the payment yet.
    await lab.change(sub.id, { cancelAtPeriodEnd: true, chargeLeaseUntil: null });
    await keeper.sweepLongPastDue();
    expect(await lab.onChain(sub.onChainId as string)).toMatchObject({ status: "active", charged: 2 });
    await lab.listen();
    await keeper.sweepLongPastDue();
    expect((await lab.reload(sub.id)).status).toBe("active");
    await lab.travel(MONTH);
    await keeper.sweepLongPastDue();
    expect(await lab.onChain(sub.onChainId as string)).toMatchObject({ status: "cancelled", charged: 2 });
  });

  it("finishes a cancel that somebody else began, also for a row that is closed already", async () => {
    const open = await lab.subscribe(await lab.makeBuyer(), { cancelRequestedAt: new Date() });
    const closed = await lab.subscribe(await lab.makeBuyer(), {
      status: "cancelled",
      cancelRequestedAt: new Date(),
      cancelledAt: new Date(),
    });
    await lab.travel(MONTH);
    await keeper.runKeeper();
    await keeper.sweepLongPastDue();
    expect(await lab.onChain(open.onChainId as string)).toMatchObject({ status: "cancelled", charged: 1 });
    expect(await lab.onChain(closed.onChainId as string)).toMatchObject({ status: "cancelled", charged: 1 });
    expect(await lab.events(open.id)).toHaveLength(1);
    expect(await lab.events(closed.id)).toHaveLength(0);
  });

  it("ends a replaced subscription at once when the new one is on the chain", async () => {
    const asked = { status: "past_due" as const, cancelRequestedAt: new Date() };
    const replaced = await lab.subscribe(await lab.makeBuyer(), asked);
    const waiting = await lab.subscribe(await lab.makeBuyer(), asked);
    await lab.subscribe(await lab.makeBuyer(), { replacesSubscriptionId: replaced.id });
    // A change of plan whose new trial is not on the chain: the web request cancels.
    await lab.insert({ status: "trialing", replacesSubscriptionId: waiting.id });
    await keeper.sweepLongPastDue();
    expect((await lab.onChain(replaced.onChainId as string)).status).toBe("cancelled");
    expect((await lab.reload(replaced.id)).status).toBe("cancelled");
    // Who has just paid for the new one has not cancelled anything.
    expect((await lab.events(replaced.id)).map((e) => e.data.reason)).toEqual(["replaced"]);
    expect(mails).toEqual([]);
    expect((await lab.onChain(waiting.onChainId as string)).status).toBe("active");
    expect((await lab.reload(waiting.id)).status).toBe("past_due");
  });

  it("does not send when the customer cancels after the checks", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    const chainReads = await import("../../chain-subscription");
    const lastCheck = vi.spyOn(chainReads, "whyCannotPay").mockImplementation(async () => {
      await lab.change(sub.id, { cancelRequestedAt: new Date() });
      return null;
    });
    await keeper.runKeeper();
    expect(lastCheck).toHaveBeenCalled();
    expect(await charged(sub)).toBe(1);
    expect((await lab.reload(sub.id)).lastChargeTxHash).toBeNull();
  });

  it("leaves paused rows, gifts and other contracts alone, and ends gifts", async () => {
    const paused = await lab.subscribe(await lab.makeBuyer(), { status: "paused" });
    const foreign = await lab.insert({
      status: "active",
      onChainId: "0",
      contractAddress: "0x00000000000000000000000000000000000000aa",
      nextChargeDate: new Date(0),
    });
    const gift = await lab.insert({ status: "active", isGift: true, giftExpiresAt: new Date(Date.now() - 1000) });
    await lab.travel(MONTH);
    await keeper.runKeeper();
    expect(await charged(paused)).toBe(1);
    expect(await lab.reload(foreign.id)).toMatchObject({ chargeLeaseUntil: null, nextChargeDate: new Date(0) });
    expect((await lab.reload(gift.id)).status).toBe("cancelled");
    expect((await lab.events(gift.id)).map((e) => e.data.reason)).toEqual(["gift_expired"]);
  });

  it("charges a day's worth side by side", async () => {
    const rows = [];
    for (let i = 0; i < 25; i++) rows.push(await lab.subscribe(await lab.makeBuyer()));
    await lab.travel(MONTH);
    const chainReads = await import("../../chain-subscription");
    const look = chainReads.whyCannotPay;
    let now = 0;
    let most = 0;
    vi.spyOn(chainReads, "whyCannotPay").mockImplementation(async (...args) => {
      most = Math.max(most, ++now);
      return look(...args).finally(() => now--);
    });
    await keeper.runKeeper();
    for (const row of rows) expect(await charged(row)).toBe(2);
    expect(most).toBeGreaterThan(5);
  });

  it("keeps a cancel for tomorrow when the contract's daily limit is reached", async () => {
    if (!lab.isV2) return;
    const { repairSubscriptions: repair } = await import("../../repair-subscriptions");
    const alerts = vi.spyOn(await import("../../operator-alert"), "alertOperator").mockResolvedValue(undefined);
    const sub = await lab.subscribe(await lab.makeBuyer(), { cancelRequestedAt: new Date(0) });
    await lab.send("setRelayerCancelLimit", [0n]);
    await keeper.sweepLongPastDue();
    await later();
    await keeper.sweepLongPastDue();
    expect((await lab.reload(sub.id)).cancelRequestedAt).not.toBeNull();
    expect(alerts).toHaveBeenCalledTimes(1);
    // Meanwhile the merchant cannot charge a customer who asked to leave.
    await lab.travel(MONTH);
    const tried = await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.merchant);
    expect(tried.status).toBe("reverted");
    expect(await lab.onChain(sub.onChainId as string)).toMatchObject({ status: "past_due", charged: 1 });
    await repair({ apply: true });
    expect(await lab.reload(sub.id)).toMatchObject({ status: "active" });
    await lab.send("setRelayerCancelLimit", [100n]);
    await later();
    await keeper.sweepLongPastDue();
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("cancelled");
  });

  it("looks at a retry that got lost when its lease ends, not a week later", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.change(sub.id, {
      status: "past_due",
      chargeFailureCount: 2,
      lastChargeError: "insufficient_funds",
      pastDueSince: new Date(),
      lastChargeAttemptAt: new Date(Date.now() - 73 * 3600_000),
    });
    await lab.chain.setAutomine(false);
    try {
      await keeper.runKeeper();
      const hash = (await lab.reload(sub.id)).lastChargeTxHash as `0x${string}`;
      await lab.chain.dropTransaction({ hash });
    } finally {
      await lab.chain.setAutomine(true);
    }
    await later();
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  it("leaves no hash behind when a charge took no money", async () => {
    const buyer = await lab.makeBuyer();
    const empty = await lab.subscribe(buyer);
    await lab.drainWallet(buyer);
    await lab.travel(MONTH);
    const chainReads = await import("../../chain-subscription");
    // The money left between our look and the block.
    vi.spyOn(chainReads, "whyCannotPay").mockResolvedValueOnce(null);
    await keeper.runKeeper();
    expect(await lab.reload(empty.id)).toMatchObject({ status: "past_due", lastChargeTxHash: null });

    // The merchant's wallet was a moment faster and ours is gone.
    const taken = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    await lab.send("chargeSubscription", [BigInt(taken.onChainId as string)], lab.merchant);
    await lab.change(taken.id, { lastChargeTxHash: lab.randomHash(), lastChargeAttemptAt: new Date() });
    await lab.listen();
    await keeper.runKeeper();
    expect((await lab.reload(taken.id)).lastChargeTxHash).toBeNull();
    expect(await charged(taken)).toBe(2);
  });

  it("keeps the hash when the RPC answers with an error of its own", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    // Old contracts would take the next missed period right away.
    await lab.travel(3 * MONTH + DAY);
    await lab.chain.setAutomine(false);
    try {
      lab.gateway.lies = true;
      await keeper.runKeeper();
      lab.gateway.lies = false;
      expect((await lab.reload(sub.id)).lastChargeTxHash).not.toBeNull();
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await keeper.runKeeper();
    } finally {
      await lab.chain.setAutomine(true);
      await lab.travel(1);
    }
    expect(await charged(sub)).toBe(2);
  });

  it("does not cut off a period that the merchant's wallet collected", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { cancelAtPeriodEnd: true });
    await lab.travel(MONTH);
    await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.merchant);
    await keeper.sweepLongPastDue();
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("active");
  });

  it("pushes a stuck cancel out under its nonce, with a higher fee", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { cancelRequestedAt: new Date(0) });
    const pending = () => lab.chain.getTransactionCount({ address: lab.relayer, blockTag: "pending" });
    const sent = async () => {
      const block = await lab.chain.getBlock({ blockTag: "pending", includeTransactions: true });
      return block.transactions.filter((tx) => tx.from.toLowerCase() === lab.relayer.toLowerCase());
    };
    const before = await pending();
    await lab.chain.setAutomine(false);
    try {
      await keeper.sweepLongPastDue();
      const [first] = await sent();
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await keeper.sweepLongPastDue();
      const [second, ...more] = await sent();
      expect(more).toEqual([]);
      expect(second.nonce).toBe(first.nonce);
      expect(second.maxFeePerGas).toBeGreaterThan(first.maxFeePerGas as bigint);
      expect((await pending()) - before).toBe(1);
    } finally {
      await lab.chain.setAutomine(true);
      await lab.travel(1);
    }
    await later(30 * 60);
    await keeper.sweepLongPastDue();
    expect((await lab.reload(sub.id)).status).toBe("cancelled");
  });

  it("does not use the nonce of another wallet's stuck charge", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(MONTH);
    const other = await lab.makeBuyer();
    await lab.chain.setNonce({ address: other.address, nonce: 57 });
    await lab.chain.setAutomine(false);
    try {
      const hash = await lab.token("transfer", [other.address, 1n], other);
      await lab.change(sub.id, { lastChargeTxHash: hash, lastChargeAttemptAt: new Date() });
      await keeper.runKeeper();
    } finally {
      await lab.chain.setAutomine(true);
      await lab.travel(1);
    }
    expect(await charged(sub)).toBe(2);
  });

  it("tells the cancel limit of every contract", async () => {
    if (!lab.isV2) return;
    const alerts = vi.spyOn(await import("../../operator-alert"), "alertOperator").mockResolvedValue(undefined);
    const chainReads = await import("../../chain-subscription");
    const [route] = chainReads.getRoutes();
    const live = { ...route, deployment: { ...route.deployment, networkKey: "base" as const } };
    vi.spyOn(chainReads, "getRoutes").mockReturnValue([route, live]);
    await lab.travel(DAY);
    const asked = { cancelRequestedAt: new Date(0) };
    await lab.subscribe(await lab.makeBuyer(), asked);
    await lab.subscribe(await lab.makeBuyer(), { ...asked, networkKey: "base" });
    await lab.send("setRelayerCancelLimit", [0n]);
    try {
      await keeper.sweepLongPastDue();
      expect(alerts.mock.calls.map(([, data]) => data.networkKey).sort()).toEqual(["base", "base-sepolia"]);
    } finally {
      await lab.send("setRelayerCancelLimit", [100n]);
    }
  });

  // An old contract that lags behind lets every missed period be taken at once.
  it("does not send a lost charge again when the merchant collected the period", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(2 * MONTH + DAY);
    await lab.change(sub.id, { lastChargeTxHash: lab.randomHash(), lastChargeAttemptAt: new Date() });
    await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.merchant);
    await lab.listen();
    await later();
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
    // After a day the lost one is given up, and still nothing is charged.
    await lab.travel(DAY);
    await keeper.runKeeper();
    expect(await lab.reload(sub.id)).toMatchObject({ status: "active", lastChargeTxHash: null });
    expect(await charged(sub)).toBe(2);
  });

  it("does not send when the merchant's charge is read after the checks", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    await lab.travel(2 * MONTH + DAY);
    await lab.change(sub.id, {
      lastChargeTxHash: lab.randomHash(),
      lastChargeAttemptAt: new Date(Date.now() - 2 * DAY * 1000),
    });
    const chainReads = await import("../../chain-subscription");
    vi.spyOn(chainReads, "whyCannotPay").mockImplementationOnce(async () => {
      await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.merchant);
      await lab.listen();
      return null;
    });
    await keeper.runKeeper();
    expect(await charged(sub)).toBe(2);
  });

  // Last: it loads the modules anew.
  it("stops with a clear message when its key may not charge", async () => {
    vi.resetModules();
    const right = process.env.KEEPER_PRIVATE_KEY;
    process.env.KEEPER_PRIVATE_KEY = "ab".repeat(32);
    try {
      const stranger = await import("../../keeper");
      const sub = await lab.subscribe(await lab.makeBuyer());
      await lab.travel(MONTH);
      const before = await lab.reload(sub.id);
      await stranger.runKeeper();
      expect(await lab.reload(sub.id)).toEqual(before);
      expect(await charged(sub)).toBe(1);
      expect(Object.values(stranger.getKeeperProblems())[0]).toContain("does not let charge");
    } finally {
      process.env.KEEPER_PRIVATE_KEY = right;
      vi.resetModules();
    }
  });
});
