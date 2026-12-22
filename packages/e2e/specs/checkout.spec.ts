/** Paying on the checkout page in a browser, with every kind of coin. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { button, fitsPhone, paidTo, payButton, picture, visit, withGas } from "../src/checkout-page";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "checkout" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

describe("the checkout page", { timeout: 120_000 }, () => {
  test("A1 pays USDC with two signatures, and goes back to the shop", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ name: "Coffee beans" }), {
      token: "USDC",
      successUrl: `${APP_URL}/thanks`,
    });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await payButton(page).waitFor();
    // The wallet kit fetches its last parts after the button is there.
    await page.waitForLoadState("networkidle");
    const files = await page.evaluate(() =>
      performance.getEntriesByType("resource")
        .filter((r) => new URL(r.name).pathname.endsWith(".js"))
        .map((r) => ({ name: r.name, size: (r as PerformanceResourceTiming).encodedBodySize })),
    );
    const scripts = files.reduce((sum, file) => sum + file.size, 0);
    const biggest = files.sort((a, b) => b.size - a.size).slice(0, 12);
    console.log(biggest.map((f) => `${Math.round(f.size / 1024)} KB ${f.name.split("/").pop()}`).join("\n"));
    console.log(`${Math.round(scripts / 1024)} KB of scripts, wallet included`);
    expect(scripts).toBeGreaterThan(0);
    expect(scripts / 1024).toBeLessThanOrEqual(720);
    await fitsPhone(page);
    await picture(page, "a1-ready");

    let signed = 0;
    profile.wallet.onRequest = async (method) => {
      if (!method.startsWith("eth_signTypedData")) return;
      signed++;
      await page.getByRole("button", { name: `Step ${signed} of 2` }).waitFor();
      await picture(page, `a1-step-${signed}`);
    };
    await payButton(page).click();
    await waitFor("both signatures", async () => signed === 2);
    const from = Date.now();
    await page.getByText(/payment seen, finalising|payment confirmed/i).first().waitFor();
    console.log(`payment seen ${Date.now() - from} ms after the second signature was asked`);
    await page.getByRole("heading", { name: "Payment confirmed" }).waitFor();
    await page.getByRole("link", { name: "Return to shop" }).waitFor();
    await picture(page, "a1-paid");
    await page.waitForURL(/\/thanks$/);
    expect(await buyer.balance()).toBe(990_000_000n);
    expect(await paidTo(shop, buyer)).toHaveLength(1);
    expect(profile.errors.filter((e) => !/thanks|404/.test(e))).toEqual([]);
  });

  test("A1 shows the order and connects the wallet the buyer picks", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, buyer);
    profile.wallet.connected = false;
    const page = await profile.checkout(checkout);
    await page.getByText("10.00 USDC").first().waitFor();
    await button(page, /connect wallet/i).click();
    await picture(page, "a1-connect");
    await page.getByText("Lab Wallet").first().click();
    await payButton(page).click();
    await buyer.completed(checkout);
  });

  test("A2 pays DAI", async () => {
    const buyer = await createBuyer(lab, { DAI: "50" });
    const product = await shop.product({ prices: { DAI: "10" } });
    const checkout = await shop.checkout(product, { token: "DAI" });
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await payButton(page).waitFor();
    await picture(page, "a2-dai");
    await payButton(page).click();
    await buyer.completed(checkout);
    expect(await buyer.balance("DAI")).toBe(40n * 10n ** 18n);
  });

  test("A3 a wallet that never used Permit2 approves once, then never again", async () => {
    const buyer = await createBuyer(lab, { USDT: "50" });
    await withGas(lab, buyer);
    const product = await shop.product({ prices: { USDT: "10" } });
    const profile = await visit(browser, buyer);
    const sent = () => profile.wallet.asked.filter((m) => m === "eth_sendTransaction").length;

    for (const round of [1, 2]) {
      const checkout = await shop.checkout(product, { token: "USDT" });
      const page = await profile.checkout(checkout);
      await payButton(page).waitFor();
      const explained = page.getByText(/takes one approval/i);
      if (round === 1) {
        await explained.waitFor();
        await picture(page, "a3-approval");
      }
      await payButton(page).click();
      await buyer.completed(checkout);
      expect(sent()).toBe(1);
    }
    expect(await buyer.balance("USDT")).toBe(30_000_000n);
  });

  test("A4 chooses and changes the coin without loading the page again", async () => {
    const buyer = await createBuyer(lab, { USDC: "50", DAI: "50" });
    const product = await shop.product({
      prices: { USDC: "10", DAI: "11" },
      checkoutFields: { firstName: true, email: true },
    });
    const checkout = await shop.checkout(product);
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.evaluate(() => {
      (window as unknown as { same: boolean }).same = true;
    });
    await page.getByLabel("First name").fill("Ada");
    await button(page, /^USDC/).click();
    await payButton(page).waitFor();
    await button(page, /^DAI/).click();
    await button(page, /^pay 11\.00 DAI/i).waitFor();
    await picture(page, "a4-coins");
    expect(await page.getByLabel("First name").inputValue()).toBe("Ada");
    expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
    await button(page, /^pay 11\.00 DAI/i).click();
    await buyer.completed(checkout);
    expect(await buyer.balance("DAI")).toBe(39n * 10n ** 18n);
    expect((await shop.session(checkout)).buyer_first_name).toBe("Ada");
  });

  test("A5 a link with a fixed coin leads to an order that can be paid", async () => {
    const buyer = await createBuyer(lab);
    const link = await shop.paymentLink(await shop.product(), { token: "USDC" });
    const page = await (await visit(browser, buyer)).context.newPage();
    await page.goto(`${APP_URL}/pay/${link}`);
    await payButton(page).click();
    await buyer.completed(new URL(page.url()).pathname.split("/").pop() as string);
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("A9 with a coupon and tax the total shown is signed and charged", async () => {
    const buyer = await createBuyer(lab);
    const code = await shop.coupon({ percent: 10 });
    const checkout = await shop.checkout(await shop.product({ taxRateBps: 2000 }), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    const messages: { amount?: string; value?: string }[] = [];
    profile.wallet.onRequest = (method, params) => {
      if (method.startsWith("eth_signTypedData")) {
        messages.push(JSON.parse(params[1] as string).message);
      }
    };
    // Tax depends on the country, so the order waits for it.
    await page.getByLabel("Country").fill("us");
    await page.getByLabel("Discount code").fill(code);
    await button(page, /^apply$/i).click();
    await button(page, /^pay 10\.80 USDC/i).waitFor();
    await picture(page, "a9-coupon-tax");
    await button(page, /^pay 10\.80 USDC/i).click();
    await buyer.completed(checkout);
    expect((await shop.session(checkout)).buyer_country).toBe("US");
    expect(messages.map((m) => m.value ?? m.amount)).toEqual(["10800000", "10800000"]);
    expect(await buyer.balance()).toBe(989_200_000n);
  });

  test.each(["USDC", "USDT"])("C12 a buyer takes a second subscription in %s", async (symbol) => {
    const buyer = await createBuyer(lab, { [symbol]: "100" });
    await withGas(lab, buyer);
    const profile = await visit(browser, buyer);
    for (const name of ["First plan", "Second plan"]) {
      const product = await shop.product({ name, every: "monthly", prices: { [symbol]: "10" } });
      const checkout = await shop.checkout(product, { token: symbol, customerId: buyer.id });
      const page = await profile.checkout(checkout);
      const subscribe = button(page, /^subscribe for 10\.00 .* every 30 days/i);
      await subscribe.waitFor();
      await picture(page, `c12-${symbol}`);
      await subscribe.click();
      await buyer.completed(checkout);
      await page.getByRole("heading", { name: "Your subscription is active" }).waitFor();
    }
    const running = (await shop.subscriptions()).filter(
      (s) => s.subscriber_address.toLowerCase() === buyer.address.toLowerCase(),
    );
    expect(running.map((s) => s.status)).toEqual(["active", "active"]);
    expect(await buyer.balance(symbol)).toBe(80_000_000n);
  });

  test("a coupon for the first payment lowers that one, and says what follows", async () => {
    const buyer = await createBuyer(lab);
    const code = await shop.coupon({ percent: 50, duration: "once" });
    const product = await shop.product({ name: "Half price start", every: "monthly" });
    const checkout = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await page.getByLabel("Discount code").fill(code);
    await button(page, /^apply$/i).click();
    const subscribe = button(page, /^subscribe, 5\.00 USDC now/i);
    await subscribe.waitFor();
    await page.getByText(/5\.00 USDC for the first payment, then 10\.00 USDC every 30 days/).first().waitFor();
    await picture(page, "coupon-once");
    await subscribe.click();
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(995_000_000n);
  });

  test("a trial says when and how much, and charges nothing", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", trialDays: 14 });
    const checkout = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
    const page = await (await visit(browser, buyer)).checkout(checkout);
    await page.getByText(/fill in your email address/i).waitFor();
    await page.getByLabel("Email").fill(`${buyer.id}@buyer.test`);
    await page.getByText(/nothing is charged today/i).waitFor();
    await picture(page, "trial-ready");
    await button(page, /start free trial/i).click();
    await page.getByRole("heading", { name: "Your free trial has started" }).waitFor();
    await picture(page, "trial-started");
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });
});
