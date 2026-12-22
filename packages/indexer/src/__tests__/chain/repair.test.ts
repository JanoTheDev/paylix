import { spawn } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canRun, DAY, MONTH, startLab, type Lab } from "./lab";

vi.mock("../../invoices/send-email", () => ({ sendInvoiceEmail: async () => {} }));
vi.mock("../../emails/send-subscription-email", () => ({ sendSubscriptionEmail: async () => {} }));

describe.skipIf(!canRun)("repair against a real chain", () => {
  let lab: Lab;
  let repair: typeof import("../../repair-subscriptions").repairSubscriptions;

  beforeAll(async () => {
    lab = await startLab();
    repair = (await import("../../repair-subscriptions")).repairSubscriptions;
  });
  afterAll(() => lab?.stop());
  beforeEach(async () => {
    await lab.db.update(lab.schema.subscriptions).set({ status: "expired" });
  });

  const plus = (date: Date, seconds: number) => new Date(date.getTime() + seconds * 1000);
  /** Dry run changes nothing, the real run corrects, a second one finds nothing. */
  const runThrice = async (id: string) => {
    const before = await lab.reload(id);
    const dry = await repair({ apply: false });
    expect(await lab.reload(id)).toEqual(before);
    expect((await repair({ apply: true })).failed).toBe(0);
    expect((await repair({ apply: true })).findings.filter((f) => f.fix)).toEqual([]);
    return dry.findings.filter((f) => f.id === id);
  };

  it("sets a date that skipped a period back to the chain's, and fills the amount", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer());
    const { next } = await lab.onChain(sub.onChainId as string);
    await lab.change(sub.id, { nextChargeDate: plus(next, MONTH), currentPeriodEnd: plus(next, MONTH) });
    expect(await runThrice(sub.id)).toHaveLength(2);
    expect(await lab.reload(sub.id)).toMatchObject({
      amount: 10_000_000n,
      nextChargeDate: next,
      currentPeriodStart: plus(next, -MONTH),
      currentPeriodEnd: next,
    });
  });

  it("waives missed periods: a date ahead of a chain that is behind stays", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    await lab.travel(MONTH + 10 * DAY);
    const nextChargeDate = plus(sub.nextChargeDate as Date, MONTH);
    await lab.change(sub.id, { nextChargeDate });
    expect(await runThrice(sub.id)).toEqual([]);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(nextChargeDate);
    expect((await lab.onChain(sub.onChainId as string)).charged).toBe(1);
  });

  it("only reports a free period, it was given on purpose", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    const nextChargeDate = plus(sub.nextChargeDate as Date, MONTH);
    await lab.change(sub.id, { nextChargeDate });
    await lab.db.insert(lab.schema.auditLogs).values({
      organizationId: lab.organizationId,
      action: "subscription.charge_comped",
      resourceType: "subscription",
      resourceId: sub.id,
      livemode: false,
      createdAt: new Date(),
    });
    expect(await runThrice(sub.id)).toMatchObject([{ fix: null }]);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(nextChargeDate);
  });

  it("keeps the days that were added, also after the next charge", async () => {
    const keeper = await import("../../keeper");
    const sub = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    await lab.change(sub.id, { nextChargeDate: plus(sub.nextChargeDate as Date, 10 * DAY) });
    await lab.db.insert(lab.schema.auditLogs).values({
      organizationId: lab.organizationId,
      action: "subscription.rescheduled",
      resourceType: "subscription",
      resourceId: sub.id,
      livemode: false,
      createdAt: new Date(),
    });
    await lab.travel(MONTH + 10 * DAY + 60);
    await keeper.runKeeper();
    await lab.listen();
    const { nextChargeDate } = await lab.reload(sub.id);
    const chain = await lab.onChain(sub.onChainId as string);
    expect(chain.charged).toBe(2);
    expect(nextChargeDate).toEqual(plus(chain.next, 10 * DAY));
    expect(await runThrice(sub.id)).toMatchObject([{ fix: null }]);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(nextChargeDate);

    await lab.change(sub.id, { status: "past_due", pastDueSince: new Date() });
    expect(await runThrice(sub.id)).toMatchObject([{ fix: null }]);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(nextChargeDate);
  });

  it.each([
    { name: "repair", args: ["src/repair-subscriptions.ts"], says: "0 failed." },
    { name: "ops", args: ["src/ops.ts", "rescan", "--network", "base-sepolia"], says: "Nothing was changed" },
  ])("$name ends by itself with the right exit code when run from the command line", async ({ name, args, says }) => {
    // Several at once, so that several connections are open at the end.
    const buyer = await lab.makeBuyer();
    for (let i = 0; i < 10; i++) await lab.subscribe(buyer);
    const blockNumber = await lab.chain.getBlockNumber({ cacheTime: 0 });
    await lab.chain.mine({ blocks: 20 }); // confirms it
    const range = name === "ops" ? ["--from", `${blockNumber - 20n}`, "--to", `${blockNumber}`] : [];
    const run = () =>
      new Promise<{ code: number | null; output: string }>((done) => {
        const tool = spawn(process.execPath, ["--import", "tsx", ...args, ...range]);
        let output = "";
        tool.stdout.on("data", (part) => (output += part));
        tool.stderr.on("data", (part) => (output += part));
        tool.on("close", (code) => done({ code, output }));
      });
    const good = await run();
    expect(good.output).toContain(says);
    expect(good.code, good.output).toBe(0);
  });

  it("does not take back days that nobody wrote down", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    const nextChargeDate = plus(sub.nextChargeDate as Date, 10 * DAY);
    await lab.change(sub.id, { nextChargeDate });
    expect(await runThrice(sub.id)).toMatchObject([{ fix: null }]);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(nextChargeDate);

    // A whole period ahead looks like the old mistake, but its free payment is there.
    const free = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    await lab.change(free.id, { nextChargeDate: plus(free.nextChargeDate as Date, MONTH) });
    await lab.db.insert(lab.schema.payments).values({
      productId: free.productId,
      organizationId: free.organizationId,
      customerId: free.customerId,
      amount: 0,
      fee: 0,
      status: "confirmed",
      chain: free.networkKey,
      token: free.tokenSymbol,
      fromAddress: free.subscriberAddress,
      metadata: { comped: "true" },
      livemode: false,
    });
    expect(await runThrice(free.id)).toMatchObject([{ fix: null }]);
  });

  it("closes on the chain what is cancelled here", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), { status: "cancelled", amount: 10_000_000n });
    expect(await runThrice(sub.id)).toHaveLength(1);
    expect((await lab.onChain(sub.onChainId as string)).status).toBe("cancelled");
    expect(await lab.events(sub.id)).toEqual([]);
  });

  it("closes here what is cancelled on the chain", async () => {
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer, { amount: 10_000_000n });
    await lab.send("cancelSubscription", [BigInt(sub.onChainId as string)], buyer.address);
    expect(await runThrice(sub.id)).toHaveLength(1);
    expect((await lab.reload(sub.id)).status).toBe("cancelled");
    expect(await lab.events(sub.id)).toHaveLength(1);
  });

  it("does not call a customer past due whose subscription was only held", async () => {
    if (!lab.isV2) return;
    const sub = await lab.subscribe(await lab.makeBuyer(), { amount: 10_000_000n });
    // Paused for ten days: held on the chain, and our date moved on.
    await lab.send("holdSubscription", [BigInt(sub.onChainId as string)], lab.relayer);
    await lab.change(sub.id, { nextChargeDate: plus(sub.nextChargeDate as Date, 10 * DAY) });
    await lab.travel(MONTH + DAY);
    expect(await runThrice(sub.id)).toEqual([]);
    expect((await lab.reload(sub.id)).status).toBe("active");
    expect(await lab.events(sub.id)).toEqual([]);
  });

  // Only the old contract has such rows: they were made before it was replaced.
  it("finds a renewal that was recorded as paid but never was", async () => {
    if (lab.isV2) return;
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer, { amount: 10_000_000n });
    await lab.drainWallet(buyer);
    await lab.travel(MONTH);
    await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.relayer);
    await lab.change(sub.id, { nextChargeDate: plus(sub.nextChargeDate as Date, MONTH) });
    expect(await runThrice(sub.id)).toHaveLength(1);
    expect(await lab.reload(sub.id)).toMatchObject({ status: "past_due", pastDueSince: expect.any(Date) });
    expect((await lab.events(sub.id)).map((e) => e.event)).toEqual(["subscription.past_due"]);
  });

  it("gives back a customer who was called past due but has paid", async () => {
    const sub = await lab.subscribe(await lab.makeBuyer(), {
      status: "past_due",
      pastDueSince: new Date(),
      chargeFailureCount: 4,
      amount: 10_000_000n,
    });
    expect(await runThrice(sub.id)).toHaveLength(1);
    expect(await lab.reload(sub.id)).toMatchObject({ status: "active", pastDueSince: null, chargeFailureCount: 0 });
  });

  it("lists trials whose signature is dead", async () => {
    const good = await lab.startTrial(await lab.makeBuyer(), { days: 14 });
    const dead = await lab.startTrial(await lab.makeBuyer(), { days: 14, validDays: -13 });
    const { findings } = await repair({ apply: false });
    expect(findings.map((f) => f.id)).toEqual([dead.id]);
    expect(findings[0].problem).toContain("expires before the trial ends");
    expect(good.id).not.toBe(dead.id);
  });
});
