/** What a merchant does on the pages of the dashboard, in a real browser on a real chain. */
import path from "node:path";
import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

const PAGES = [
  "overview", "analytics", "payments", "payments/unmatched", "customers", "invoices", "refund-requests",
  "products", "products/new", "coupons", "payment-links", "checkout-links", "blocklist", "webhooks", "audit-log",
];

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
let empty: Merchant;
let buyer: Buyer;
let productId: string;
let payment: { id: string; customer_id: string };
beforeAll(async () => {
  lab = await startLab({ name: "merchant-pages" });
  [browser, shop, empty, buyer] = await Promise.all([
    openBrowser(lab), createMerchant(lab), createMerchant(lab), createBuyer(lab),
  ]);
  productId = await shop.product({ name: "Beans" });
  await shop.paymentLink(productId, { token: "USDC" });
  await shop.coupon({ percent: 10 });
  const checkout = await shop.checkout(productId, { token: "USDC", customerId: "ada" });
  await buyer.pay(checkout);
  await buyer.completed(checkout);
  [payment] = (await shop.payments()) as unknown as (typeof payment)[];
  await shop.receiver.waitFor("payment.confirmed");
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([shop?.receiver.close(), empty?.receiver.close()]);
  await lab?.stop();
});

/** A signed-in browser whose wallet is the merchant's own. */
async function signedIn(as: Merchant, options: BrowserContextOptions = {}) {
  const profile = await browser.profile({ address: as.wallet, account: as.account } as unknown as Buyer, options);
  await profile.context.addCookies((await as.cookie()).split("; ").map((c) => {
    const at = c.indexOf("=");
    return { name: c.slice(0, at), value: c.slice(at + 1), url: APP_URL };
  }));
  return { ...profile, page: await profile.context.newPage() };
}

/** Opens a page and waits until its title and rows are there. */
async function visit(page: Page, address: string) {
  await page.goto(`${APP_URL}/${address}`);
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  await page.waitForLoadState("networkidle");
}

describe("the merchant pages", () => {
  test.each([
    ["wide", { width: 1440, height: 900 }],
    ["narrow", { width: 390, height: 844 }],
  ] as const)("G1 every page, full and empty, %s", async (name, viewport) => {
    for (const merchant of [shop, empty]) {
      const { page, errors, context } = await signedIn(merchant, { viewport });
      const more = merchant === shop
        ? [`customers/${payment.customer_id}`, `payments/${payment.id}/refund`, `products/${productId}/edit`, `webhooks/${shop.webhookId}`]
        : [];
      for (const address of [...PAGES, ...more]) {
        await visit(page, address);
        const shot = `${merchant === shop ? "full" : "empty"}-${name}-${address.replace(/[0-9a-f-]{36}/, "id").replaceAll("/", "-")}`;
        if (process.env.LAB_SHOTS) await page.screenshot({ path: path.join(process.env.LAB_SHOTS, `${shot}.png`), fullPage: true });
        expect(errors, address).toEqual([]);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(over, `${address} is wider than the screen`).toBeLessThanOrEqual(0);
      }
      await context.close();
    }
  }, 180_000);

  test("a refund goes from the merchant's wallet to the buyer and is recorded once", async () => {
    const { page, wallet } = await signedIn(shop);
    const before = await shop.balance("USDC", buyer.address);
    await visit(page, `payments/${payment.id}/refund`);
    const amount = page.getByLabel("Amount in US dollars");
    expect(await amount.inputValue()).toBe("10.00");
    await amount.fill("4.00");
    const connect = page.getByRole("button", { name: "Connect your wallet" });
    const sendIt = page.getByRole("button", { name: /^Send \$4\.00/ });
    await connect.or(sendIt).first().waitFor();
    if (await connect.isVisible()) {
      await connect.click();
      await page.getByText("Lab Wallet").first().click();
    }
    // Paylix pays the network fee everywhere else, so an empty wallet is likely.
    await sendIt.click();
    await page.getByText(/needs some ETH .* Nothing was sent/).waitFor();
    expect(wallet.asked).not.toContain("eth_sendTransaction");
    await lab.live.client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    await sendIt.click();
    await page.waitForURL(/\/payments$/, { timeout: 60_000 });
    expect(wallet.asked.filter((m) => m === "eth_sendTransaction")).toHaveLength(1);
    expect((await shop.balance("USDC", buyer.address)) - before).toBe(4_000_000n);
    const refunds = await lab.sql`SELECT amount FROM refunds WHERE payment_id = ${payment.id}`;
    expect(refunds.map((r) => Number(r.amount))).toEqual([400]);
  }, 120_000);

  test("saving a product keeps its tax", async () => {
    const taxed = await shop.product({ name: "Taxed beans", taxRateBps: 1900 });
    const { page } = await signedIn(shop);
    await visit(page, `products/${taxed}/edit`);
    expect(await page.getByLabel("Tax rate in percent").inputValue()).toBe("19");
    await page.getByLabel("Name", { exact: true }).fill("Better beans");
    await page.getByRole("button", { name: "Update Product" }).click();
    await page.getByRole("cell", { name: "Better beans" }).first().waitFor();
    const [row] = await lab.sql`SELECT name, tax_rate_bps FROM products WHERE id = ${taxed}`;
    expect(row).toMatchObject({ name: "Better beans", tax_rate_bps: 1900 });
  });

  test("a customer's profile is saved and shown", async () => {
    const { page } = await signedIn(shop);
    await visit(page, "customers");
    await page.getByRole("cell", { name: "ada" }).first().click();
    await page.getByLabel("First name").fill("Ada");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Ada" }).waitFor();
  });

  test("a coupon the server refuses keeps the form open and says why", async () => {
    const { page } = await signedIn(shop);
    await visit(page, "coupons");
    for (const [attempt, code] of ["TWICE", "TWICE"].entries()) {
      await page.getByRole("button", { name: "New coupon" }).click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Code").fill(code);
      await form.getByLabel("Percent off").fill("20");
      await form.getByRole("button", { name: "Create coupon" }).click();
      if (attempt === 0) {
        await form.waitFor({ state: "detached" });
        await page.getByText("TWICE").first().waitFor();
      } else {
        await form.getByRole("alert").waitFor();
        expect(await form.getByLabel("Code").inputValue()).toBe("TWICE");
      }
    }
  });

  test("a page whose data cannot be read says so and can be tried again", async () => {
    const { page } = await signedIn(shop);
    await lab.sql`ALTER TABLE coupons RENAME TO coupons_away`;
    try {
      await page.goto(`${APP_URL}/coupons`);
      await page.getByRole("button", { name: /try again/i }).waitFor();
    } finally {
      await lab.sql`ALTER TABLE coupons_away RENAME TO coupons`;
    }
    await page.getByRole("button", { name: /try again/i }).click();
    await page.getByRole("heading", { level: 1, name: "Coupons" }).waitFor();
  });
});

