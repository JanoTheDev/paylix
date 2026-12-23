import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canRun, DAY, MONTH, PRICE, startLab, type Lab } from "./lab";

const mails: Array<{ kind: string; subscriptionId: string; reason?: string }> = [];
vi.mock("../../invoices/send-email", () => ({ sendInvoiceEmail: async () => {} }));
vi.mock("../../emails/send-subscription-email", () => ({ sendSubscriptionEmail: async () => {} }));
vi.mock("../../emails/send-trial-email", () => ({
  sendTrialEmail: async (mail: (typeof mails)[number]) => {
    mails.push(mail);
  },
}));

describe.skipIf(!canRun)("trials on a real chain", () => {
  let lab: Lab;
  let trials: typeof import("../../trial-converter");

  beforeAll(async () => {
    lab = await startLab();
    trials = await import("../../trial-converter");
  });
  afterAll(() => lab?.stop());
  beforeEach(async () => {
    mails.length = 0;
    vi.restoreAllMocks();
    lab.gateway.lies = false;
    lab.gateway.gas = null;
    await lab.db.update(lab.schema.subscriptions).set({ status: "expired" });
  });

  const tick = () => trials.runTrialConverterTick();
  const created = () => lab.read<bigint>("nextSubscriptionId");
  /** The chain's side of the subscription made last. */
  const newest = async () => lab.onChain((await created()) - 1n);

  it("takes the first payment once when a 14 day trial is over", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 14 });
    const before = await created();
    await lab.travel(14 * DAY - 60);
    await tick();
    expect(await created()).toBe(before);
    await lab.travel(60);
    await Promise.all([tick(), tick()]);
    await lab.travel(10 * 60);
    await tick();
    expect(await created()).toBe(before + 1n);
    expect(await newest()).toMatchObject({ status: "active", total: PRICE });
    // The row waits for the listener, with the transaction it is waiting for.
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trialing",
      trialConversionTxHash: expect.stringMatching(/^0x/),
      trialConversionSubmittedAt: expect.any(Date),
      trialConversionAttempts: 0,
    });
  });

  it("charges nothing while events may still be waiting to be read", async () => {
    await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    const before = await created();
    await trials.runTrialConverterTick(() => false);
    expect(await created()).toBe(before);
    await trials.runTrialConverterTick(() => true);
    expect(await created()).toBe(before + 1n);
  });

  it.each([
    ["once", 1],
    ["repeating", 3],
  ])("keeps a %s coupon", async (_kind, cycles) => {
    await lab.startTrial(await lab.makeBuyer(), { days: 1, discount: 4_000_000n, cycles });
    await lab.travel(DAY);
    await tick();
    const id = (await created()) - 1n;
    expect((await lab.onChain(id)).total).toBe(6_000_000n);
    expect(await lab.read<unknown[]>("subscriptionDiscounts", [id])).toEqual([4_000_000n, BigInt(cycles - 1)]);
  });

  it("never charges a trial that was cancelled, not even a moment before", async () => {
    const early = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    const late = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.change(early.id, { status: "cancelled" });
    await lab.travel(DAY);
    const before = await created();
    const chainReads = await import("../../chain-subscription");
    const lastCheck = vi.spyOn(chainReads, "readBalance").mockImplementation(async () => {
      await lab.change(late.id, { status: "cancelled" });
      return PRICE;
    });
    await tick();
    expect(lastCheck).toHaveBeenCalledTimes(1);
    expect(await created()).toBe(before);
    expect(await lab.reload(late.id)).toMatchObject({ status: "cancelled", trialConversionTxHash: null });
  });

  it("puts an empty wallet on the retry schedule and converts when it is filled", async () => {
    const buyer = await lab.makeBuyer(0n);
    const trial = await lab.startTrial(buyer, { days: 1 });
    await lab.travel(DAY);
    await tick();
    await tick();
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trial_conversion_failed",
      trialConversionAttempts: 1,
      trialConversionLastError: "insufficient_balance",
    });
    const before = await created();
    await lab.travel(DAY);
    await tick();
    expect((await lab.reload(trial.id)).trialConversionAttempts).toBe(2);
    await lab.token("mint", [buyer.address, PRICE]);
    await lab.travel(2 * DAY);
    await tick();
    expect(await created()).toBe(before);
    await lab.travel(DAY);
    await tick();
    expect(await created()).toBe(before + 1n);
    // The listener looks for a trialing row.
    expect((await lab.reload(trial.id)).status).toBe("trialing");
    // Told once, not on every try.
    expect(await lab.events(trial.id)).toMatchObject([
      { event: "subscription.trial_conversion_failed", data: { reason: "insufficient_funds" } },
    ]);
    expect(mails).toHaveLength(1);
  });

  it("gives up after the last retry", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(0n), { days: 1 });
    for (const days of [1, 1, 3, 7, 7]) {
      await lab.travel(days * DAY);
      await tick();
    }
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trial_conversion_failed",
      trialConversionAttempts: 4,
    });
  });

  it("does not pay every minute for a first charge that fails in the block", async () => {
    // A wallet with code can agree when it is asked and refuse in the block.
    const sender = await import("../../send-tx");
    const waited = vi.spyOn(sender, "waitForTx").mockResolvedValue({ ok: false, logs: [] });
    const sent = vi.spyOn(sender, "sendTx").mockImplementation(async ({ store }) => {
      const hash = `0x${"ab".repeat(32)}` as const;
      return (await store(hash)) ? hash : null;
    });
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    for (let minute = 0; minute < 10; minute++) {
      await tick();
      await lab.travel(61);
    }
    expect(waited).toHaveBeenCalled();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trial_conversion_failed",
      trialConversionAttempts: 1,
      trialConversionTxHash: null,
    });
    // The retry schedule goes on, and ends.
    for (let day = 0; day < 30; day++) {
      await lab.travel(DAY);
      await tick();
    }
    expect(sent.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("sends nothing that needs more gas than a payment can", async () => {
    await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    const before = await created();
    lab.gateway.gas = 2_000_001;
    await tick();
    expect(await created()).toBe(before);
    lab.gateway.gas = null;
    await lab.travel(6 * 60);
    await tick();
    expect(await created()).toBe(before + 1n);
  });

  it("an unreachable or paused chain is never the end of a trial", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    const before = await created();
    await lab.send("pause", []);
    for (let i = 0; i < 6; i++) {
      await tick();
      await lab.travel(6 * 60);
    }
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trialing",
      trialConversionAttempts: 0,
      trialConversionLastError: null,
    });
    await lab.send("unpause", []);

    const chainReads = await import("../../chain-subscription");
    const { HttpRequestError } = await import("viem");
    vi.spyOn(chainReads, "readBalance").mockRejectedValue(
      new HttpRequestError({ url: "https://rpc.example/secret", status: 502, body: { nonce: 5 } }),
    );
    await tick();
    expect((await lab.reload(trial.id)).status).toBe("trialing");
    vi.restoreAllMocks();
    await lab.travel(6 * 60);
    await tick();
    expect(await created()).toBe(before + 1n);
  });

  it("says that a signature is too old, and never sends it", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 14, validDays: -13 });
    await lab.travel(14 * DAY);
    const before = await created();
    await tick();
    expect(await created()).toBe(before);
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "trial_conversion_failed",
      trialConversionLastError: "permit_expired",
    });
    expect(mails).toEqual([{ kind: "trial-conversion-failed", subscriptionId: trial.id, reason: "permit_expired" }]);
  });

  it("lets a trial wait whose contract is missing in the settings, and says so", async () => {
    const { getKeeperProblems } = await import("../../billing");
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    const contractAddress = "0x00000000000000000000000000000000000000aa";
    await lab.change(trial.id, { contractAddress });
    await lab.travel(DAY);
    await tick();
    expect(await lab.reload(trial.id)).toMatchObject({ status: "trialing", trialConversionAttempts: 0 });
    expect(getKeeperProblems()[`base-sepolia ${contractAddress}`]).toContain("not in the settings");
    await lab.change(trial.id, { contractAddress: lab.managerAddress });
    await tick();
    expect((await lab.reload(trial.id)).trialConversionTxHash).not.toBeNull();
    expect(getKeeperProblems()).toEqual({});
  });

  it("cannot be cancelled when the charge went out behind an error answer", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    const before = await created();
    lab.gateway.lies = true;
    await tick();
    lab.gateway.lies = false;
    expect(await created()).toBe(before + 1n);
    expect((await lab.reload(trial.id)).trialConversionSubmittedAt).not.toBeNull();
  });

  it("reaches a trial behind many that fail on our side", async () => {
    const buyer = await lab.makeBuyer();
    const broken = [];
    for (let i = 0; i < 25; i++) broken.push(await lab.startTrial(buyer, { days: 1 }));
    const good = await lab.startTrial(await lab.makeBuyer(), { days: 2 });
    await lab.travel(2 * DAY);
    const chainReads = await import("../../chain-subscription");
    const look = chainReads.readBalance;
    vi.spyOn(chainReads, "readBalance").mockImplementation(async (route, token, owner) => {
      if (owner === buyer.address) throw new Error("our fault");
      return look(route, token, owner);
    });
    await tick();
    expect((await lab.reload(good.id)).trialConversionTxHash).not.toBeNull();
    expect((await lab.reload(broken[0].id)).status).toBe("trialing");
  });

  it("looks a stored transaction up before it calls anything failed", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    await tick();
    const after = await created();
    // The signature is used now. A node that lost the transaction must not end the trial.
    await lab.change(trial.id, { trialConversionTxHash: lab.randomHash(), chargeLeaseUntil: null });
    await tick();
    expect(await created()).toBe(after);
    expect((await lab.reload(trial.id)).status).toBe("trialing");
  });

  it("charges the next period of a converted trial by itself", async () => {
    const keeper = await import("../../keeper");
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    await tick();
    const id = (await created()) - 1n;
    await lab.listen();
    expect(await lab.reload(trial.id)).toMatchObject({
      status: "active",
      onChainId: id.toString(),
      nextChargeDate: (await lab.onChain(id)).next,
      pendingPermitSignature: null,
    });
    await lab.travel(MONTH);
    await keeper.runKeeper();
    expect((await lab.onChain(id)).charged).toBe(2);
  });

  it("ends the subscription of a trial that was cancelled while its charge was on the way", async () => {
    const keeper = await import("../../keeper");
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 1 });
    await lab.travel(DAY);
    await tick();
    const id = (await created()) - 1n;
    await lab.change(trial.id, { status: "cancelled", chargeLeaseUntil: null });
    await lab.listen();
    await keeper.sweepLongPastDue();
    await lab.travel(6 * 60);
    await keeper.sweepLongPastDue();
    expect(await lab.onChain(id)).toMatchObject({ status: "cancelled", charged: 1 });
    expect((await lab.reload(trial.id)).status).toBe("cancelled");
  });

  it("reminds and welcomes once, with two servers", async () => {
    const trial = await lab.startTrial(await lab.makeBuyer(), { days: 14 });
    const both = () =>
      Promise.all([
        trials.runTrialReminderTick(),
        trials.runTrialReminderTick(),
        trials.runTrialStartedEmailTick(),
        trials.runTrialStartedEmailTick(),
      ]);
    await both();
    expect(mails.map((m) => m.kind)).toEqual(["trial-started"]);
    await lab.travel(12 * DAY);
    await both();
    expect(mails.map((m) => m.kind)).toEqual(["trial-started", "trial-ending-soon"]);
    expect((await lab.events(trial.id)).map((e) => e.event)).toEqual(["subscription.trial_ending"]);
  });
});
