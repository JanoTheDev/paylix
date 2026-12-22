/** Bills: made by key and on the screen, paid once, withdrawn, and reminded of. */
import path from "node:path";
import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { button, payButton, visit } from "../src/checkout-page";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "payment-requests" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

type Bill = { id: string; url: string; amount: string };
async function make(body: object = {}): Promise<Bill> {
  const made = await shop.api("POST", "/api/payment-requests", {
    recipientName: "Ada Lovelace",
    recipientEmail: "ada@buyer.test",
    lines: [
      { description: "Design work", quantity: 2, unitAmount: "15000000" },
      { description: "Hosting", quantity: 1, unitAmount: "10000000" },
    ],
    networkKey: lab.live.networkKey,
    tokenSymbol: "USDC",
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body;
}
const read = async ({ id }: Pick<Bill, "id">) => (await shop.api("GET", `/api/payment-requests/${id}`)).body;
const sessionsOf = ({ id }: Pick<Bill, "id">) =>
  lab.sql`SELECT * FROM checkout_sessions WHERE payment_request_id = ${id} ORDER BY created_at`;

/** Presses Pay on the bill and gives the checkout it opened. */
async function openCheckout(page: Page, bill: Bill) {
  await page.goto(bill.url);
  await payButton(page).click();
  await page.waitForURL(/\/checkout\//);
  return new URL(page.url()).pathname.split("/")[2];
}

/** A picture in both widths; nothing may stick out of a phone. */
async function look(page: Page, name: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over, `${name} at ${width}`).toBeLessThanOrEqual(0);
    const folder = process.env.LAB_SCREENSHOTS;
    if (folder) await page.screenshot({ path: path.join(folder, `${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function signedIn(as: Merchant, options: BrowserContextOptions = {}) {
  const profile = await browser.profile({ address: as.wallet, account: as.account } as unknown as Buyer, options);
  await profile.context.addCookies((await as.cookie()).split("; ").map((c) => {
    const at = c.indexOf("=");
    return { name: c.slice(0, at), value: c.slice(at + 1), url: APP_URL };
  }));
  return { ...profile, page: await profile.context.newPage() };
}

describe("payment requests", { timeout: 150_000 }, () => {
  test("a bill made by key is paid in the browser, with its receipt and invoice", async () => {
    const buyer = await createBuyer(lab);
    const bill = await make({ taxRateBps: 1000, taxLabel: "VAT", note: "Thank you!", dueAt: new Date(Date.now() + 9e8).toISOString() });
    expect(bill.amount).toBe("44000000");
    const profile = await visit(browser, buyer);
    const page = await profile.context.newPage();
    await page.goto(bill.url);
    await page.getByText("2 × 15.00 USDC").waitFor();
    await look(page, "bill-open");
    const checkout = await openCheckout(page, bill);
    // The invoice needs it, because the bill has tax.
    await page.getByLabel("Country").fill("DE");
    // A code would show a sum that is not the bill's.
    expect(await page.getByText("Discount code").count()).toBe(0);
    await payButton(page).click();
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(956_000_000n);

    const event = await shop.receiver.waitFor("payment_request.paid");
    expect(JSON.stringify(event)).toContain(bill.id);
    expect(await read(bill)).toMatchObject({ status: "paid", paymentId: expect.any(String) });
    const items = await lab.sql`SELECT l.description, l.amount_cents FROM invoice_line_items l
      JOIN invoices i ON i.id = l.invoice_id JOIN payment_requests r ON r.payment_id = i.payment_id WHERE r.id = ${bill.id}`;
    expect(items.map((i) => `${i.description} ${i.amount_cents}`).sort()).toEqual(["Design work 3000", "Hosting 1000"]);

    await page.goto(bill.url);
    await page.getByText(/^Paid on/).waitFor();
    expect(await payButton(page).count()).toBe(0);
    await look(page, "bill-paid");
    await page.getByRole("link", { name: "Invoice and receipt" }).click();
    await page.getByText("Design work").waitFor();
    expect(profile.errors).toEqual([]);
    // Paid is final.
    expect((await shop.api("POST", `/api/payment-requests/${bill.id}/void`)).status).toBe(409);
  });

  test("two tabs, two wallets: only one payment is taken", async () => {
    const [first, second] = await Promise.all([createBuyer(lab), createBuyer(lab)]);
    const bill = await make();
    const profile = await visit(browser, first);
    const page = await profile.context.newPage();
    const one = await openCheckout(page, bill);
    expect(await openCheckout(page, bill)).toBe(one);
    // Nearly out of time, but still payable: the next tab gets one of its own.
    await lab.sql`UPDATE checkout_sessions SET expires_at = now() + interval '4 minutes' WHERE id = ${one}`;
    const two = await openCheckout(page, bill);
    expect(two).not.toBe(one);
    await Promise.all([first.open(one), second.open(two)]);
    const signed = [await first.sign(one), await second.sign(two)];
    const answers = await Promise.all([first.relay(one, signed[0]), second.relay(two, signed[1])]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const [winner, checkout, other] = answers[0].status === 200 ? [first, one, two] : [second, two, one];
    await winner.completed(checkout);
    // Whoever still has the other checkout reads it before signing anything.
    const left = await profile.checkout(other);
    await left.getByRole("heading", { name: "This bill is already paid" }).waitFor();
    expect(await payButton(left).count()).toBe(0);
    await look(left, "checkout-bill-paid");
    // And not afterwards either.
    const late = answers[0].status === 200 ? await second.relay(two, signed[1]) : await first.relay(one, signed[0]);
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect((await first.balance()) + (await second.balance())).toBe(1_960_000_000n);
    expect(await lab.sql`SELECT 1 FROM payments WHERE product_id = ${bill.id}`).toHaveLength(1);
  });

  test("a withdrawn bill is refused, and other teams never see one", async () => {
    const stranger = await createMerchant(lab);
    const buyer = await createBuyer(lab);
    const bill = await make();
    const profile = await visit(browser, buyer);
    const page = await profile.context.newPage();
    const checkout = await openCheckout(page, bill);
    const second = await profile.checkout(checkout);
    await payButton(second).waitFor();
    await buyer.open(checkout);
    const signed = await buyer.sign(checkout);
    for (const [method, address] of [["GET", bill.id], ["POST", `${bill.id}/void`]]) {
      expect((await stranger.api(method, `/api/payment-requests/${address}`)).status).toBe(404);
    }
    expect((await shop.api("POST", `/api/payment-requests/${bill.id}/void`)).body.status).toBe("void");
    expect((await buyer.relay(checkout, signed)).status).toBeGreaterThanOrEqual(400);
    expect(await buyer.balance()).toBe(1_000_000_000n);
    // What the browser tells a page when its tab is looked at again.
    await second.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await second.getByRole("heading", { name: "This bill was withdrawn" }).waitFor();
    expect(await payButton(second).count()).toBe(0);
    await second.reload();
    await second.getByRole("heading", { name: "This bill was withdrawn" }).waitFor();
    await look(second, "checkout-bill-void");
    await page.goto(bill.url);
    await page.getByRole("heading", { name: "This bill was withdrawn" }).waitFor();
    await look(page, "bill-void");
    await page.goto(`${APP_URL}/r/${"x".repeat(43)}`);
    await page.getByRole("heading", { name: "Bill not found" }).waitFor();
    await stranger.receiver.close();
  });

  test("made, changed, mailed, found and withdrawn on the screen, by keyboard", async () => {
    const { page, errors } = await signedIn(shop);
    const empty = await createMerchant(lab);
    const other = await signedIn(empty);
    await other.page.goto(`${APP_URL}/payment-requests`);
    await other.page.getByText("No payment requests yet").waitFor();
    await look(other.page, "list-empty");
    await empty.receiver.close();

    await page.goto(`${APP_URL}/payment-requests`);
    await button(page, /^new request$/i).focus();
    await page.keyboard.press("Enter");
    const form = page.getByRole("dialog");
    await form.getByLabel("Name (optional)", { exact: true }).fill("Grace");
    await form.getByLabel("Description").fill("Logo");
    await form.getByLabel("Price of one").fill("0.001");
    await form.getByRole("button", { name: "Create request" }).click();
    await form.getByText(/email address or a customer ID/).waitFor();
    await form.getByLabel("Email").fill("grace@buyer.test");
    await form.getByRole("button", { name: "Create request" }).click();
    await form.getByText(/at least one cent/).waitFor();
    await form.getByLabel("Price of one").fill("12.50");
    await form.getByRole("button", { name: "Add a line" }).click();
    await form.getByLabel("Description, line 2").fill("Rush");
    await form.getByLabel("Price of one, line 2").fill("5");
    await look(page, "form");
    await form.getByLabel("Price of one, line 2").press("Enter");
    await form.waitFor({ state: "detached" });
    const row = page.getByRole("row", { name: /Grace/ });
    await row.getByText("17.50 USDC").waitFor();
    const [bill] = await lab.sql`SELECT id FROM payment_requests WHERE recipient_name = 'Grace'`;

    await expect.poll(async () => (await lab.mails("grace@buyer.test")).length, { timeout: 40_000 }).toBe(1);
    const [mail] = await lab.mails("grace@buyer.test");
    const link = /href="([^"]+\/r\/[\w-]{43})"/.exec((await lab.mailBody(mail)).HTML)?.[1] ?? "";
    expect(link).toMatch(/^http/);

    await row.getByRole("button", { name: /actions|menu/i }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await form.getByRole("button", { name: "Remove line 2" }).click();
    await form.getByLabel("Due date (optional)").fill("2020-01-31");
    await form.getByRole("button", { name: "Save" }).click();
    await form.waitFor({ state: "detached" });
    await row.getByText("12.50 USDC").waitFor();
    await row.getByText("Overdue").waitFor();
    await look(page, "list");

    await page.goto(`${APP_URL}/payment-requests?status=overdue&q=grace`);
    await row.waitFor();
    expect(await page.getByRole("row").count()).toBe(2);
    await page.goto(link);
    await page.getByText("Pay 12.50 USDC").waitFor();
    await page.goto(`${APP_URL}/payment-requests?q=grace`);
    await row.getByRole("button", { name: /actions|menu/i }).click();
    await page.getByRole("menuitem", { name: "Withdraw" }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Withdraw" }).click();
    await row.getByText("Void").waitFor();
    expect(await read({ id: bill.id })).toMatchObject({ status: "void" });
    expect(errors).toEqual([]);
  });

  // Last: it moves every clock.
  test("a bill can be paid after its first checkout ran out, and is reminded of once each way", async () => {
    const buyer = await createBuyer(lab);
    const mail = "late@buyer.test";
    const bill = await make({ recipientEmail: mail, dueAt: new Date(lab.now().getTime() + 5 * 864e5).toISOString() });
    const page = await (await visit(browser, buyer)).context.newPage();
    const old = await openCheckout(page, bill);
    await lab.advance(3600);
    await expect.poll(async () => (await sessionsOf(bill))[0].status, { timeout: 90_000 }).toBe("expired");

    const subjects = async () => (await lab.mails(mail)).map((m) => m.Subject);
    expect(await subjects()).toEqual([]);
    await lab.advance(3 * 86_400);
    await expect.poll(subjects, { timeout: 90_000 }).toEqual([expect.stringContaining("is due on")]);
    await lab.advance(4 * 86_400);
    await expect.poll(subjects, { timeout: 90_000 }).toEqual([expect.stringContaining("was due on"), expect.stringContaining("is due on")]);

    const checkout = await openCheckout(page, bill);
    expect(checkout).not.toBe(old);
    await buyer.pay(checkout);
    await buyer.completed(checkout);
    expect(await read(bill)).toMatchObject({ status: "paid" });
  });
});
