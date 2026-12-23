/** What a merchant does on the pages of the dashboard, in a real browser on a real chain. */
import path from "node:path";
import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser, rejected } from "../src/browser";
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

/** The send button of a refund, with the merchant's wallet connected. */
async function sendButton(page: Page, name: RegExp) {
  const connect = page.getByRole("button", { name: "Connect your wallet" });
  const sendIt = page.getByRole("button", { name });
  // A wallet that was connected before comes back by itself a moment later.
  await sendIt.waitFor({ timeout: 3000 }).catch(() => connect.or(sendIt).first().waitFor());
  // It can also come back between the look and the click.
  if ((await connect.isVisible()) && (await connect.click({ timeout: 3000 }).then(() => true, () => false))) {
    await page.getByText("Lab Wallet").first().click();
  }
  await sendIt.waitFor();
  return sendIt;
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

  test("G5 Solana, Bitcoin and Litecoin are offered nowhere", async () => {
    const { page, context } = await signedIn(shop);
    let seen = "";
    const check = async (where: string) => {
      // textContent, because the choices of a plain select are never "visible".
      const text = (await page.locator(":is(main, [role=listbox], [role=dialog])").allTextContents()).join("\n");
      if (/ethereum/i.test(text)) seen += `${where}\n`;
      expect(text, where).not.toMatch(/solana|bitcoin|litecoin|\bBTC\b|\bLTC\b|\bSOL\b/i);
    };
    const look = async (where: string) => {
      await check(where);
      const form = page.getByRole("dialog");
      const choosers = ((await form.count()) ? form : page.getByRole("main")).getByRole("combobox");
      for (let i = 0; i < (await choosers.count()); i++) {
        const plain = await choosers.nth(i).evaluate((el) => el.tagName === "SELECT");
        if (plain || !(await choosers.nth(i).isEnabled())) continue;
        await choosers.nth(i).click();
        await page.getByRole("listbox").waitFor();
        await check(`${where}, chooser ${i + 1}`);
        await page.keyboard.press("Escape");
        await page.getByRole("listbox").waitFor({ state: "hidden" });
      }
    };
    for (const address of [...PAGES, `products/${productId}/edit`, "payment-requests", "onboarding/wallet", "settings"]) {
      await visit(page, address);
      await look(address);
      const add = page.getByRole("main").getByRole("button", { name: /^New (link|checkout link|request|coupon)$/ }).first();
      if (!(await add.count())) continue;
      await add.click();
      await page.getByRole("dialog").waitFor();
      await look(`${address}, new`);
    }
    for (const tab of await page.getByRole("tab").all()) {
      await tab.click();
      await page.waitForLoadState("networkidle");
      await look(`settings, ${await tab.innerText()}`);
    }
    // Proof that the places that do offer networks were really looked at.
    for (const place of ["products/new", "payment-links, new", "payment-requests, new", "onboarding/wallet", "settings, Payments"]) {
      expect(seen).toContain(place);
    }
    await context.close();
  }, 180_000);

  test("a refund goes from the merchant's wallet to the buyer and is recorded once", async () => {
    const { page, wallet } = await signedIn(shop);
    const before = await shop.balance("USDC", buyer.address);
    await visit(page, `payments/${payment.id}/refund`);
    const amount = page.getByLabel("Amount in US dollars");
    expect(await amount.inputValue()).toBe("10.00");
    await amount.fill("4.00");
    const sendIt = await sendButton(page, /^Send \$4\.00/);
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

  test("a refund that got stuck is neither sent twice nor booked for something else", async () => {
    const checkout = await shop.checkout(productId, { token: "USDC", customerId: "bea" });
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    const [paid] = await lab.sql`
      SELECT p.id, p.customer_id, p.organization_id, p.livemode FROM payments p
      JOIN checkout_sessions s ON s.payment_id = p.id WHERE s.id = ${checkout}`;
    const [request] = await lab.sql`
      INSERT INTO refund_requests (organization_id, livemode, payment_id, customer_id, amount)
      VALUES (${paid.organization_id}, ${paid.livemode}, ${paid.id}, ${paid.customer_id}, 200) RETURNING id`;
    await lab.live.client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    const before = await shop.balance("USDC", buyer.address);
    const { page, wallet, context } = await signedIn(shop);
    const address = `payments/${paid.id}/refund`;
    const answer = (work: () => Promise<void> | void) => {
      wallet.onRequest = async (method: string) => {
        if (method === "eth_sendTransaction") await work();
      };
    };

    const booked = () => lab.sql`SELECT amount FROM refunds WHERE payment_id = ${paid.id}`;

    // The wallet gives no clear answer. Cancelling the next try keeps the warning.
    await visit(page, address);
    await page.getByLabel("Amount in US dollars").fill("5.00");
    const first = await sendButton(page, /^Send \$5\.00/);
    answer(() => { throw new Error("lost"); });
    await first.click();
    await page.getByText(/no clear answer/).waitFor();
    answer(() => { throw rejected(); });
    await first.click();
    await page.getByText(/You cancelled in your wallet/).waitFor();
    await page.getByText(/A refund of \$5\.00 was started here/).waitFor();

    // The customer's request is another job.
    const asked = await context.newPage();
    await visit(asked, `${address}?request=${request.id}`);
    await asked.getByText(/Finish that one first/).waitFor();
    expect(await asked.getByRole("button", { name: /^Send|Connect your wallet/ }).count()).toBe(0);

    // Two tabs, one wallet. The server is out of reach when the transfer is done.
    const second = await context.newPage();
    await visit(second, address);
    const again = await sendButton(second, /^Send \$5\.00/);
    let release = () => {};
    const open = new Promise<void>((resolve) => { release = resolve; });
    answer(() => open);
    const refundRoute = `**/api/payments/${paid.id}/refund`;
    await context.route(refundRoute, (route) => route.abort());
    const count = () => wallet.asked.filter((m) => m === "eth_sendTransaction").length;
    const soFar = count();
    await first.click();
    await expect.poll(count).toBe(soFar + 1);
    await again.click();
    await second.getByText(/being sent in another tab/).waitFor();
    release();
    await second.getByText(/You sent \$5\.00/).waitFor({ timeout: 30_000 });
    expect(await second.getByRole("button", { name: /^Send/ }).count()).toBe(0);
    expect(count()).toBe(soFar + 1);

    // Starting over takes a second thought.
    await second.getByRole("button", { name: /Start again/ }).click();
    await second.getByText(/customer gets the money twice/).waitFor();
    await second.getByRole("button", { name: "Cancel" }).click();
    await second.getByText(/You sent \$5\.00/).waitFor();

    // From the request to the refund it was. It is recorded, but the answer gets lost.
    await context.unroute(refundRoute);
    await context.route(refundRoute, async (route) => {
      // Only the browser knows the lab by the app's own address.
      await route.fetch({ url: `${lab.url}/api/payments/${paid.id}/refund` });
      await route.abort();
    });
    await asked.getByRole("link", { name: "Go to that refund" }).click();
    await asked.getByRole("button", { name: "Record this refund" }).click();
    await expect.poll(async () => (await booked()).length, { timeout: 30_000 }).toBe(1);
    await asked.getByRole("button", { name: "Record this refund" }).waitFor();
    await context.unroute(refundRoute);
    await asked.reload();
    await sendButton(asked, /^Send \$5\.00/);
    expect(await asked.getByText(/You sent/).count()).toBe(0);

    expect((await booked()).map((r) => Number(r.amount))).toEqual([500]);
    expect((await shop.balance("USDC", buyer.address)) - before).toBe(5_000_000n);

    // The first tab lets nobody else send until the network has confirmed its transfer.
    await expect.poll(() => asked.evaluate(async () => (await navigator.locks.query()).held?.length), { timeout: 30_000 }).toBe(0);

    // Now the request, for what the customer asked.
    wallet.onRequest = null;
    await visit(asked, `${address}?request=${request.id}`);
    expect(await asked.getByLabel("Amount in US dollars").inputValue()).toBe("2.00");
    await (await sendButton(asked, /^Send \$2\.00/)).click();
    await asked.waitForURL(/\/refund-requests$/, { timeout: 60_000 });
    const [done] = await lab.sql`SELECT status FROM refund_requests WHERE id = ${request.id}`;
    expect(done.status).toBe("approved");
    expect((await shop.balance("USDC", buyer.address)) - before).toBe(7_000_000n);
  }, 180_000);

  test("a connection that drops while a page loads its wallet part does not break the page", async () => {
    const { context } = await signedIn(shop);
    const checkout = await shop.checkout(productId, { token: "USDC", customerId: "dana" });
    for (const address of [`payments/${payment.id}/refund`, `checkout/${checkout}`]) {
      const page = await context.newPage();
      let dropped = 0;
      // Parts that a page loads later have a dot before the hash in their name.
      await page.route(/\/chunks\/\d+\.[0-9a-f]+\.js$/, (route) =>
        dropped++ === 0 ? route.abort("connectionreset") : route.fallback());
      await page.goto(`${APP_URL}/${address}`);
      await page.getByRole("button", { name: /^(Send|Pay|Connect)/ }).first().waitFor({ timeout: 15_000 });
      expect(dropped).toBeGreaterThan(1);
      await page.close();
    }
  }, 60_000);

  test("a link to the same page with another question shows the answer, without another touch", async () => {
    const [request] = await lab.sql`
      INSERT INTO refund_requests (organization_id, livemode, payment_id, customer_id, amount)
      SELECT organization_id, livemode, id, customer_id, 100 FROM payments WHERE id = ${payment.id} RETURNING id`;
    const page = await (await signedIn(shop)).context.newPage();
    const address = `payments/${payment.id}/refund`;
    await page.goto(`${APP_URL}/${address}`);
    await page.evaluate((id) => localStorage.setItem(`paylix:refund:${id}`,
      JSON.stringify({ cents: 100, reason: "", txHash: null, at: new Date().toISOString(), requestId: null })), payment.id);
    // Without the steady look in components/refresh.tsx some answers are not drawn.
    for (let i = 0; i < 15; i++) {
      await page.goto(`${APP_URL}/${address}?request=${request.id}`);
      await page.getByRole("link", { name: "Go to that refund" }).click();
      await page.getByText(/Look in your wallet whether it was sent/).waitFor({ timeout: 8000 });
    }
    await lab.sql`DELETE FROM refund_requests WHERE id = ${request.id}`;
  }, 120_000);

  test("a refund page that was open before does not send after others did", async () => {
    const checkout = await shop.checkout(productId, { token: "USDC", customerId: "cleo" });
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    const [paid] = await lab.sql`
      SELECT p.id, p.customer_id, p.organization_id, p.livemode FROM payments p
      JOIN checkout_sessions s ON s.payment_id = p.id WHERE s.id = ${checkout}`;
    const ask = async () => (await lab.sql`
      INSERT INTO refund_requests (organization_id, livemode, payment_id, customer_id, amount)
      VALUES (${paid.organization_id}, ${paid.livemode}, ${paid.id}, ${paid.customer_id}, 300) RETURNING id`)[0].id as string;
    const decline = (id: string) => lab.sql`UPDATE refund_requests SET status = 'declined', decided_at = now() WHERE id = ${id}`;
    await lab.live.client.setBalance({ address: shop.wallet, value: 10n ** 18n });
    const before = await shop.balance("USDC", buyer.address);
    const { page, wallet, context } = await signedIn(shop);
    const count = () => wallet.asked.filter((m) => m === "eth_sendTransaction").length;
    const address = `payments/${paid.id}/refund`;
    await visit(page, address);
    await sendButton(page, /^Send \$10\.00/);
    const old = await context.newPage();
    await visit(old, address);
    const late = await sendButton(old, /^Send \$10\.00/);

    // Sent and recorded in one tab, then the button of the other.
    await page.getByLabel("Amount in US dollars").fill("4.00");
    await (await sendButton(page, /^Send \$4\.00/)).click();
    await page.waitForURL(/\/payments$/, { timeout: 60_000 });
    expect(count()).toBe(1);
    await late.click();
    await old.getByText(/refunded in the meantime. Nothing was sent/).waitFor();
    await old.getByText("From $0.01 to $6.00.").waitFor();
    expect(count()).toBe(1);

    // A colleague declines the request while its page is open.
    const first = await ask();
    await visit(old, `${address}?request=${first}`);
    const approve = await sendButton(old, /^Send \$3\.00/);
    await decline(first);
    await approve.click();
    await old.getByText(/no longer open/).waitFor();
    expect(count()).toBe(1);

    // Refunded in the meantime, and less is left than the request asks for.
    const second = await ask();
    await visit(old, `${address}?request=${second}`);
    const tooMuch = await sendButton(old, /^Send \$3\.00/);
    await lab.sql`UPDATE payments SET refunded_cents = 800 WHERE id = ${paid.id}`;
    await tooMuch.click();
    await old.getByText(/asks for more than what is left/).waitFor();
    expect(await old.getByRole("button", { name: /^Send \$|Enter an amount/ }).count()).toBe(0);
    expect(count()).toBe(1);
    await lab.sql`UPDATE payments SET refunded_cents = 400 WHERE id = ${paid.id}`;

    // Declined after the money was sent: it is recorded without the request.
    await context.route("**/api/refund-requests/*/approve", (route) => route.abort());
    await visit(old, `${address}?request=${second}`);
    await (await sendButton(old, /^Send \$3\.00/)).click();
    await old.getByRole("button", { name: "Record this refund" }).waitFor({ timeout: 30_000 });
    await decline(second);
    await visit(old, address);
    await old.getByText(/The request it was for is closed/).waitFor();
    await old.getByRole("button", { name: "Record this refund" }).click();
    await old.waitForURL(/\/payments$/, { timeout: 60_000 });
    const refunds = await lab.sql`SELECT amount FROM refunds WHERE payment_id = ${paid.id} ORDER BY created_at`;
    expect(refunds.map((r) => Number(r.amount))).toEqual([400, 300]);
    expect(count()).toBe(2);
    expect((await shop.balance("USDC", buyer.address)) - before).toBe(7_000_000n);
  }, 180_000);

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

  test("a second filter picked before the first is answered wins", async () => {
    const { page } = await signedIn(shop);
    await visit(page, "customers");
    let slow = 0;
    // The first answer takes long. A page load in advance does not count.
    await page.route((url) => url.searchParams.get("group") === "deleted", async (route) => {
      if (route.request().headers()["next-router-prefetch"]) return route.continue();
      slow++;
      await new Promise((done) => setTimeout(done, 1500));
      await route.continue();
    });
    const chips = page.getByRole("navigation", { name: "Customers to show" });
    await chips.getByRole("link", { name: "Deleted" }).click();
    await chips.getByRole("link", { name: "Paid, no subscription" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("group"), { timeout: 10_000 }).toBe("one-time");
    await page.waitForTimeout(2500);
    expect(slow).toBe(1);
    expect(await chips.locator("[aria-current]").innerText()).toBe("Paid, no subscription");
    expect(await page.getByRole("cell", { name: "ada" }).count()).toBeGreaterThan(0);

    // Two different filters, one right after the other: both count.
    await visit(page, "payments");
    await page.route((url) => url.searchParams.get("status") === "pending" && !url.searchParams.has("from"), async (route) => {
      await new Promise((done) => setTimeout(done, 1500));
      await route.continue();
    });
    await page.getByLabel("Status").selectOption("pending");
    await page.getByLabel("From").fill("2020-01-01");
    await page.getByLabel("From").press("Enter");
    expect(await page.getByLabel("Status").inputValue()).toBe("pending");
    await expect.poll(() => new URL(page.url()).search, { timeout: 10_000 }).toBe("?status=pending&from=2020-01-01");
    await page.getByText("No payments found").waitFor();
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
