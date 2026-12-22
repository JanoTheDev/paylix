/** The indexer dies, or runs twice, while money moves. */
import { afterEach, describe, expect, test } from "vitest";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { MONTH, onChain, paid, subscribed } from "../src/subscriber";

let lab: Lab;
let shop: Merchant;
afterEach(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});
const isSend = (calls: { method: string }[]) => calls.some((c) => c.method === "eth_sendRawTransaction");

describe("crashes", { timeout: 150_000 }, () => {
  test.each(["before", "after"])("C13 killed right %s the charge is sent: charged exactly once", async (when) => {
    lab = await startLab({ name: `c13-${when}` });
    shop = await createMerchant(lab);
    const { id } = await subscribed(shop);
    const killed = new Promise<void>((done) => {
      lab.live.rpc.before = async (calls) => {
        if (!isSend(calls)) return;
        lab.live.rpc.before = null;
        if (when === "after") {
          lab.live.rpc.mode = "lost";
          setTimeout(() => void lab.indexer!.kill().then(done), 300);
          return;
        }
        await lab.indexer!.kill();
        done();
        throw new Error("never sent");
      };
    });
    await lab.advance(MONTH + 5);
    await killed;
    lab.live.rpc.mode = "ok";
    await lab.startIndexer();
    // The lease of the dead process has to run out first.
    await lab.advance(3600);
    await paid(shop, 2, 60_000);
    await lab.advance(3600);
    await new Promise((r) => setTimeout(r, 4000));
    await lab.indexed(lab.live);
    expect(await shop.payments()).toHaveLength(2);
    expect((await shop.subscriptions())[0].next_charge_date).toEqual((await onChain(shop, id)).nextChargeDate);
  });

  test("C14 two indexers charge and tell once", async () => {
    lab = await startLab({ name: "c14" });
    shop = await createMerchant(lab);
    const { buyer } = await subscribed(shop);
    await lab.startIndexer();
    for (const count of [2, 3]) {
      await lab.advance(MONTH + 5);
      await paid(shop, count);
    }
    await shop.receiver.waitFor("subscription.charged", 2);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await shop.payments()).toHaveLength(3);
    expect(await buyer.balance()).toBe(970_000_000n);
    expect(shop.receiver.events("subscription.charged")).toHaveLength(2);
  });

  test("D3 killed while it tells the shop: the event still arrives, with the same id", async () => {
    lab = await startLab({ name: "d3" });
    shop = await createMerchant(lab);
    shop.receiver.answer = "hang";
    await subscribed(shop);
    const tries = () => shop.receiver.all.filter((r) => r.event === "subscription.created");
    await waitFor("a first try", async () => tries().length > 0, 60_000);
    await lab.indexer!.kill();
    shop.receiver.answer = 200;
    await lab.startIndexer();
    await lab.advance(3600);
    const [event] = await shop.receiver.waitFor("subscription.created");
    expect(tries().length).toBeGreaterThan(1);
    expect(new Set(tries().map((t) => t.id))).toEqual(new Set([event.id]));
  });
});
