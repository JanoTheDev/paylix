/** The methods of the SDK that end on the chain, called as a shop's server calls them. */
import { Paylix } from "@paylix/sdk";
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { labTokenAbi, waitFor, write } from "../src/contracts";
import { labAccount } from "../src/env";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { DAY, MONTH, onChain, paid, status, subscribed } from "../src/subscriber";

let lab: Lab;
let shop: Merchant;
let paylix: Paylix;
afterEach(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});
async function open(name: string) {
  lab = await startLab({ name });
  shop = await createMerchant(lab);
  paylix = new Paylix({ apiKey: shop.apiKey, backendUrl: lab.url });
}
const until = (date: Date) => Math.round((date.getTime() - lab.now().getTime()) / 1000);

describe("the SDK on the chain", { timeout: 150_000 }, () => {
  test("E1 refund, change plan, change wallet and cancel", async () => {
    await open("e1");
    const { buyer, id } = await subscribed(shop);
    const [payment] = await shop.payments();

    await lab.live.client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    const { transactionHash } = await write(
      lab.live.client, shop.account, lab.live.tokens.USDC, labTokenAbi, "transfer", [buyer.address, 4_000_000n],
    );
    expect(await paylix.refundPayment({ paymentId: payment.id, amount: 400, txHash: transactionHash })).toMatchObject({
      paymentId: payment.id, amount: 400, txHash: transactionHash.toLowerCase(),
    });

    const bigger = await shop.product({ name: "Bigger", every: "monthly", prices: { USDC: "25" } });
    const next = (await paylix.getSubscription(id)).nextChargeDate as string;
    const plan = await paylix.changeSubscriptionPlan({ subscriptionId: id, productId: bigger });
    const second = (await buyer.pay(plan.checkoutId, { trialSeconds: until(new Date(next)) })).subscriptionId!;
    await waitFor("the old plan to end", async () => (await paylix.getSubscription(id)).status === "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");

    const other = await createBuyer(lab);
    const wallet = await paylix.updateSubscriptionWallet({ subscriptionId: second, newWallet: other.address });
    const third = (await other.pay(wallet.checkoutId, { trialSeconds: until(new Date(next)) })).subscriptionId!;
    await lab.advance(MONTH + 60);
    await paid(shop, 2, 60_000);
    await waitFor("the new one to run", async () => (await paylix.getSubscription(third)).status === "active");
    expect(await other.balance()).toBe(975_000_000n);

    await paylix.cancelSubscription({ subscriptionId: third });
    await waitFor("the end", async () => (await paylix.getSubscription(third)).status === "cancelled", 40_000);
    expect((await onChain(shop, third)).status).toBe("cancelled");
    await lab.advance(MONTH + 60);
    await lab.indexed(lab.live);
    expect(await shop.payments()).toHaveLength(2);
  });

  test("E1 a failed trial is tried again", async () => {
    await open("e1-trial");
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", trialDays: 14 });
    const { checkoutId } = await paylix.createCheckout({
      productId: product, customerId: "e1", networkKey: "ethereum", tokenSymbol: "USDC",
    });
    await buyer.open(checkoutId);
    await buyer.details(checkoutId, { email: `${buyer.id}@buyer.test` });
    await buyer.pay(checkoutId);
    await buyer.empty();
    await lab.advance(14 * DAY + 5);
    const failed = await status(shop, "trial_conversion_failed", 60_000);
    await buyer.fund("USDC", "100");
    await paylix.retryTrial(failed.id);
    await status(shop, "active", 60_000);
    await paid(shop, 1);
    expect(await buyer.balance()).toBe(90_000_000n);
  });

  test("C8 a scheduled end holds although the relayer may cancel nothing more today", async () => {
    await open("c8-limit");
    const { buyer, id } = await subscribed(shop);
    await write(lab.live.client, labAccount("owner"), lab.live.manager, lab.abi.manager, "setRelayerCancelLimit", [0n]);
    await paylix.scheduleSubscriptionCancellation(id);
    await lab.advance(MONTH + 5);
    await waitFor("the hold", async () => (await onChain(shop, id)).status === "past_due", 40_000);

    const { on_chain_id } = (await shop.subscriptions())[0];
    await lab.live.client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    await expect(
      write(lab.live.client, shop.account, lab.live.manager, lab.abi.manager, "chargeSubscription", [BigInt(on_chain_id)]),
    ).rejects.toThrow(/revert/i);
    expect(await buyer.balance()).toBe(990_000_000n);

    await write(lab.live.client, labAccount("owner"), lab.live.manager, lab.abi.manager, "setRelayerCancelLimit", [100n]);
    await lab.advance(3600);
    await status(shop, "cancelled", 60_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
  });
});
