/** What happens to a running subscription. Each test has a lab of its own because it moves the clock. */
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { hasKeeperRole, waitFor } from "../src/contracts";
import { type Lab, type LabOptions, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { converted, DAY, MONTH, onChain, paid, status, subscribed } from "../src/subscriber";

let lab: Lab;
let shop: Merchant;
afterEach(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});
async function open(name: string, options: LabOptions = {}) {
  lab = await startLab({ name, ...options });
  shop = await createMerchant(lab);
}

/** Moves on by whole periods and lets the keeper have its say. */
async function pass(periods: number) {
  await lab.advance(periods * MONTH + 5);
  await new Promise((r) => setTimeout(r, 4000));
  await lab.indexed(lab.live);
}

describe("renewals", { timeout: 150_000 }, () => {
  test("C2 a keeper with a key of its own charges", async () => {
    await open("c2");
    expect(hasKeeperRole(lab.abi.manager)).toBe(true);
    await subscribed(shop);
    await lab.advance(MONTH + 5);
    await paid(shop, 2);
    const [, renewal] = await shop.payments();
    const { from } = await lab.live.client.getTransaction({ hash: renewal.tx_hash });
    const relayer = await lab.live.client.readContract({ address: lab.live.manager, abi: lab.abi.manager, functionName: "relayer" });
    expect(from.toLowerCase()).not.toBe((relayer as string).toLowerCase());
  });

  test.each([
    ["once", { percent: 50, duration: "once" }, [500, 1000, 1000]],
    ["repeating", { percent: 50, duration: "repeating", cycles: 2 }, [500, 500, 1000]],
    ["forever", { percent: 50, duration: "forever" }, [500, 500, 500]],
  ] as const)("C4 a trial with a coupon for %s", async (_, coupon, amounts) => {
    await open("c4");
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ every: "monthly", trialDays: 14 }), { token: "USDC", customerId: "c4" });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    expect((await buyer.coupon(checkout, await shop.coupon(coupon))).status).toBe(200);
    expect((await buyer.pay(checkout)).trial).toBe(true);
    await lab.advance(14 * DAY + 5);
    await paid(shop, 1, 60_000);
    await converted(shop);
    for (const count of [2, 3]) {
      await lab.advance(MONTH + 5);
      await paid(shop, count);
    }
    expect((await shop.payments()).map((p) => p.amount)).toEqual(amounts);
  });

  test("C6 an empty wallet at the end of a trial is told, and a refill starts the subscription", async () => {
    await open("c6");
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ every: "monthly", trialDays: 14 }), { token: "USDC", customerId: "c6" });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    await buyer.pay(checkout);
    await buyer.empty();
    await lab.advance(14 * DAY + 5);
    await shop.receiver.waitFor("subscription.trial_conversion_failed", 1, 60_000);
    expect(await shop.payments()).toHaveLength(0);
    await buyer.fund("USDC", "100");
    await lab.advance(DAY + 5);
    await status(shop, "active", 60_000);
    await paid(shop, 1);
    expect(await buyer.balance()).toBe(90_000_000n);
  });

  test("C8 cancelled now: cancelled on chain and never charged again", async () => {
    await open("c8-now");
    const { id } = await subscribed(shop);
    expect((await shop.api("POST", `/api/subscriptions/${id}/cancel`, { when: "immediate" })).status).toBeLessThan(300);
    await status(shop, "cancelled");
    expect((await onChain(shop, id)).status).toBe("cancelled");
    await pass(1);
    expect(await shop.payments()).toHaveLength(1);
  });

  test("C8 cancelled at the end of the period: runs until then, then ends on chain", async () => {
    await open("c8-end");
    const { id, customerId } = await subscribed(shop);
    expect((await shop.portal(customerId, "cancel-at-period-end", id)).status).toBe(200);
    // Held: the merchant's wallet cannot charge it, only the relayer or the keeper could.
    await waitFor("the hold on chain", async () => (await onChain(shop, id)).status === "past_due");
    expect((await shop.subscriptions())[0].status).toBe("active");
    await lab.advance(MONTH + 5);
    await status(shop, "cancelled");
    expect((await onChain(shop, id)).status).toBe("cancelled");
    await pass(1);
    expect(await shop.payments()).toHaveLength(1);
  });

  test("C8 cancelled during a charge: at most that charge, then ended on chain", async () => {
    await open("c8-charge");
    const { id } = await subscribed(shop);
    let release = () => {};
    const held = new Promise<void>((sent) => {
      lab.live.rpc.before = async (calls) => {
        if (!calls.some((c) => c.method === "eth_sendRawTransaction")) return;
        lab.live.rpc.before = null;
        sent();
        await new Promise<void>((r) => { release = r; });
      };
    });
    await lab.advance(MONTH + 5);
    await held;
    const cancel = shop.api("POST", `/api/subscriptions/${id}/cancel`, { when: "immediate" });
    await new Promise((r) => setTimeout(r, 1000));
    release();
    await cancel;
    await status(shop, "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
    const count = (await shop.payments()).length;
    expect(count).toBeLessThanOrEqual(2);
    await pass(1);
    expect(await shop.payments()).toHaveLength(count);
  });

  test("C8 a cancelled trial never becomes a subscription", async () => {
    await open("c8-trial");
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ every: "monthly", trialDays: 14 }), { token: "USDC", customerId: "c8" });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    await buyer.pay(checkout);
    const [{ id }] = await shop.subscriptions();
    expect((await shop.portal("c8", "cancel-trial", id)).status).toBe(200);
    await lab.advance(14 * DAY + 5);
    await pass(1);
    expect(await shop.payments()).toHaveLength(0);
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });

  test("C9 paused is not charged, resumed is", async () => {
    await open("c9");
    const { id, customerId } = await subscribed(shop);
    expect((await shop.portal(customerId, "pause-subscription", id)).status).toBe(200);
    await pass(2);
    expect(await shop.payments()).toHaveLength(1);
    expect((await shop.portal(customerId, "resume-subscription", id)).status).toBe(200);
    // The pause moved the next charge by as long as it took.
    await lab.advance(MONTH + 5);
    await paid(shop, 2);
    await pass(0);
    expect(await shop.payments()).toHaveLength(2);
  });

  test("C12 two subscriptions of one buyer on one token both renew", async () => {
    await open("c12");
    const buyer = await createBuyer(lab);
    await subscribed(shop, { buyer });
    await subscribed(shop, { buyer });
    await lab.advance(MONTH + 5);
    await paid(shop, 4);
    await pass(1);
    await paid(shop, 6);
    expect(await buyer.balance()).toBe(940_000_000n);
  });

  test("C15 down for three periods: one charge, and the next date is ahead", async () => {
    await open("c15");
    const { id } = await subscribed(shop);
    await lab.indexer!.kill();
    await lab.advance(3 * MONTH + 5);
    await lab.startIndexer();
    await paid(shop, 2);
    await pass(0);
    expect(await shop.payments()).toHaveLength(2);
    const [sub] = await shop.subscriptions();
    expect(sub.next_charge_date.getTime()).toBeGreaterThan(lab.now().getTime());
    expect(sub.next_charge_date).toEqual((await onChain(shop, id)).nextChargeDate);
  });

  test("C16 a free period holds on chain too", async () => {
    await open("c16");
    const { id } = await subscribed(shop);
    expect((await shop.api("POST", `/api/subscriptions/${id}/comp-charge`, {})).status).toBeLessThan(300);
    // The free period is written down as a payment of nothing.
    const charges = async () => (await shop.payments()).filter((p) => p.amount > 0).length;
    await pass(1);
    expect(await charges()).toBe(1);
    await lab.advance(MONTH);
    await waitFor("the next charge", async () => (await charges()) === 2);
    await lab.indexed(lab.live);
    const [sub] = await shop.subscriptions();
    expect(sub.next_charge_date).toEqual((await onChain(shop, id)).nextChargeDate);
  });

  test("C16 a new date is kept: no charge before it, one after it, and the next a full period later", async () => {
    await open("c16-date");
    const { id } = await subscribed(shop);
    const [before] = await shop.subscriptions();
    const move = (days: number) =>
      shop.api("POST", `/api/subscriptions/${id}/reschedule`, {
        nextChargeDate: new Date(before.next_charge_date.getTime() + days * DAY * 1000).toISOString(),
      });
    // The contract would refuse an earlier charge, so the shop is told right away.
    expect((await move(-5)).status).toBe(409);
    expect((await move(10)).status).toBeLessThan(300);
    await pass(1);
    expect(await shop.payments()).toHaveLength(1);
    await lab.advance(10 * DAY);
    await paid(shop, 2);
    await lab.indexed(lab.live);
    const [after] = await shop.subscriptions();
    // The contract counts on from its own date; the days the shop gave stay given.
    expect(after.next_charge_date).toEqual(new Date(before.next_charge_date.getTime() + (10 * DAY + MONTH) * 1000));
    expect(after.next_charge_date.getTime()).toBeGreaterThanOrEqual((await onChain(shop, id)).nextChargeDate.getTime());
    expect(after.next_charge_date.getTime()).toBeGreaterThan(lab.now().getTime());
    expect(await shop.payments()).toHaveLength(2);
  });

  test("C17 the repair tool corrects bad rows once, and changes nothing the second time", async () => {
    await open("c17");
    const { id } = await subscribed(shop);
    await lab.indexer!.stop();
    await lab.sql`UPDATE subscriptions SET next_charge_date = next_charge_date + interval '30 days', status = 'past_due' WHERE id = ${id}`;
    await lab.tool("repair-subscriptions");
    expect((await shop.subscriptions())[0].status).toBe("past_due");
    await lab.tool("repair-subscriptions", "--apply");
    const [repaired] = await shop.subscriptions();
    const chain = await onChain(shop, id);
    expect(repaired).toMatchObject({ status: "active", next_charge_date: chain.nextChargeDate });
    await lab.tool("repair-subscriptions", "--apply");
    expect((await shop.subscriptions())[0]).toEqual(repaired);
  });
});
