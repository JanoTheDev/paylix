/** Cheating. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Address } from "viem";
import { type Buyer, createBuyer } from "../src/buyer";
import { labTokenAbi, write } from "../src/contracts";
import { type Lab, type LabChain, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { hashId } from "../src/sign";

let lab: Lab;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "b" });
  shop = await createMerchant(lab);
});
afterAll(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});

/** Pays the contract directly, past the checkout, with whatever the buyer likes. */
async function payDirectly(buyer: Buyer, chain: LabChain, to: Address, symbol: string, amount: bigint, productId: string, checkoutId: string) {
  await chain.client.setBalance({ address: buyer.address, value: 10n ** 18n });
  await write(chain.client, buyer.account, chain.tokens[symbol], labTokenAbi, "approve", [chain.vault, amount]);
  return write(chain.client, buyer.account, chain.vault, lab.abi.vault, "createPayment", [
    chain.tokens[symbol], to, amount, hashId(productId), hashId(checkoutId),
  ]);
}

describe("cheating", () => {
  test("B1 a fraction of a cent does not pay for a 10 dollar order", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product();
    const checkout = await shop.checkout(product, { token: "USDC" });
    await buyer.open(checkout);
    await payDirectly(buyer, lab.live, shop.wallet, "USDC", 1000n, product, checkout);
    await lab.indexed(lab.live);
    expect((await shop.session(checkout)).status).not.toBe("completed");
    expect(shop.receiver.events("payment.confirmed")).toEqual([]);
  });

  test("B2 another token does not pay", async () => {
    const buyer = await createBuyer(lab, { USDC: "100", DAI: "100" });
    const product = await shop.product();
    const checkout = await shop.checkout(product, { token: "USDC" });
    await payDirectly(buyer, lab.live, shop.wallet, "DAI", 10_000_000n, product, checkout);
    await lab.indexed(lab.live);
    expect((await shop.session(checkout)).status).not.toBe("completed");
  });

  test("B3 test money does not pay a live order", async () => {
    const buyer = await createBuyer(lab, { USDC: "100" }, lab.test.networkKey);
    const product = await shop.product();
    const checkout = await shop.checkout(product, { token: "USDC" });
    await payDirectly(buyer, lab.test, shop.wallet, "USDC", 10_000_000n, product, checkout);
    await lab.indexed(lab.test);
    expect((await shop.session(checkout)).status).not.toBe("completed");
    expect((await shop.payments()).filter((p) => p.livemode && p.from_address?.toLowerCase() === buyer.address.toLowerCase())).toEqual([]);
  });

  test("B4 paying another wallet does not pay the shop", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product();
    const checkout = await shop.checkout(product, { token: "USDC" });
    await payDirectly(buyer, lab.live, buyer.address, "USDC", 10_000_000n, product, checkout);
    await lab.indexed(lab.live);
    expect((await shop.session(checkout)).status).not.toBe("completed");
  });

  test("B7 the link of a paid checkout gives a stranger no way into the portal", async () => {
    const [buyer, stranger] = await Promise.all([createBuyer(lab), createBuyer(lab)]);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC", customerId: "b7" });
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    const { body } = await stranger.http("GET", `/api/checkout/${checkout}`);
    expect(body.portalToken ?? null).toBeNull();
    const page = await stranger.http("GET", `/checkout/${checkout}`);
    expect(JSON.stringify(page.body)).not.toMatch(/portal\/[^"]*token=/);
  });

  test("B7 who opened a payment link does not see the customer that paid through it", async () => {
    const [buyer, stranger] = await Promise.all([createBuyer(lab), createBuyer(lab)]);
    const link = await shop.paymentLink(await shop.product(), { token: "USDC" });
    const own = await shop.openLink(link);
    await buyer.pay(own);
    // A new customer's first checkout does open their portal, so the key is worth something.
    expect((await buyer.completed(own)).portalToken).toBeTruthy();

    const passedOn = await shop.openLink(link);
    await stranger.open(passedOn);
    await buyer.pay(passedOn);
    const seen = await stranger.completed(passedOn);
    expect(seen.portalToken ?? null).toBeNull();
    expect(seen.customerUuid ?? null).toBeNull();
  });

  test("B8 a stranger cannot change a checkout", async () => {
    const stranger = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ prices: { USDC: "10", DAI: "10" } }), { customerId: "b8" });
    const before = await shop.session(checkout);
    // Reading must not hand out the right to change.
    await stranger.http("GET", `/api/checkout/${checkout}`);
    const answers = await Promise.all([
      stranger.pick(checkout, "DAI"),
      stranger.details(checkout, { email: "thief@buyer.test" }),
      stranger.coupon(checkout, await shop.coupon({ percent: 10 })),
      stranger.http("PATCH", `/api/checkout/${checkout}`, { status: "abandoned" }),
    ]);
    expect(answers.map((a) => a.status)).toEqual([401, 401, 401, 401]);
    expect(await shop.session(checkout)).toEqual(before);
  });

  test("B10 one transfer proves one refund", async () => {
    const buyer = await createBuyer(lab);
    const checkouts = await Promise.all([1, 2].map(async () => shop.checkout(await shop.product(), { token: "USDC" })));
    for (const checkout of checkouts) {
      await buyer.pay(checkout);
      await buyer.completed(checkout);
    }
    const payments = await Promise.all(checkouts.map(async (c) => (await shop.session(c)).payment_id));
    const { client, tokens } = lab.live;
    await client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    const { transactionHash: txHash } = await write(client, shop.account, tokens.USDC, labTokenAbi, "transfer", [buyer.address, 5_000_000n]);
    const refund = (id: string) => shop.api("POST", `/api/payments/${id}/refund`, { amount: 500, txHash });
    expect((await refund(payments[0])).status).toBe(201);
    expect((await refund(payments[0])).status).toBeGreaterThanOrEqual(400);
    expect((await refund(payments[1])).status).toBeGreaterThanOrEqual(400);
    const rows = await lab.sql`SELECT amount FROM refunds WHERE organization_id = ${shop.org}`;
    expect(rows.map((r) => r.amount)).toEqual([500]);
  });
});
