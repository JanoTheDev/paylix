/** Paying in a browser. */
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser, rejected } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "page" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

const payButton = (page: Page) => page.getByRole("button", { name: /^pay [\d$]/i });
const idOf = (page: Page) => new URL(page.url()).pathname.split("/").pop()!;

describe("the checkout page", () => {
  test("A5 a link with a fixed currency leads to a payable checkout", async () => {
    const buyer = await createBuyer(lab);
    const link = await shop.paymentLink(await shop.product(), { token: "USDC" });
    const page = await (await browser.profile(buyer)).context.newPage();
    await page.goto(`${APP_URL}/pay/${link}`);
    await page.waitForURL(/\/checkout\//);
    await payButton(page).click();
    await buyer.completed(idOf(page));
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("A6 an abandoned checkout starts again and can be paid", async () => {
    const buyer = await createBuyer(lab);
    const old = await shop.checkout(await shop.product(), { token: "USDC", metadata: { order: "a6" } });
    await lab.sql`UPDATE checkout_sessions SET status = 'abandoned' WHERE id = ${old}`;
    const page = await (await browser.profile(buyer)).context.newPage();
    await page.goto(`${APP_URL}/checkout/restart/${old}`);
    await page.getByRole("button").first().click();
    await page.waitForURL((url) => /^\/checkout\/[0-9a-f-]{36}$/.test(url.pathname));
    const fresh = idOf(page);
    expect(fresh).not.toBe(old);
    await payButton(page).click();
    await buyer.completed(fresh);
    expect((await shop.session(fresh)).metadata).toEqual({ order: "a6" });
  });

  test("A15 a rejected signature costs nothing and can be tried again", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await browser.profile(buyer);
    const page = await profile.checkout(checkout);
    profile.wallet.onRequest = (method) => {
      if (method.startsWith("eth_signTypedData")) throw rejected();
    };
    await payButton(page).click();
    await waitFor("the wallet to be asked", async () => profile.wallet.asked.some((m) => m.startsWith("eth_signTypedData")));
    await payButton(page).waitFor();
    expect(await buyer.balance()).toBe(1_000_000_000n);
    profile.wallet.onRequest = null;
    await payButton(page).click();
    await buyer.completed(checkout);
  });

  test("A15 a wallet on another network is moved to the right one", async () => {
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await browser.profile(buyer);
    profile.wallet.chainId = "0x89";
    const page = await profile.checkout(checkout);
    await page.getByRole("button", { name: /^pay [\d$]|switch/i }).first().click();
    await buyer.completed(checkout);
    expect(Number(profile.wallet.chainId)).toBe(lab.live.chainId);
  });

  test("A15 too little balance is said, and nothing is signed or sent", async () => {
    const buyer = await createBuyer(lab, { USDC: "3" });
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const page = await (await browser.profile(buyer)).checkout(checkout);
    // The button can still be enabled until the balance has arrived.
    await payButton(page).click({ timeout: 5000 }).catch(() => {});
    await page.getByText(/insufficient|not enough|balance/i).first().waitFor({ timeout: 15_000 });
    expect((await shop.session(checkout)).relay_tx_hash).toBeNull();
    expect(await buyer.balance()).toBe(3_000_000n);
  });

  test("a trial starts with the email typed on the page", async () => {
    const buyer = await createBuyer(lab);
    const product = await shop.product({ every: "monthly", trialDays: 14, checkoutFields: { email: true } });
    const checkout = await shop.checkout(product, { token: "USDC", customerId: `trial-${buyer.id}` });
    const page = await (await browser.profile(buyer)).checkout(checkout);
    await page.getByLabel(/email/i).fill(`${buyer.id}@buyer.test`);
    await page.getByRole("button", { name: /start free trial/i }).click();
    await waitFor("the trial", async () => (await shop.subscriptions()).some((s) => s.status === "trialing"));
  });

  test("A16 visits do not use up a link, payments do", async () => {
    const buyer = await createBuyer(lab);
    const link = await shop.paymentLink(await shop.product(), { token: "USDC", max: 1 });
    const { context } = await browser.profile(buyer);
    const page = await context.newPage();
    for (let visit = 0; visit < 3; visit++) {
      await page.goto(`${APP_URL}/pay/${link}`);
      await page.waitForURL(/\/checkout\//);
    }
    await payButton(page).click();
    await buyer.completed(idOf(page));
    await page.goto(`${APP_URL}/pay/${link}`);
    await page.getByText(/used up/i).waitFor();
  });
});
