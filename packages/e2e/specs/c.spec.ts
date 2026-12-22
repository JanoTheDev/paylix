/** Subscriptions. Each test has a lab of its own because it moves the clock. */
import { afterEach, describe, expect, test } from "vitest";
import { openBrowser } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant } from "../src/merchant";
import { DAY, MONTH, paid, status, subscribed } from "../src/subscriber";

let lab: Lab | undefined;
afterEach(async () => {
  await lab?.stop();
  lab = undefined;
});

async function shopWithLab(name: string) {
  lab = await startLab({ name });
  return { lab, shop: await createMerchant(lab) };
}

describe("subscriptions", { timeout: 150_000 }, () => {
  test("C1 three periods give three payments and the right dates", async () => {
    const { lab, shop } = await shopWithLab("c1");
    await subscribed(shop);
    const [{ next_charge_date: first }] = await shop.subscriptions();
    for (const period of [2, 3]) {
      await lab.advance(MONTH + 5);
      await paid(shop, period);
      await lab.indexed(lab.live);
      expect(await shop.payments()).toHaveLength(period);
      const [sub] = await shop.subscriptions();
      expect(sub.status).toBe("active");
      expect((sub.next_charge_date.getTime() - first.getTime()) / 1000).toBeCloseTo((period - 1) * MONTH, -2);
    }
  });

  test.each([
    ["35 minutes", { trialMinutes: 35 }, 35 * 60],
    ["14 days", { trialDays: 14 }, 14 * DAY],
  ])("C3 a trial of %s becomes a paid subscription within a minute of its end", async (_, trial, seconds) => {
    const { lab, shop } = await shopWithLab(`c3-${seconds}`);
    const buyer = await createBuyer(lab);
    const checkout = await shop.checkout(
      await shop.product({ every: "monthly", ...trial }),
      { token: "USDC", customerId: "trial" },
    );
    await buyer.open(checkout);
    await buyer.details(checkout, { email: `${buyer.id}@buyer.test` });
    // The page signs the deadline that has to last until the first charge.
    const browser = await openBrowser(lab);
    try {
      const page = await (await browser.profile(buyer)).checkout(checkout);
      await page.getByRole("button", { name: /start free trial/i }).click();
      await status(shop, "trialing");
    } finally {
      await browser.close();
    }
    expect(await shop.payments()).toHaveLength(0);
    await lab.advance(seconds + 5);
    await status(shop, "active", 60_000);
    await paid(shop, 1);
    expect(await shop.balance()).toBe(9_950_000n);
  });

  test("C5 an empty wallet at renewal is past due at once, and pays again after a refill", async () => {
    const { lab, shop } = await shopWithLab("c5");
    const { buyer } = await subscribed(shop);
    await buyer.empty();
    await lab.advance(MONTH + 5);
    const sub = await status(shop, "past_due");
    expect(sub.past_due_since).not.toBeNull();
    await shop.receiver.waitFor("subscription.past_due");
    await waitFor("a mail about the failed renewal", async () =>
      (await lab.mails(`${buyer.id}@buyer.test`)).some((m) => /past due|payment|renew/i.test(m.Subject) && !/invoice|receipt/i.test(m.Subject)));
    expect(await shop.payments()).toHaveLength(1);

    await buyer.fund("USDC", "100");
    await lab.advance(DAY + 5);
    await status(shop, "active");
    await paid(shop, 2);
    expect(await shop.payments()).toHaveLength(2);
  });
});