describe("the actions on a subscription", () => {
  test("cancel at the end, keep it, move the charge, a free period, more trial days, a gift", async () => {
    const plan = await shop.product({ name: "Coffee club", every: "monthly" });
    const trial = await shop.product({ name: "Tea club", every: "monthly", trialDays: 7 });
    for (const [product, customerId] of [[plan, "sub"], [trial, "try"]]) {
      const checkout = await shop.checkout(product, { token: "USDC", customerId });
      await buyer.open(checkout);
      await buyer.details(checkout, { email: `${customerId}@buyer.test` });
      await buyer.pay(checkout);
      await buyer.completed(checkout);
    }
    const read = async (product: string) =>
      (await lab.sql`SELECT * FROM subscriptions WHERE product_id = ${product} AND NOT is_gift`)[0];
    await expect.poll(async () => (await read(plan))?.status, { timeout: 30_000 }).toBe("active");
    const first = await read(plan);
    const { page } = await signedIn(shop);
    const act = async (label: string) => {
      await page.getByRole("button", { name: "Actions" }).first().click();
      await page.getByRole("menuitem", { name: label }).click();
    };
    const confirm = (label: string) =>
      page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name: label }).click();
    await visit(page, `customers/${first.customer_id}`);

    await act("Cancel at the end of the period");
    await confirm("Cancel at the end");
    await page.getByText(/^Ends /).waitFor();
    expect((await read(plan)).cancel_at_period_end).toBe(true);
    await act("Keep after this period");
    await page.getByText(/^Charge on /).waitFor();

    await act("Give a free period");
    await confirm("Give it for free");
    await expect.poll(async () => (await read(plan)).next_charge_date.getTime()).toBeGreaterThan(first.next_charge_date.getTime());

    const day = new Date((await read(plan)).next_charge_date.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
    await act("Move the next charge");
    await page.getByLabel("New day (UTC)").fill(day);
    await confirm("Move it");
    await expect.poll(async () => (await read(plan)).next_charge_date.toISOString()).toBe(`${day}T12:00:00.000Z`);

    await page.getByRole("button", { name: "Give a subscription" }).click();
    await page.getByLabel("Product").selectOption({ value: plan });
    await confirm("Give");
    await page.getByText("Gift", { exact: true }).waitFor();

    const before = await read(trial);
    await visit(page, `customers/${before.customer_id}`);
    await act("Make the trial longer");
    await page.getByLabel("Days to add").fill("3");
    await confirm("Add days");
    await expect.poll(async () => (await read(trial)).trial_ends_at.getTime() - before.trial_ends_at.getTime()).toBe(3 * 86_400_000);
  }, 180_000);
});
