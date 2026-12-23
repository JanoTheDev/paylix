/** What happens to a running subscription. Each test has a lab of its own because it moves the clock. */
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { hasKeeperRole } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { converted, DAY, MONTH, paid, pass, status, subscribed } from "../src/subscriber";

let lab: Lab;
let shop: Merchant;
afterEach(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});
async function open(name: string) {
  lab = await startLab({ name });
  shop = await createMerchant(lab);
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
  ] as const)("C4 a trial with a coupon for %s", async (duration, coupon, amounts) => {
    await open(`c4-${duration}`);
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

  test.each([
    ["once", { percent: 50, duration: "once" }, [1200, 2400, 2400]],
    ["repeating", { percent: 50, duration: "repeating", cycles: 2 }, [1200, 1200, 2400]],
  ] as const)("a paid subscription for two pieces with tax and a coupon for %s", async (duration, coupon, amounts) => {
    await open(`coupon-${duration}`);
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", taxRateBps: 2000 });
    await lab.sql`UPDATE products SET allow_quantity = true WHERE id = ${product}`;
    const checkout = await shop.checkout(product, { token: "USDC", customerId: "coupon", quantity: 2 });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test`, country: "DE" });
    expect((await buyer.coupon(checkout, await shop.coupon(coupon))).status).toBe(200);
    const before = await buyer.balance();
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    for (const count of [2, 3]) {
      await lab.advance(MONTH + 5);
      await paid(shop, count, 60_000);
    }
    expect((await shop.payments()).map((p) => p.amount)).toEqual(amounts);
    expect(before - (await buyer.balance())).toBe(BigInt(amounts.reduce((a, b) => a + b, 0)) * 10_000n);
    await status(shop, "active");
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

  test("C12 two subscriptions of one buyer on one token both renew", async () => {
    await open("c12");
    const buyer = await createBuyer(lab);
    await subscribed(shop, { buyer });
    await subscribed(shop, { buyer });
    await lab.advance(MONTH + 5);
    await paid(shop, 4);
    await pass(shop, 1);
    await paid(shop, 6);
    expect(await buyer.balance()).toBe(940_000_000n);
  });
});
