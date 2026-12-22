/** Webhooks and mails. */
import { afterEach, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, type LabOptions, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { startReceiver } from "../src/receiver";
import { converted, DAY, MONTH, paid, status, subscribed } from "../src/subscriber";

let lab: Lab;
let shops: Merchant[] = [];
afterEach(async () => {
  await Promise.all(shops.map((s) => s.receiver.close()));
  shops = [];
  await lab?.stop();
});
async function open(name: string, options: LabOptions = {}) {
  lab = await startLab({ name, ...options });
  return addShop();
}
async function addShop() {
  const shop = await createMerchant(lab);
  shops.push(shop);
  return shop;
}
async function sell(shop: Merchant) {
  const buyer = await createBuyer(lab);
  const checkout = await shop.checkout(await shop.product({ checkoutFields: { email: true } }), { token: "USDC", customerId: buyer.id });
  await buyer.open(checkout);
  await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
  await buyer.pay(checkout);
  await buyer.completed(checkout);
  return { buyer, checkout };
}

describe("telling the shop", { timeout: 150_000 }, () => {
  test("D1 each event comes once, signed and in its mode; a retry keeps its id", async () => {
    const shop = await open("d1");
    shop.receiver.answer = 500;
    await sell(shop);
    await waitFor("a first try", async () => shop.receiver.all.length > 0);
    shop.receiver.answer = 200;
    await lab.advance(3600);
    await shop.receiver.waitFor("payment.confirmed");
    await new Promise((r) => setTimeout(r, 3000));
    expect(shop.receiver.events("payment.confirmed")).toHaveLength(1);
    const tries = shop.receiver.all.filter((r) => r.event === "payment.confirmed");
    expect(tries.length).toBeGreaterThan(1);
    expect(new Set(tries.map((t) => t.id)).size).toBe(1);
    expect(tries[0].id).toBeTruthy();
    expect(shop.receiver.all.every((r) => r.signed && r.livemode)).toBe(true);
  });

  test("D2 a shop whose endpoint hangs delays nobody else", async () => {
    const slow = await open("d2");
    const quick = await addShop();
    slow.receiver.answer = "hang";
    await Promise.all([sell(slow), sell(slow), sell(slow)]);
    await waitFor("the slow shop to be asked", async () => slow.receiver.all.length > 0);
    const from = Date.now();
    await sell(quick);
    const [event] = await quick.receiver.waitFor("payment.confirmed", 1, 15_000);
    expect(event.at - from).toBeLessThan(15_000);
    slow.receiver.answer = 200;
    await lab.advance(3600);
    await slow.receiver.waitFor("payment.confirmed", 3, 60_000);
  });

  test("D4 a redirect is not followed", async () => {
    const shop = await open("d4-redirect");
    const inside = await startReceiver("none");
    shop.receiver.answer = { redirect: inside.url };
    await sell(shop);
    await waitFor("a try", async () => shop.receiver.all.length > 0);
    await new Promise((r) => setTimeout(r, 2000));
    expect(inside.all).toEqual([]);
    await inside.close();
  });

  test("D4 inside addresses are refused when saved and when sent", async () => {
    const shop = await open("d4-inside", { env: { WEBHOOK_ALLOW_PRIVATE_URLS: "false" } });
    const port = new URL(shop.receiver.url).port;
    const cookie = await shop.cookie();
    for (const host of ["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "[fd00::1]", "10.0.0.1", "169.254.169.254", "2130706433", "localhost"]) {
      const res = await fetch(`${lab.url}/api/webhooks`, {
        method: "POST",
        headers: { cookie, origin: lab.appUrl, "content-type": "application/json" },
        body: JSON.stringify({ url: `https://${host}:${port}/hook`, events: ["payment.confirmed"] }),
      });
      expect(res.status, host).toBe(400);
    }
    // The address in the database is inside too, as after a DNS change.
    await sell(shop);
    await new Promise((r) => setTimeout(r, 3000));
    expect(shop.receiver.all).toEqual([]);
  });

  test("D5 the buyer gets a receipt and a mail about the subscription", async () => {
    const shop = await open("d5");
    const { buyer } = await subscribed(shop);
    const mails = await waitFor("two mails", async () => {
      const found = await lab.mails(`${buyer.id}@buyer.test`);
      return found.length >= 2 && found;
    }, 40_000);
    expect(mails.some((m) => /subscri/i.test(m.Subject))).toBe(true);
    expect(mails.some((m) => /invoice|receipt/i.test(m.Subject))).toBe(true);
    expect(new Set(mails.map((m) => m.Subject)).size).toBe(mails.length);
  });

  test("D5 a subscription with a trial mails at every step, once", async () => {
    const shop = await open("d5-life");
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(await shop.product({ every: "monthly", trialDays: 14 }), { token: "USDC", customerId: buyer.id });
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    await buyer.pay(checkout);
    const subjects = async () => (await lab.mails(`${buyer.id}@buyer.test`)).map((m) => m.Subject);
    const mailed = (subject: RegExp) =>
      waitFor(`the mail ${subject}`, async () => (await subjects()).some((s) => subject.test(s)), 40_000);

    await mailed(/trial of .* has started/);
    await lab.advance(12 * DAY);
    await mailed(/trial of .* ends in/);
    await lab.advance(2 * DAY + 5);
    await paid(shop, 1, 60_000);
    await mailed(/subscription is active/);
    await converted(shop);
    await lab.advance(MONTH - 2 * DAY);
    await mailed(/renews on/);
    await buyer.empty();
    await lab.advance(2 * DAY + 5);
    await status(shop, "past_due", 60_000);
    await mailed(/payment failed/);
    const [{ id }] = await shop.subscriptions();
    expect((await shop.api("POST", `/api/subscriptions/${id}/cancel`, { when: "immediate" })).status).toBeLessThan(300);
    await mailed(/has been cancelled/);
    const all = await subjects();
    expect(new Set(all).size, all.join("\n")).toBe(all.length);
  });

  test("D5 without a mail server payments go on", async () => {
    const shop = await open("d5-none", { env: { MAIL_DRIVER: "none", SMTP_HOST: "" } });
    await sell(shop);
    await shop.receiver.waitFor("payment.confirmed");
  });
});
