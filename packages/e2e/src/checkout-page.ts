/**
 * What the specs of the checkout page share.
 * LAB_SCREENSHOTS=<folder> keeps a picture of each state.
 */
import path from "node:path";
import type { Page } from "playwright-core";
import { expect } from "vitest";
import type { LabBrowser } from "./browser";
import type { Buyer } from "./buyer";
import type { Lab } from "./lab";
import type { Merchant } from "./merchant";

export const button = (page: Page, name: RegExp) => page.getByRole("button", { name });
export const payButton = (page: Page) => button(page, /^pay \d/i);

let visitors = 0;
/** Every buyer has an address of their own, so they do not share a rate limit. */
export const visit = (browser: LabBrowser, buyer: Buyer) =>
  browser.profile(buyer, { extraHTTPHeaders: { "x-forwarded-for": `10.9.0.${++visitors}` } });

export async function picture(page: Page, name: string) {
  const folder = process.env.LAB_SCREENSHOTS;
  if (!folder) return;
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(folder, `${name}-${width}.png`), fullPage: true });
  }
}

/** Nothing may stick out of a phone's screen. */
export async function fitsPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(390);
}

export const withGas = (lab: Lab, buyer: Buyer) =>
  lab.live.client.setBalance({ address: buyer.address, value: 10n ** 18n });

export const paidTo = async (shop: Merchant, buyer: Buyer) =>
  (await shop.payments()).filter(
    (p) => p.from_address?.toLowerCase() === buyer.address.toLowerCase(),
  );
