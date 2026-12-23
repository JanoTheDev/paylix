/** The checkout page says what is true: before paying, on its way, and long after. */
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { button, payButton, picture, visit, withGas } from "../src/checkout-page";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "words" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

const signatures = (asked: string[]) => asked.filter((m) => m.startsWith("eth_signTypedData"));
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { name });
const look = async (page: Page) => {
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
};
const subscriptionOf = (buyer: Buyer) =>
  waitFor("the subscription", async () =>
    (await shop.subscriptions()).find(
      (s) => s.subscriber_address.toLowerCase() === buyer.address.toLowerCase(),
    ),
  );

/** A checkout with a free trial, opened by its buyer with everything filled in. */
async function trialPage(buyer: Buyer) {
  const product = await shop.product({ every: "monthly", trialDays: 14 });
  const checkout = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
  const profile = await visit(browser, buyer);
  const open = async () => {
    const page = await profile.checkout(checkout);
    await button(page, /start free trial/i).waitFor();
    return page;
  };
  const start = async (page: Page) => {
    await page.getByLabel("Email").fill(`${buyer.id}@buyer.test`);
    await button(page, /start free trial/i).click();
    await heading(page, "Your free trial has started").waitFor();
  };
  return { checkout, profile, open, start };
}

/** The checkout where a customer signs their running plan again, or another one. */
async function changePage(buyer: Buyer, prices: Record<string, string>) {
  const product = await shop.product({ name: "Two coins", every: "monthly", prices });
  const first = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
  await buyer.pay(first);
  await buyer.completed(first);
  const old = await subscriptionOf(buyer);
  const answer = await shop.portal(buyer.id, "change-subscription", old.id);
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  const checkout = new URL(answer.body.checkoutUrl).pathname.split("/").pop() as string;
  return { old, checkout, profile: await visit(browser, buyer) };
}

