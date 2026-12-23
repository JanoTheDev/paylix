/** The indexer and an imperfect chain. */
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";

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
async function payOnce() {
  const buyer = await createBuyer(lab);
  const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
  const { txHash } = await buyer.pay(checkout);
  const { status } = await lab.live.client.waitForTransactionReceipt({ hash: txHash! });
  expect(status).toBe("success");
  return { buyer, checkout };
}

describe("an imperfect chain", { timeout: 150_000 }, () => {
  test("D6 one dead chain does not stop the other", async () => {
    await open("d6-dead");
    lab.test.rpc.mode = "down";
    const { buyer, checkout } = await payOnce();
    await buyer.completed(checkout);
    // And it starts while a chain is dead.
    await lab.indexer!.kill();
    await lab.startIndexer();
    const next = await payOnce();
    await next.buyer.completed(next.checkout);
  });

  test("D6 payments made while the RPC was gone are found", async () => {
    await open("d6-gap");
    const { buyer, checkout } = await payOnce();
    lab.live.rpc.mode = "limit";
    await new Promise((r) => setTimeout(r, 3000));
    lab.live.rpc.mode = "hang";
    await new Promise((r) => setTimeout(r, 3000));
    lab.live.rpc.mode = "ok";
    await buyer.completed(checkout, 60_000);
    expect(await shop.payments()).toHaveLength(1);
  });

  test("D6 payments after a reorganisation are found", async () => {
    await open("d6-reorg");
    const first = await payOnce();
    await first.buyer.completed(first.checkout);
    const fork = await lab.live.client.snapshot();
    await lab.live.client.mine({ blocks: 5 });
    await lab.indexed(lab.live);
    await lab.live.client.revert({ id: fork });
    const { buyer, checkout } = await payOnce();
    await buyer.completed(checkout, 60_000);
    expect(await shop.payments()).toHaveLength(2);
  });

  test("D7 the rescan tool finds a payment the indexer never saw", async () => {
    await open("d7");
    await lab.indexer!.stop();
    const { checkout } = await payOnce();
    const from = await lab.live.client.getBlockNumber();
    await lab.live.client.mine({ blocks: 5 });
    const head = await lab.live.client.getBlockNumber();
    // So that `head` itself is confirmed too.
    await lab.live.client.mine({ blocks: 5 });
    await lab.sql`UPDATE system_status SET value = ${head.toString()} WHERE key LIKE 'cursor%'`;
    const range = ["rescan", "--network", lab.live.networkKey, "--from", String(from - 2n), "--to", String(head)];
    await lab.tool("ops", ...range);
    expect(await shop.payments()).toHaveLength(0);
    await lab.tool("ops", ...range, "--apply");
    expect(await shop.payments()).toHaveLength(1);
    expect((await shop.session(checkout)).status).toBe("completed");
    await lab.tool("ops", ...range, "--apply");
    expect(await shop.payments()).toHaveLength(1);
  });
});
