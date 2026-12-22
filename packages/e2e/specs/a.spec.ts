/** Paying once. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";

let lab: Lab;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "a" });
  shop = await createMerchant(lab);
});
afterAll(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});

describe("paying", () => {
  test("A1 USDC with permit, from the checkout to the webhook", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC", customerId: "u1", metadata: { order: "42" } });
    const { txHash } = await buyer.pay(checkout);
    await buyer.completed(checkout);

    const payments = await shop.payments();
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ amount: 1000, fee: 5, status: "confirmed", tx_hash: txHash, livemode: true });
    // 0.5 % goes to the platform.
    expect(await shop.balance()).toBe(9_950_000n);
    const [event] = await shop.receiver.waitFor("payment.confirmed");
    expect(event).toMatchObject({ signed: true, livemode: true, data: { checkoutId: checkout, amount: 1000, metadata: { order: "42" } } });
  });

  test("A2 DAI with its own kind of permit", async () => {
    const buyer = await createBuyer(lab, { DAI: "100" });
    const checkout = await shop.checkout(await shop.product({ prices: { DAI: "10" } }), { token: "DAI" });
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await buyer.balance("DAI")).toBe(90n * 10n ** 18n);
  });

  test("A3 a Permit2 token is refused without the approval, and paid with it", async () => {
    const buyer = await createBuyer(lab, { USDT: "100" });
    const checkout = await shop.checkout(await shop.product({ prices: { USDT: "10" } }), { token: "USDT" });
    await buyer.open(checkout);
    const refused = await buyer.relay(checkout, await buyer.sign(checkout));
    expect(refused).toMatchObject({ status: 409, body: { error: { code: "approval_required" } } });
    await buyer.approvePermit2("USDT");
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await buyer.balance("USDT")).toBe(90_000_000n);
  });

  test("A4 the buyer picks the currency", async () => {
    const buyer = await createBuyer(lab, { DAI: "100" });
    const checkout = await shop.checkout(await shop.product({ prices: { USDC: "10", DAI: "11" } }));
    await buyer.open(checkout);
    expect((await shop.session(checkout)).status).toBe("awaiting_currency");
    expect((await buyer.pick(checkout, "DAI")).status).toBe(200);
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await buyer.balance("DAI")).toBe(89n * 10n ** 18n);
  });

  test("A7 a team with only a default wallet is paid there", async () => {
    const team = await createMerchant(lab, { defaultWallet: true });
    const buyer = await createBuyer(lab);
    const product = await team.product();
    const viaDashboard = await fetch(`${lab.url}/api/checkout-links`, {
      method: "POST",
      headers: { cookie: await team.cookie(), "content-type": "application/json", origin: lab.appUrl },
      body: JSON.stringify({ productId: product }),
    });
    expect(viaDashboard.status).toBe(201);
    const { id: dashboardLink } = await viaDashboard.json();
    const paymentLink = await team.openLink(await team.paymentLink(product, { token: "USDC" }));
    const checkouts = [await team.checkout(product, { token: "USDC" }), await team.checkout(product), dashboardLink, paymentLink];
    await buyer.open(checkouts[1]);
    await buyer.pick(checkouts[1], "USDC");
    for (const checkout of checkouts) {
      expect((await team.session(checkout)).merchant_wallet.toLowerCase()).toBe(team.wallet.toLowerCase());
      await buyer.pay(checkout);
      await buyer.completed(checkout);
    }
    expect(await team.balance()).toBe(39_800_000n);
  });

  test.each(["10", "1000", "1000000"])("A8 %s of a token with 18 decimals", async (price) => {
    const team = await createMerchant(lab);
    const buyer = await createBuyer(lab, { DAI: "2000000" });
    const checkout = await team.checkout(await team.product({ prices: { DAI: price } }), { token: "DAI" });
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    const whole = BigInt(price) * 10n ** 18n;
    expect(await team.balance("DAI")).toBe((whole * 995n) / 1000n);
    expect(Number((await team.payments())[0].amount)).toBe(Number(price) * 100);
  });

  test.each([
    ["a coupon", { percent: 20 }, undefined, 800, 0],
    ["tax", undefined, 1900, 1190, 190],
    ["a coupon and tax", { percent: 20 }, 1900, 952, 152],
    ["a fixed coupon and tax", { cents: 300 }, 1900, 833, 133],
  ])("A9 with %s: shown, signed, charged and billed are the same", async (_, coupon, taxRateBps, total, tax) => {
    const team = await createMerchant(lab);
    const buyer = await createBuyer(lab);
    const checkout = await team.checkout(await team.product({ taxRateBps }), { token: "USDC", customerId: "bill" });
    await buyer.open(checkout);
    if (coupon) expect((await buyer.coupon(checkout, await team.coupon(coupon))).status).toBe(200);
    await buyer.details(checkout, { country: "DE", email: `${buyer.id}@buyer.test` });
    const { body: shown } = await buyer.http("GET", `/api/checkout/${checkout}`);
    expect(BigInt(shown.amount)).toBe(BigInt(total) * 10_000n);
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(1_000_000_000n - BigInt(total) * 10_000n);
    expect((await team.payments())[0].amount).toBe(total);
    const invoice = await waitFor("the invoice", async () => (await lab.sql`SELECT * FROM invoices WHERE organization_id = ${team.org}`)[0]);
    expect(invoice).toMatchObject({ total_cents: total, tax_cents: tax, subtotal_cents: total - tax });
  });

  // Last: it moves the clock of the lab.
  test("A14 a payment that is seen after the session expired still completes it", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    await lab.indexer!.kill();
    const { txHash } = await buyer.pay(checkout);
    // On the chain before the jump, or the signature would really be too old.
    expect((await lab.live.client.waitForTransactionReceipt({ hash: txHash! })).status).toBe("success");
    await lab.advance(2 * 86_400);
    expect((await shop.session(checkout)).expires_at.getTime()).toBeLessThan(lab.now().getTime());
    await lab.startIndexer();
    await buyer.completed(checkout);
    expect((await shop.payments()).filter((p) => p.from_address.toLowerCase() === buyer.address.toLowerCase())).toHaveLength(1);
  });
});
