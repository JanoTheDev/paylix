/** Money that reaches the chain while nobody reads it. */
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

/** Pays while the indexer is away and waits until the payment is in a block. */
async function payUnseen(name: string) {
  lab = await startLab({ name });
  shop = await createMerchant(lab);
  await lab.indexer!.stop();
  const buyer = await createBuyer(lab);
  const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
  const { txHash } = await buyer.pay(checkout);
  const receipt = await lab.live.client.waitForTransactionReceipt({ hash: txHash! });
  expect(receipt.status).toBe("success");
  // The tools take only what is confirmed.
  await lab.live.client.mine({ blocks: 5 });
  return { buyer, checkout, receipt };
}

describe("a payment nobody saw", { timeout: 150_000 }, () => {
  test("EV1 settles its order when the indexer comes back after two days", async () => {
    const { buyer, checkout } = await payUnseen("ev1");
    await lab.advance(2 * 86_400);
    await lab.startIndexer();
    await buyer.completed(checkout);
    expect(await shop.payments()).toHaveLength(1);
  });

  test("EV2 is found by the rescan command, once", async () => {
    const { checkout, receipt } = await payUnseen("ev2");
    const block = String(receipt.blockNumber);
    const range = ["rescan", "--network", lab.live.networkKey, "--from", block, "--to", block];
    const dry = await lab.tool("ops", ...range);
    expect(dry).toContain("NOT RECORDED");
    expect(dry).toContain("Nothing was changed");
    expect(await shop.payments()).toHaveLength(0);
    await lab.tool("ops", ...range, "--apply");
    await lab.tool("ops", ...range, "--apply");
    expect(await shop.payments()).toHaveLength(1);
    expect((await shop.session(checkout)).status).toBe("completed");
  });
});
