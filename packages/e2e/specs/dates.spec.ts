/** When a subscription is charged after a pause, a downtime, a free period or a new date. Each test has a lab of its own because it moves the clock. */
import { afterEach, describe, expect, test } from "vitest";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { DAY, MONTH, onChain, paid, pass, status, subscribed } from "../src/subscriber";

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

describe("dates", { timeout: 150_000 }, () => {
  test("C9 paused is not charged, resumed is", async () => {
    await open("c9");
    const { id, customerId } = await subscribed(shop);
    expect((await shop.portal(customerId, "pause-subscription", id)).status).toBe(200);
    await pass(shop, 2);
    expect(await shop.payments()).toHaveLength(1);
    expect((await shop.portal(customerId, "resume-subscription", id)).status).toBe(200);
    // The pause moved the next charge by as long as it took.
    await lab.advance(MONTH + 5);
    await paid(shop, 2);
    await pass(shop, 0);
    expect(await shop.payments()).toHaveLength(2);
  });

  test("C15 down for three periods: one charge, and the next date is ahead", async () => {
    await open("c15");
    const { id } = await subscribed(shop);
    await lab.indexer!.kill();
    await lab.advance(3 * MONTH + 5);
    await lab.startIndexer();
    await paid(shop, 2);
    await pass(shop, 0);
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
    await pass(shop, 1);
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
    await pass(shop, 1);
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
