/** What a buyer sees when a payment link or an old checkout cannot go on. */
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "pay-screens" });
  [browser, shop] = await Promise.all([openBrowser(lab), createMerchant(lab)]);
});
afterAll(async () => {
  await browser?.close();
  await shop?.receiver.close();
  await lab?.stop();
});

test.each([1440, 390])("links and restarts that cannot go on, %i wide", async (width) => {
  const buyer = await createBuyer(lab);
  const product = await shop.product();
  const link = async (change: (id: string) => Promise<unknown>) => {
    const id = await shop.paymentLink(product, { token: "USDC" });
    await change(id);
    return `/pay/${id}`;
  };
  const off = await shop.product();
  const old = await shop.checkout(off, { token: "USDC" });
  await lab.sql`UPDATE checkout_sessions SET status = 'expired' WHERE id = ${old}`;
  await lab.sql`UPDATE products SET is_active = false WHERE id = ${off}`;

  const screens = {
    archived: [await link((id) => lab.sql`UPDATE payment_links SET is_active = false WHERE id = ${id}`), /no longer available/i],
    "used-up": [await link((id) => lab.sql`UPDATE payment_links SET max_redemptions = 0 WHERE id = ${id}`), /used up/i],
    solana: [await link((id) => lab.sql`UPDATE payment_links SET network_key = 'solana' WHERE id = ${id}`), /method is unavailable/i],
    unknown: ["/pay/nope", /no longer available/i],
    restart: [`/checkout/restart/${old}`, /start a new checkout/i],
    "restart-refused": [`/checkout/restart/${old}?problem=product_inactive`, /can't be bought right now/i],
  } as const;

  const { context } = await browser.profile(buyer, { viewport: { width, height: 844 } });
  const page = await context.newPage();
  for (const [name, [url, text]] of Object.entries(screens)) {
    await page.goto(APP_URL + url);
    await page.getByText(text).first().waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow, name).toBeLessThanOrEqual(0);
    const heading = await page.getByRole("heading").first().boundingBox();
    if (!heading) throw new Error(`${name} has no heading`);
    expect(Math.abs(heading.x + heading.width / 2 - width / 2), `${name} is centred`).toBeLessThan(10);
    expect(heading.y, `${name} is not stuck to the top`).toBeGreaterThan(150);
    if (process.env.LAB_SHOTS) {
      await page.screenshot({ path: path.join(process.env.LAB_SHOTS, `${name}-${width}.png`) });
    }
  }

  // The button answers a keyboard and says why it cannot go on.
  await page.goto(`${APP_URL}/checkout/restart/${old}`);
  const button = page.getByRole("button", { name: /start a new checkout/i });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("alert").filter({ hasText: /can't be bought/i }).waitFor();
});
