/** How a subscription ends. Each test has a lab of its own because it moves the clock. */
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { converted, DAY, holdNextSend, MONTH, onChain, paid, pass, status, subscribed } from "../src/subscriber";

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

describe("cancelling", { timeout: 150_000 }, () => {
  test("C8 cancelled now: cancelled on chain and never charged again", async () => {
    await open("c8-now");
    const { id } = await subscribed(shop);
    expect((await shop.api("POST", `/api/subscriptions/${id}/cancel`, { when: "immediate" })).status).toBeLessThan(300);
    await status(shop, "cancelled");
    expect((await onChain(shop, id)).status).toBe("cancelled");
    await pass(shop, 1);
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
    await pass(shop, 1);
    expect(await shop.payments()).toHaveLength(1);
  });

  test("C8 cancelled during a charge: at most that charge, then ended on chain", async () => {
    await open("c8-charge");
    const { id } = await subscribed(shop);
    const { held, release } = holdNextSend(lab);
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
    await pass(shop, 1);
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
    await pass(shop, 1);
    expect(await shop.payments()).toHaveLength(0);
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });

  test("C8 a trial cancelled during its first charge: at most that charge, then ended on chain", async () => {
    await open("c8-conversion");
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ every: "monthly", trialDays: 14 }), { token: "USDC", customerId: "c8" });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    await buyer.pay(checkout);
    const [{ id }] = await shop.subscriptions();
    const { held, release } = holdNextSend(lab);
    await lab.advance(14 * DAY + 5);
    await held;
    // Too late for the trial, and the customer is told so instead of "cancelled".
    expect((await shop.portal("c8", "cancel-trial", id)).status).toBe(409);
    release();
    await paid(shop, 1, 60_000);
    await converted(shop);
    expect((await shop.api("POST", `/api/subscriptions/${id}/cancel`, { when: "immediate" })).status).toBeLessThan(300);
    await status(shop, "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
    await pass(shop, 1);
    expect(await shop.payments()).toHaveLength(1);
    expect(await buyer.balance()).toBe(990_000_000n);
  });
});