describe("what the checkout page says", { timeout: 120_000 }, () => {
  test("a total that changes with the click is shown before anything is signed", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ taxRateBps: 2000 }), { token: "USDC" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await page.getByLabel("Country").fill("us");
    await payButton(page).waitFor();
    await lab.sql`UPDATE checkout_sessions SET subtotal_amount = 20000000, amount = 24000000, tax_amount = 4000000 WHERE id = ${checkout}`;
    await payButton(page).click();
    await page.getByText(/price has changed/i).waitFor();
    expect(signatures(profile.wallet.asked)).toEqual([]);
    await button(page, /^pay 24\.00 USDC/i).click();
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(976_000_000n);
  });

  test("a later price that goes up is shown before anything is signed", async () => {
    const buyer = await createBuyer(lab);
    const code = await shop.coupon({ percent: 50, duration: "once" });
    const checkout = await shop.checkout(await shop.product({ every: "monthly" }), { token: "USDC", customerId: buyer.id });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await page.getByLabel("Discount code").fill(code);
    await button(page, /^apply$/i).click();
    await page.getByText(/then 10\.00 USDC every 30 days/).first().waitFor();
    // The first payment stays the same.
    await lab.sql`UPDATE checkout_sessions SET subtotal_amount = 1000000000, discount_amount = 995000000 WHERE id = ${checkout}`;
    await button(page, /^subscribe, 5\.00 USDC now/i).click();
    await page.getByText(/price has changed/i).waitFor();
    await page.getByText(/then 1,000\.00 USDC every 30 days/).first().waitFor();
    await picture(page, "price-changed");
    expect(signatures(profile.wallet.asked)).toEqual([]);
  });

  test("a code used in another tab says how long it lasts here too", async () => {
    const buyer = await createBuyer(lab);
    const code = await shop.coupon({ percent: 50, duration: "once" });
    const checkout = await shop.checkout(await shop.product({ every: "monthly" }), { token: "USDC", customerId: buyer.id });
    const profile = await visit(browser, buyer);
    const [page, other] = [await profile.checkout(checkout), await profile.checkout(checkout)];
    await button(page, /^subscribe for 10\.00/i).waitFor();
    await other.getByLabel("Discount code").fill(code);
    await button(other, /^apply$/i).click();
    await button(other, /^subscribe, 5\.00/i).waitFor();
    await look(page);
    await page.getByText(/5\.00 USDC for the first payment, then 10\.00 USDC every 30 days/).first().waitFor();
  });

  test("the key of the link leaves for no other site, and a reload still has it", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ checkoutFields: { email: true } });
    const checkout = await shop.checkout(product, { token: "USDC" });
    const key = (await shop.session(checkout)).client_secret as string;
    const profile = await visit(browser, buyer);
    const sent: string[] = [];
    await profile.context.exposeFunction("labSent", (text: string) => void sent.push(text));
    await profile.context.addInitScript(() => {
      const tell = (url: string, body: unknown) => {
        if (new URL(url, location.href).origin === location.origin) return;
        void new Response(body as BodyInit).text().then((text) => (window as any).labSent(`${url} ${text}`));
      };
      const [beacon, ask] = [navigator.sendBeacon.bind(navigator), window.fetch.bind(window)];
      navigator.sendBeacon = (url, data) => (tell(String(url), data), beacon(url, data));
      window.fetch = (input, init) => (tell(input instanceof Request ? input.url : String(input), init?.body), ask(input, init));
    });
    const page = await profile.checkout(checkout);
    await payButton(page).waitFor();
    expect(page.url()).not.toContain(key);
    await page.getByLabel("Email").fill("ada@buyer.test");
    await page.getByLabel("Email").blur();
    await waitFor("the email to be saved", async () => (await shop.session(checkout)).buyer_email === "ada@buyer.test");
    // The wallet kit hands over what it has collected every ten seconds.
    await waitFor("the wallet kit to report", async () => sent.some((s) => s.includes("INITIALIZE")));
    await page.reload();
    await payButton(page).waitFor();
    expect(await page.getByLabel("Email").inputValue()).toBe("ada@buyer.test");
    await payButton(page).click();
    await buyer.completed(checkout);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(1_000);
    expect(sent.filter((s) => s.includes(key))).toEqual([]);
  });

  test("a trial is a trial in the other tab and after a reload, until it is cancelled", async () => {
    const buyer = await createBuyer(lab);
    const { profile, open, start } = await trialPage(buyer);
    const other = await open();
    const page = await open();
    await start(page);
    await look(other);
    await heading(other, "Your free trial has started").waitFor();
    await page.reload();
    await page.getByRole("link", { name: "Manage subscription" }).waitFor();
    await heading(page, "Your free trial has started").waitFor();

    const cancelled = await shop.portal(buyer.id, "cancel-trial", (await subscriptionOf(buyer)).id);
    expect(cancelled.status).toBe(200);
    await page.reload();
    await heading(page, "This subscription has ended").waitFor();
    await picture(page, "trial-ended");
    expect(await page.locator("body").innerText()).not.toMatch(/has arrived|is active/i);

    // Somebody who knows only the address hears no more than that it is done.
    await profile.context.clearCookies();
    await page.goto(page.url().split("?")[0]);
    await page.getByText("This checkout is completed.").waitFor();
    await page.waitForTimeout(1_000);
    expect(await page.locator("body").innerText()).not.toMatch(/ended|cancelled|has arrived|is active/i);
  });

  test("a paid order of a plan with a trial is not called a free trial", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", trialDays: 14 });
    const checkout = await shop.checkout(product, { token: "USDC", customerId: buyer.id });
    await lab.indexer!.stop();
    try {
      await buyer.pay(checkout, { trialSeconds: 0, acceptPaid: true });
      const page = await (await visit(browser, buyer)).checkout(checkout);
      await page.getByText(/payment (sent|seen)/i).first().waitFor();
      expect(await page.locator("body").innerText()).not.toMatch(/free/i);
    } finally {
      await lab.startIndexer();
    }
  });

  test("a change offers only coins that can wait, and says so when its link is incomplete", async () => {
    const buyer = await createBuyer(lab, { USDC: "100", USDT: "100" });
    const { checkout, profile } = await changePage(buyer, { USDC: "10", USDT: "10" });
    const page = await profile.checkout(checkout);
    await button(page, /^confirm change$/i).waitFor();
    expect(await button(page, /^USDT/).count()).toBe(0);

    await profile.context.clearCookies();
    await page.goto(page.url().split("?")[0]);
    await page.getByText(/link is not complete/i).waitFor();
    expect(await button(page, /^confirm change$/i).count()).toBe(0);
  });

  test("a change waits while the old subscription is being charged", async () => {
    const buyer = await createBuyer(lab);
    const { old, checkout, profile } = await changePage(buyer, { USDC: "10" });
    await lab.sql`UPDATE subscriptions SET last_charge_tx_hash = '0x01' WHERE id = ${old.id}`;
    const page = await profile.checkout(checkout);
    await heading(page, "This change has to wait").waitFor();
    await picture(page, "change-waits");
    await lab.sql`UPDATE subscriptions SET last_charge_tx_hash = NULL WHERE id = ${old.id}`;
    await button(page, /^try again$/i).click();
    await button(page, /^confirm change$/i).waitFor();
  });

  test("an approval that was not seen in time is waited for, not sent again", async () => {
    const buyer = await createBuyer(lab, { USDT: "50" });
    await withGas(lab, buyer);
    const checkout = await shop.checkout(await shop.product({ prices: { USDT: "10" } }), { token: "USDT" });
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await page.getByText(/approval has no limit/i).waitFor();
    const mining = (seconds: number) =>
      lab.live.client.request({ method: "evm_setIntervalMining", params: [seconds] } as never);
    await mining(0);
    lab.live.rpc.before = (calls) => {
      if (calls.some((c) => c.method === "eth_getTransactionReceipt")) throw new Error("no receipts");
    };
    try {
      await payButton(page).click();
      await button(page, /waiting for the network/i).waitFor();
      await page.getByText(/network does not answer/i).waitFor({ timeout: 60_000 });
      lab.live.rpc.before = null;
      await payButton(page).click();
      await button(page, /waiting for the network/i).waitFor();
    } finally {
      lab.live.rpc.before = null;
      await mining(1);
    }
    await buyer.completed(checkout);
    expect(profile.wallet.asked.filter((m) => m === "eth_sendTransaction")).toHaveLength(1);
  });

  test("a smart wallet is told to use another one", async () => {
    const buyer = await createBuyer(lab);
    const owner = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const page = await (await visit(browser, { ...buyer, account: owner.account })).checkout(checkout);
    await payButton(page).click();
    await page.getByText(/use another wallet/i).waitFor();
    await button(page, /^load the order again$/i).waitFor();
  });

  test("the coin cannot be paid while it changes", async () => {
    const buyer = await createBuyer(lab, { USDC: "50", DAI: "50" });
    const checkout = await shop.checkout(await shop.product({ prices: { USDC: "10", DAI: "11" } }));
    const profile = await visit(browser, buyer);
    const page = await profile.checkout(checkout);
    await button(page, /^USDC/).click();
    await payButton(page).waitFor();
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    await page.route(/pick-currency/, async (route) => {
      await held;
      await route.continue();
    });
    await button(page, /^DAI/).click();
    await page.getByText(/order is being updated/i).waitFor();
    expect(await payButton(page).isDisabled()).toBe(true);
    go();
    await button(page, /^pay 11\.00 DAI/i).click();
    await buyer.completed(checkout);
  });

  test("a bill paid elsewhere stays paid when its checkout has run out", async () => {
    const buyer = await createBuyer(lab);
    const made = await shop.api("POST", "/api/payment-requests", {
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@buyer.test",
      lines: [{ description: "Work", quantity: 1, unitAmount: "10000000" }],
      networkKey: lab.live.networkKey,
      tokenSymbol: "USDC",
    });
    const page = await (await visit(browser, buyer)).context.newPage();
    await page.goto(made.body.url);
    await payButton(page).click();
    await page.waitForURL(/\/checkout\//);
    await payButton(page).waitFor();
    const checkout = new URL(page.url()).pathname.split("/").pop() as string;
    await lab.sql`UPDATE payment_requests SET status = 'paid' WHERE id = ${made.body.id}`;
    await lab.sql`UPDATE checkout_sessions SET status = 'expired' WHERE id = ${checkout}`;
    const answered = page.waitForResponse((r) => r.url().includes(`/api/checkout/${checkout}`) && r.request().method() === "GET");
    await page.reload();
    await answered;
    await page.waitForTimeout(500);
    await heading(page, "This bill is already paid").waitFor();
  });
});
