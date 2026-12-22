/** What the checkout page does when something goes wrong. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { button, paidTo, payButton, picture, visit } from "../src/checkout-page";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "trouble" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

describe("the checkout page in trouble", { timeout: 120_000 }, () => {
  test("A10 a reload before signing keeps what was typed", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ checkoutFields: { email: true } });
    const checkout = await shop.checkout(product, { token: "USDC" });
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.getByLabel("Email").fill("ada@buyer.test");
    await page.getByLabel("Email").blur();
    await waitFor("the email to be saved", async () => (await shop.session(checkout)).buyer_email === "ada@buyer.test");
    await page.reload();
    await payButton(page).waitFor();
    expect(await page.getByLabel("Email").inputValue()).toBe("ada@buyer.test");
    await payButton(page).click();
    await buyer.completed(checkout);
  });

  test("A10 a tab closed after signing finds the payment again, charged once", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await payButton(page).click();
    await waitFor("the payment to be sent", async () => (await shop.session(checkout)).relay_tx_hash);
    await page.close();
    const again = await profile.checkout(checkout);
    await again.getByText(/payment (sent|seen|confirmed)/i).first().waitFor();
    expect(await payButton(again).count()).toBe(0);
    await again.getByRole("heading", { name: "Payment confirmed" }).waitFor();
    await again.reload();
    await again.getByRole("heading", { name: "Payment confirmed" }).waitFor();
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("A11 two tabs pay one order once", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const tabs = [await profile.checkout(checkout), await profile.checkout(checkout)];
    await Promise.all(tabs.map((tab) => payButton(tab).waitFor()));
    await Promise.all(tabs.map((tab) => payButton(tab).click()));
    for (const tab of tabs) {
      // A hidden tab hears of the payment as soon as it is looked at.
      await tab.bringToFront();
      await tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await tab.getByRole("heading", { name: "Payment confirmed" }).waitFor();
    }
    expect(await buyer.balance()).toBe(990_000_000n);
    expect(await paidTo(shop, buyer)).toHaveLength(1);
  });

  test("A15 too little money is said, and money that arrives is noticed", async () => {
    const buyer = await createBuyer(lab, { USDC: "3" });
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.getByText(/7\.00 USDC more/).waitFor();
    expect(await payButton(page).isDisabled()).toBe(true);
    await picture(page, "a15-balance");
    await buyer.fund("USDC", "20");
    await payButton(page).click();
    await buyer.completed(checkout);
  });

  test("A15 a wallet that goes away while signing leaves a way on", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    const { wallet } = profile;
    wallet.onRequest = async (method) => {
      if (!method.startsWith("eth_signTypedData")) return;
      wallet.connected = false;
      await page.evaluate(() =>
        (window as unknown as { labWalletEmit: (e: string, v: unknown) => void }).labWalletEmit("accountsChanged", []),
      );
      await new Promise((r) => setTimeout(r, 1_000));
      throw new Error("gone");
    };
    await payButton(page).click();
    await button(page, /connect wallet/i).waitFor();
    await page.getByText(/disconnected or changed/i).waitFor();
    await picture(page, "a15-wallet-gone");
    expect((await shop.session(checkout)).relay_tx_hash).toBeNull();
  });

  test("A15 a refused signature is explained", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    profile.wallet.onRequest = (method) => {
      if (method.startsWith("eth_signTypedData")) {
        throw Object.assign(new Error("User rejected the request."), { code: 4001 });
      }
    };
    await payButton(page).click();
    await page.getByText(/cancelled the request/i).waitFor();
    await picture(page, "a15-refused");
    expect(await payButton(page).isEnabled()).toBe(true);
  });

  test("terms that changed while the page was open lead to the new ones", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", trialDays: 14 });
    const checkout = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.getByLabel("Email").fill(`${buyer.id}@buyer.test`);
    const start = button(page, /^start free trial$/i);
    await start.waitFor();
    await lab.sql`UPDATE products SET trial_days = 28 WHERE id = ${product}`;
    await start.click();
    await picture(page, "terms-changed");
    await button(page, /^load the order again$/i).click();
    await start.click();
    await page.getByRole("heading", { name: "Your free trial has started" }).waitFor();
    expect((await shop.subscriptions()).filter((s) => s.subscriber_address.toLowerCase() === buyer.address.toLowerCase())).toHaveLength(1);
  });

  test("a higher fee is quoted anew, and without the key says how to go on", async () => {
    const buyer = await createBuyer(lab);
    const profile = await visit(browser, buyer);
    const product = await shop.product();
    const [mine, incomplete] = [await shop.checkout(product, { token: "USDC" }), await shop.checkout(product, { token: "USDC" })];
    await lab.sql`UPDATE checkout_sessions SET max_fee_bps = 0 WHERE id IN (${mine}, ${incomplete})`;

    const page = await profile.checkout(mine);
    await payButton(page).click();
    await page.getByText(/fee has changed.*press the button again/i).waitFor();
    await payButton(page).click();
    await buyer.completed(mine);

    const other = await profile.checkout(incomplete);
    await payButton(other).waitFor();
    await other.context().clearCookies();
    await other.goto(other.url().split("?")[0]);
    await payButton(other).click();
    await other.getByText(/fee has changed.*ask for a new link/i).waitFor();
    await picture(other, "fee-no-key");
    expect((await shop.session(incomplete)).relay_tx_hash).toBeNull();
  });

  test("an expired checkout offers a new one", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    await lab.sql`UPDATE checkout_sessions SET status = 'viewed', expires_at = now() - interval '1 minute' WHERE id = ${checkout}`;
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.getByRole("heading", { name: /has expired/i }).waitFor();
    await page.getByRole("link", { name: "Start again" }).waitFor();
    await picture(page, "expired");
  });
});
