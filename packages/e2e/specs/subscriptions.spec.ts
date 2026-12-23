/** What a customer does with a running subscription in the portal. */
import path from "node:path";
import type { Page } from "playwright-core";
import type { Address, Hex } from "viem";
import { afterEach, describe, expect, test } from "vitest";
import { openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { labTokenAbi, waitFor } from "../src/contracts";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";
import { MONTH, onChain, paid, status, subscribed } from "../src/subscriber";

let lab: Lab;
let shop: Merchant;
afterEach(async () => {
  await shop?.receiver.close();
  await lab?.stop();
});
async function open(name: string) {
  lab = await startLab({ name });
  shop = await createMerchant(lab);
}

async function portalLink(customerId: string): Promise<URL> {
  return new URL((await shop.api("GET", `/api/customers/${customerId}/portal-url`)).body.url);
}

/** Opens the portal link as a browser does and keeps its cookie. */
async function signIn(customerId: string) {
  const link = await portalLink(customerId);
  const id = link.pathname.split("/").pop();
  const session = await fetch(
    `${lab.url}/api/portal/session?${new URLSearchParams({ customerId: id!, token: link.searchParams.get("token")! })}`,
    { redirect: "manual" },
  );
  const cookie = session.headers.getSetCookie()[0].split(";")[0];
  return async (method: "GET" | "POST", path: string, values: Record<string, unknown> = {}) => {
    const body = { customerId: id, ...values };
    const query = method === "GET" ? `?${new URLSearchParams(body as Record<string, string>)}` : "";
    const res = await fetch(`${lab.url}/api/portal/${path}${query}`, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
}
const checkoutOf = (answer: { body: { checkoutUrl: string } }) =>
  new URL(answer.body.checkoutUrl).pathname.split("/").pop()!;
const row = async (id: string) => (await shop.subscriptions()).find((s) => s.id === id)!;

/** Signs a change whose first charge is on `date`. */
const confirm = (buyer: Buyer, checkout: string, date: Date) =>
  buyer.pay(checkout, { trialSeconds: Math.round((date.getTime() - lab.now().getTime()) / 1000) });

describe("the customer portal", { timeout: 150_000 }, () => {
  test("C7 a failed payment is paid after a refill", async () => {
    await open("c7-refill");
    const { buyer, id, customerId } = await subscribed(shop);
    await buyer.empty();
    await lab.advance(MONTH + 5);
    await status(shop, "past_due", 40_000);
    const portal = await signIn(customerId);
    const poor = await portal("POST", "pay-now", { subscriptionId: id });
    expect(poor.body.error.code).toBe("insufficient_balance");
    await buyer.fund("USDC", "50");
    expect((await portal("POST", "pay-now", { subscriptionId: id })).status).toBe(200);
    await status(shop, "active", 40_000);
    expect(await shop.payments()).toHaveLength(2);
    expect(await buyer.balance()).toBe(40_000_000n);
  });

  test("C7 the page says that a payment is on its way, and shows when it has arrived", async () => {
    await open("c7-page");
    const browser = await openBrowser(lab);
    try {
      const { buyer, customerId } = await subscribed(shop);
      await buyer.empty();
      await lab.advance(MONTH + 5);
      await status(shop, "past_due", 40_000);
      await buyer.fund("USDC", "50");
      const { context, errors } = await browser.profile(buyer);
      const page = await context.newPage();
      await page.goto((await portalLink(customerId)).href);
      await page.getByRole("button", { name: "Pay now" }).click();
      await page.getByText("Your payment is being taken").waitFor();
      expect(await page.getByRole("button", { name: /Pay now|Fix payment/ }).count()).toBe(0);
      // Nobody touches the page.
      await page.getByText("Next charge").waitFor({ timeout: 60_000 });
      expect(await page.getByText("Your payment is being taken").count()).toBe(0);
      expect(await shop.payments()).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  test("C7 a failed payment is fixed with another wallet, and only that one pays from then on", async () => {
    await open("c7-wallet");
    const { buyer, id, customerId } = await subscribed(shop);
    await buyer.empty();
    await lab.advance(MONTH + 5);
    await status(shop, "past_due", 40_000);
    const portal = await signIn(customerId);
    const other = await createBuyer(lab);
    const checkout = checkoutOf(await portal("POST", "change-subscription", { subscriptionId: id }));
    await other.pay(checkout, { acceptPaid: true });
    await paid(shop, 2, 40_000);
    await buyer.fund("USDC", "50");
    await waitFor("the old one to end", async () => (await row(id)).status === "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
    await lab.advance(MONTH + 5);
    await paid(shop, 3, 40_000);
    await lab.indexed(lab.live);
    expect(await shop.payments()).toHaveLength(3);
    expect(await buyer.balance()).toBe(50_000_000n);
    expect(await other.balance()).toBe(980_000_000n);
  });

  test("C10 the plan and the wallet can be changed", async () => {
    await open("c10");
    const { buyer, id, customerId } = await subscribed(shop);
    const bigger = await shop.product({ name: "Bigger", every: "monthly", prices: { USDC: "25" } });
    const portal = await signIn(customerId);
    const { plans } = (await portal("GET", "change-subscription", { subscriptionId: id })).body;
    expect(plans.map((p: { id: string }) => p.id)).toEqual([bigger]);

    const until = (await row(id)).next_charge_date as Date;
    const plan = await portal("POST", "change-subscription", { subscriptionId: id, productId: bigger });
    const answer = await confirm(buyer, checkoutOf(plan), until);
    // The buyer does not wait for the old one to end. Its row says so only after the chain does.
    await waitFor("the old one to end", async () => (await row(id)).status === "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
    const second = answer.subscriptionId!;
    expect(await row(second)).toMatchObject({ status: "trialing", trial_ends_at: until });
    expect(await shop.payments()).toHaveLength(1);

    // The same plan again, from another wallet, before the first charge.
    const other = await createBuyer(lab);
    const wallet = await portal("POST", "change-subscription", { subscriptionId: second });
    const third = (await confirm(other, checkoutOf(wallet), until)).subscriptionId!;
    expect((await row(second)).status).toBe("cancelled");

    await lab.advance(MONTH + 60);
    await paid(shop, 2, 60_000);
    await lab.indexed(lab.live);
    expect((await shop.payments()).map((p) => p.amount)).toEqual([1000, 2500]);
    expect((await row(third)).status).toBe("active");
    expect(await buyer.balance()).toBe(990_000_000n);
    expect(await other.balance()).toBe(975_000_000n);
    await lab.advance(MONTH + 5);
    await paid(shop, 3, 40_000);
    expect(await shop.receiver.waitFor("subscription.changed", 2)).toBeTruthy();
  });

  test("a pause and a scheduled end stop the merchant on chain, and it is charged once after", async () => {
    await open("portal-hold");
    const { id, customerId } = await subscribed(shop);
    const until = (await row(id)).next_charge_date as Date;
    // Days pass in between, and a sign-in lasts four hours.
    const act = async (action: string) => {
      const portal = await signIn(customerId);
      expect(await portal("POST", action, { subscriptionId: id })).toMatchObject({ status: 200 });
    };
    const held = () => waitFor("the hold", async () => (await onChain(shop, id)).status === "past_due");

    await act("pause-subscription");
    await held();
    await lab.advance(5 * 86_400);
    await act("resume-subscription");
    const later = (await row(id)).next_charge_date as Date;
    expect(later.getTime()).toBeGreaterThan(until.getTime() + 4 * 86_400_000);
    // Held there and running here is no failed payment.
    await lab.advance(Math.ceil((until.getTime() - lab.now().getTime()) / 1000) + 3600);
    await lab.indexed(lab.live);
    await lab.tool("repair-subscriptions", "--apply");
    expect(await row(id)).toMatchObject({ status: "active", next_charge_date: later });
    expect(await shop.payments()).toHaveLength(1);

    await lab.advance(Math.ceil((later.getTime() - lab.now().getTime()) / 1000) + 5);
    await paid(shop, 2, 60_000);
    await lab.indexed(lab.live);
    expect((await onChain(shop, id)).status).toBe("active");
    expect(await shop.payments()).toHaveLength(2);

    await act("cancel-at-period-end");
    await held();
    // The shop cannot take back what the customer asked for.
    expect((await shop.api("POST", `/api/subscriptions/${id}/resume-schedule`)).status).toBe(403);
    await act("resume-schedule");
    await act("cancel-at-period-end");
    await lab.advance(MONTH + 5);
    await waitFor("the end", async () => (await row(id)).status === "cancelled", 40_000);
    expect((await onChain(shop, id)).status).toBe("cancelled");
    expect(await shop.payments()).toHaveLength(2);
  });

  test("C11 a backup wallet pays when the subscriber cannot", async () => {
    await open("c11");
    const { buyer, id, customerId } = await subscribed(shop);
    const backup = await createBuyer(lab);
    const portal = await signIn(customerId);
    const path = `subscriptions/${id}/backup-payer`;
    const { body: t } = await portal("GET", path, { backup: backup.address });
    const deadline = t.now + 30 * 60;
    const manager = {
      name: "Paylix SubscriptionManager", version: "1", chainId: t.chainId, verifyingContract: lab.live.manager,
    };
    const field = (type: string, name: string) => ({ type, name });
    const subscriberAuthSig = await buyer.account.signTypedData({
      domain: manager,
      types: { BackupPayerAuth: [field("uint256", "subscriptionId"), field("address", "backup"), field("uint256", "nonce"), field("uint256", "deadline")] },
      primaryType: "BackupPayerAuth",
      message: { subscriptionId: BigInt(t.onChainId), backup: backup.address, nonce: BigInt(t.authNonce), deadline: BigInt(deadline) },
    });
    const consent = (signer: Buyer) =>
      signer.account.signTypedData({
        domain: manager,
        types: {
          BackupPayerConsent: [
            field("uint256", "subscriptionId"), field("address", "subscriber"), field("address", "token"),
            field("uint256", "maxAmount"), field("uint256", "nonce"), field("uint256", "deadline"),
          ],
        },
        primaryType: "BackupPayerConsent",
        message: {
          subscriptionId: BigInt(t.onChainId), subscriber: buyer.address, token: lab.live.tokens.USDC,
          maxAmount: BigInt(t.amount), nonce: BigInt(t.backup.consentNonce), deadline: BigInt(deadline),
        },
      });
    const permit = await backup.account.signTypedData({
      domain: { name: t.token.name, version: t.token.version, chainId: t.chainId, verifyingContract: t.token.address as Address },
      types: { Permit: [field("address", "owner"), field("address", "spender"), field("uint256", "value"), field("uint256", "nonce"), field("uint256", "deadline")] },
      primaryType: "Permit",
      message: {
        owner: backup.address, spender: lab.live.manager, value: BigInt(t.backup.permitValue),
        nonce: BigInt(t.backup.permitNonce), deadline: BigInt(deadline),
      },
    });
    const body = {
      backup: backup.address, subscriberAuthSig, authDeadline: deadline, maxAmount: t.amount,
      consentDeadline: deadline, permitValue: t.backup.permitValue, permitDeadline: deadline,
      r: permit.slice(0, 66) as Hex, s: `0x${permit.slice(66, 130)}`, v: Number.parseInt(permit.slice(130), 16),
    };
    // Without the backup wallet's own consent nothing happens.
    const forged = await portal("POST", path, { ...body, backupConsentSig: await consent(buyer) });
    expect(forged.status).toBe(409);
    const added = await portal("POST", path, { ...body, backupConsentSig: await consent(backup) });
    expect(added).toMatchObject({ status: 200 });

    await buyer.empty();
    await lab.advance(MONTH + 5);
    await paid(shop, 2, 40_000);
    expect(await backup.balance()).toBe(990_000_000n);
    const left = await lab.live.client.readContract({
      address: lab.live.tokens.USDC, abi: labTokenAbi, functionName: "allowance", args: [backup.address, lab.live.manager],
    });
    expect(left).toBe(110_000_000n);
  });

  test("the page: signed in by link, light, and every action in reach", async () => {
    await open("portal-page");
    const browser = await openBrowser(lab);
    try {
      const { buyer, id, customerId } = await subscribed(shop);
      const profile = await browser.profile(buyer);
      const page = await profile.context.newPage();
      let scripts = 0;
      page.on("requestfinished", async (request) => {
        if (request.resourceType() === "script") scripts += (await request.sizes()).responseBodySize;
      });
      await page.goto((await portalLink(customerId)).href);
      await page.getByRole("heading", { name: "Lab product" }).waitFor();
      expect(page.url()).toBe(`${APP_URL}/portal/${(await row(id)).customer_id}`);
      await page.waitForLoadState("networkidle");
      console.log(`portal: ${Math.round(scripts / 1024)} KB of script`);
      expect(scripts).toBeLessThan(240 * 1024);

      const press = async (on: Page, name: string) => on.getByRole("button", { name, exact: true }).click();
      await press(page, "Pause");
      await page.getByRole("dialog").getByRole("button", { name: "Pause" }).click();
      await page.getByRole("button", { name: "Resume" }).waitFor();
      expect((await row(id)).status).toBe("paused");
      await press(page, "Resume");
      await page.getByRole("dialog").getByRole("button", { name: "Resume" }).click();

      const bigger = await shop.product({ name: "Bigger", every: "monthly", prices: { USDC: "25" } });
      await press(page, "Change plan");
      await page.getByRole("radio", { name: /Bigger/ }).check();
      await press(page, "Continue");
      await page.waitForURL(/\/checkout\//);
      await page.getByRole("button", { name: "Confirm change" }).click();
      const next = await waitFor("the change", async () =>
        (await shop.subscriptions()).find((s) => s.product_id === bigger));
      expect(next.replaces_subscription_id).toBe(id);
      // The page's request is still running when the new row shows up.
      await waitFor("the old one to end on chain", async () =>
        (await onChain(shop, id)).status === "cancelled");
      expect(profile.errors).toEqual([]);

      // A link from long ago asks for a new one.
      const stranger = await (await browser.profile(buyer)).context.newPage();
      await stranger.goto(`${APP_URL}/portal/${next.customer_id}?token=old`);
      await stranger.getByRole("button", { name: "Email me a new link" }).click();
      await stranger.getByText("Check your email").waitFor();
      const [mail] = await waitFor("the mail", async () => {
        const mails = (await lab.mails(`${buyer.id}@buyer.test`)).filter((m) => /sign-in link/.test(m.Subject));
        return mails.length > 0 && mails;
      });
      expect(mail.Subject).toContain("Your sign-in link");
    } finally {
      await browser.close();
    }
  });

  test("C11 the page adds a backup wallet with the signatures of both", async () => {
    await open("c11-page");
    const browser = await openBrowser(lab);
    try {
      const { buyer, customerId } = await subscribed(shop);
      const backup = await createBuyer(lab);
      // One wallet app with both accounts in it.
      const hands = { ...buyer };
      const profile = await browser.profile(hands);
      const page = await profile.context.newPage();
      await page.goto((await portalLink(customerId)).href);
      await page.getByRole("button", { name: "Add backup wallet" }).click();
      await page.getByLabel("Address of the backup wallet").fill(backup.address);
      await page.getByRole("button", { name: "Allow backup" }).click();
      await page.getByText("Step 2 of 2.").waitFor();
      await page.getByRole("button", { name: "Sign and add" }).click();
      await page.getByRole("alert").filter({ hasText: /connect the backup wallet/i }).waitFor();
      Object.assign(hands, { account: backup.account, address: backup.address });
      await page.evaluate((a) => (window as any).labWalletEmit("accountsChanged", [a]), backup.address);
      await page.getByText(`${backup.address.slice(0, 6)}…${backup.address.slice(-4)}`).nth(1).waitFor();
      await page.getByRole("button", { name: "Sign and add" }).click();
      await page.getByText("The backup wallet was added.").waitFor({ timeout: 30_000 });
      await buyer.empty();
      await lab.advance(MONTH + 5);
      await paid(shop, 2, 40_000);
      expect(await backup.balance()).toBe(990_000_000n);
    } finally {
      await browser.close();
    }
  });

  test("every state of the page fits a phone and says what to do", async () => {
    await open("portal-screens");
    const browser = await openBrowser(lab);
    try {
      const { buyer, id, customerId } = await subscribed(shop);
      // The keeper would act on what is made up below.
      await lab.indexer!.stop();
      const soon = new Date(lab.now().getTime() + 5 * 86_400_000);
      const set = (values: Record<string, unknown>) =>
        lab.sql`UPDATE subscriptions SET ${lab.sql(values as Record<string, string>)} WHERE id = ${id}`;
      const clean = {
        status: "active", cancel_at_period_end: false, paused_by: null, paused_at: null, trial_ends_at: null,
        last_charge_error: null, trial_conversion_last_error: null, cancel_requested_at: null, is_gift: false,
      };
      const states: [string, Record<string, unknown>, RegExp][] = [
        ["active", {}, /next charge/i],
        ["ending", { cancel_at_period_end: true }, /keep subscription/i],
        ["past-due", { status: "past_due", last_charge_error: "insufficient_funds" }, /add at least 10\.00 USDC/i],
        ["past-due-allowance", { status: "past_due", last_charge_error: "allowance_too_low" }, /sign again/i],
        ["paused", { status: "paused", paused_by: "customer", paused_at: lab.now() }, /nothing is charged while/i],
        ["paused-by-shop", { status: "paused", paused_by: "merchant", paused_at: lab.now() }, /until they resume/i],
        ["trial", { status: "trialing", trial_ends_at: soon }, /free until/i],
        ["trial-failed", { status: "trial_conversion_failed", trial_conversion_last_error: "permit_expired" }, /signature has expired/i],
        ["being-cancelled", { cancel_requested_at: lab.now() }, /is being cancelled/i],
        ["cancelled", { status: "cancelled" }, /subscribe again/i],
      ];
      for (const width of [1440, 390]) {
        const { context, errors } = await browser.profile(buyer, { viewport: { width, height: 844 } });
        const page = await context.newPage();
        const shoot = async (name: string) => {
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          expect(overflow, name).toBeLessThanOrEqual(0);
          if (process.env.LAB_SHOTS) {
            // A dialog that is still fading in shows nothing.
            await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
            await page.screenshot({ path: path.join(process.env.LAB_SHOTS, `portal-${name}-${width}.png`), fullPage: true });
          }
        };
        const link = await portalLink(customerId);
        await page.goto(link.href);
        for (const [name, values, text] of states) {
          await set({ ...clean, ...values });
          await page.reload();
          await page.getByText(text).first().waitFor();
          await shoot(name);
          // Paying with the old signature cannot work once it is worthless.
          if (/sign/.test(text.source)) {
            expect(await page.getByRole("button", { name: "Pay now" }).count()).toBe(0);
            await page.getByRole("button", { name: "Fix payment" }).waitFor();
          }
          for (const last of [page.getByRole("button", { name: "Ask for a refund" }), page.getByRole("link", { name: /pdf/i })]) {
            const box = await last.first().boundingBox();
            expect(box && box.x + box.width, `${name}: right edge`).toBeLessThanOrEqual(width - 16);
          }
        }
        await set(clean);
        await page.reload();
        for (const [name, button] of [["cancel", "Cancel"], ["backup-wallet", "Add backup wallet"]]) {
          await page.getByRole("button", { name: button, exact: true }).focus();
          await page.keyboard.press("Enter");
          await page.getByRole("dialog").waitFor();
          await shoot(name);
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "detached" });
        }
        const uuid = link.pathname.split("/").pop()!;
        await lab.sql`UPDATE customers SET deleted_at = now() WHERE id = ${uuid}`;
        await page.reload();
        await page.getByText(/you can still cancel/i).waitFor();
        expect(await page.getByRole("button").allInnerTexts()).toEqual(["Cancel"]);
        await shoot("deleted-customer");
        await lab.sql`UPDATE customers SET deleted_at = NULL WHERE id = ${uuid}`;
        await context.clearCookies();
        await page.goto(`${APP_URL}/portal/${uuid}`);
        await page.getByRole("button", { name: "Email me a new link" }).waitFor();
        await shoot("expired-link");
        await page.goto(`${APP_URL}/portal`);
        await page.getByLabel("Email").waitFor();
        await shoot("sign-in");
        expect(errors).toEqual([]);
      }
    } finally {
      await browser.close();
    }
  });
});
