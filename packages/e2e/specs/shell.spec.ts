/** The frame around every dashboard page: menu, team, mode, sign out. */
import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
let other: Merchant;
let nobody: Buyer;
beforeAll(async () => {
  lab = await startLab({ name: "shell", indexer: false });
  [browser, shop, other, nobody] = await Promise.all([
    openBrowser(lab), createMerchant(lab), createMerchant(lab), createBuyer(lab),
  ]);
  await Promise.all([shop.product({ name: "Beans of the first" }), other.product({ name: "Tea of the second" })]);
  await lab.sql`INSERT INTO customers (organization_id, customer_id, first_name, email, livemode)
    VALUES (${shop.org}, 'c1', 'Ada', 'ada@buyer.test', true)`;
});
afterAll(async () => {
  await browser?.close();
  await Promise.all([shop?.receiver.close(), other?.receiver.close()]);
  await lab?.stop();
});

// Some tests put the first merchant in the second team too.
afterEach(async () => {
  await lab.sql`DELETE FROM member WHERE organization_id = ${other.org} AND user_id = ${shop.user}`;
});

async function signedIn(as: Merchant, options: BrowserContextOptions = {}, cookies = "") {
  const profile = await browser.profile(nobody, options);
  await useCookies(profile.context, await as.cookie());
  if (cookies) await useCookies(profile.context, cookies);
  return profile;
}

type Context = Awaited<ReturnType<LabBrowser["profile"]>>["context"];
const useCookies = (context: Context, header: string) =>
  context.addCookies(header.split("; ").map((c) => {
    const at = c.indexOf("=");
    return { name: c.slice(0, at), value: c.slice(at + 1), url: APP_URL };
  }));

const menu = (page: Page) => page.getByRole("complementary").getByRole("navigation", { name: "Main" });

describe("the dashboard frame", () => {
  test("G2 signing out leaves nothing of the last user behind", async () => {
    const { context } = await signedIn(shop);
    const page = await context.newPage();
    await page.goto(`${APP_URL}/products`);
    await page.getByText("Beans of the first").first().waitFor();
    await menu(page).getByRole("link", { name: "Overview" }).click();
    await page.waitForURL(/overview/);

    await page.getByRole("button", { name: /Lab Merchant/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/);
    await useCookies(context, await other.cookie());

    // The same tab, by the menu and by the Back button.
    await page.goBack();
    await page.waitForURL(/overview/);
    await menu(page).getByRole("link", { name: "Products" }).click();
    await page.getByText("Tea of the second").first().waitFor();
    expect(await page.getByText("Beans of the first").count()).toBe(0);
    expect(await page.getByText(shop.email).count()).toBe(0);
  });

  test("G2 switching team replaces every row at once, in every tab", async () => {
    await lab.sql`INSERT INTO member (id, organization_id, user_id, role) VALUES ('second-team', ${other.org}, ${shop.user}, 'member')`;
    const [{ name }] = await lab.sql`SELECT name FROM organization WHERE id = ${other.org}`;
    const { context } = await signedIn(shop);
    const [page, second] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([page.goto(`${APP_URL}/products`), second.goto(`${APP_URL}/products`)]);
    await Promise.all([page, second].map((p) => p.getByText("Beans of the first").first().waitFor()));

    // Hold the request: the old rows must be gone before it is answered.
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    await page.route("**/organization/set-active", async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole("button", { name: /Switch team/ }).press("Enter");
    await page.getByRole("menuitem", { name }).press("Enter");
    await page.getByText("Beans of the first").first().waitFor({ state: "detached" });
    answer();

    for (const p of [page, second]) {
      await p.getByText("Tea of the second").first().waitFor();
      expect(await p.getByText("Beans of the first").count()).toBe(0);
      await p.getByRole("button", { name: new RegExp(`Team: ${name}`) }).waitFor();
    }
  });

  test("a switch that fails says so and keeps the page", async () => {
    await lab.sql`INSERT INTO member (id, organization_id, user_id, role) VALUES ('third-team', ${other.org}, ${shop.user}, 'member')`;
    const [{ name }] = await lab.sql`SELECT name FROM organization WHERE id = ${other.org}`;
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/products`);
    await page.route("**/organization/set-active", (route) => route.fulfill({ status: 500, body: "{}" }));
    await page.getByRole("button", { name: /Switch team/ }).click();
    await page.getByRole("menuitem", { name }).click();
    await page.getByText("Could not switch the team").waitFor();
    await page.getByText("Beans of the first").first().waitFor();
  });

  test("a switch whose answer is lost shows the team the server is in", async () => {
    await lab.sql`INSERT INTO member (id, organization_id, user_id, role) VALUES ('fourth-team', ${other.org}, ${shop.user}, 'member')`;
    const [{ name }] = await lab.sql`SELECT name FROM organization WHERE id = ${other.org}`;
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/products`);
    let status = 0;
    await page.route("**/organization/set-active", async (route) => {
      const { cookie } = await route.request().allHeaders();
      const answer = await fetch(`${lab.url}/api/auth/organization/set-active`, {
        method: "POST", headers: { "content-type": "application/json", origin: APP_URL, cookie }, body: route.request().postData(),
      });
      status = answer.status;
      await route.abort();
    });
    await page.getByRole("button", { name: /Switch team/ }).click();
    await page.getByRole("menuitem", { name }).click();
    await page.getByText("Tea of the second").first().waitFor();
    expect(status).toBe(200);
    expect(await page.getByText("Beans of the first").count()).toBe(0);
  });

  test("joining a team in one tab moves the others along", async () => {
    await lab.sql`INSERT INTO invitation (id, organization_id, email, role, status, expires_at, inviter_id)
      VALUES ('join-me', ${other.org}, ${shop.email}, 'member', 'pending', now() + interval '1 day', ${other.user})`;
    const [{ name }] = await lab.sql`SELECT name FROM organization WHERE id = ${other.org}`;
    const { context } = await signedIn(shop);
    const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
    await first.goto(`${APP_URL}/products`);
    await first.getByText("Beans of the first").first().waitFor();
    await second.goto(`${APP_URL}/invite/join-me`);
    await second.getByRole("button", { name: "Join team" }).click();
    await second.waitForURL(/\/overview/);

    await first.getByRole("button", { name: new RegExp(`Team: ${name}`) }).waitFor();
    await first.getByText("Tea of the second").first().waitFor();
    expect(await first.getByText("Beans of the first").count()).toBe(0);
  });

  test("a search cleared before its answer stays cleared", async () => {
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/products`);
    const field = page.getByRole("searchbox", { name: "Search products" });
    await page.route(/products\?.*q=nothing/, async (route) => {
      await new Promise((r) => setTimeout(r, 1_000));
      await route.continue().catch(() => {});
    });
    const asked = page.waitForRequest(/products\?.*q=nothing/);
    await field.fill("nothing");
    await asked;
    await field.fill("");
    // Until long after the late answer: it must not come back over the list.
    await page.waitForTimeout(2_500);
    await page.getByText("Beans of the first").first().waitFor();
    expect(await field.inputValue()).toBe("");
    expect(page.url()).not.toContain("q=");

    // An address with a search fills the field.
    await page.goto(`${APP_URL}/products?q=beans`);
    expect(await field.inputValue()).toBe("beans");
  });

  test("a search typed before a filter is answered keeps both", async () => {
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/payments`);
    await page.route(/payments\?.*status=pending/, async (route) => {
      await new Promise((r) => setTimeout(r, 1_500));
      await route.continue().catch(() => {});
    });
    const asked = page.waitForRequest(/payments\?.*status=pending/);
    await page.getByLabel("Status").selectOption("pending");
    await asked;
    const field = page.getByRole("searchbox");
    await field.fill("nothing");
    await page.waitForURL((url) => url.searchParams.get("q") === "nothing");
    await page.waitForTimeout(2_500);
    expect(new URL(page.url()).search).toBe("?status=pending&q=nothing");
    expect(await field.inputValue()).toBe("nothing");
    expect(await page.getByLabel("Status").inputValue()).toBe("pending");
  });

  test("a link made on one page is on the list that was open just before", async () => {
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/checkout-links`);
    await page.getByRole("heading", { level: 1, name: "Checkouts" }).waitFor();
    const rows = page.getByRole("row", { name: /Beans of the first/ });
    const before = await rows.count();
    await menu(page).getByRole("link", { name: "Products" }).click();
    const refreshed = page.waitForResponse((r) =>
      new URL(r.url()).pathname === "/products" && r.request().headers().rsc === "1" && !r.request().headers()["next-router-prefetch"]);
    await page.getByRole("button", { name: "Generate checkout link" }).first().click();
    const copy = page.getByRole("dialog").getByRole("button", { name: /copy/i });
    await copy.waitFor();
    // The page fetches itself anew behind the dialog, which must stay.
    await (await refreshed).finished();
    await page.waitForTimeout(500);
    // Within reach too, however long the link is.
    await copy.click({ trial: true });
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await copy.waitFor({ state: "hidden" });
    await menu(page).getByRole("link", { name: "Checkout Links" }).click();
    await rows.nth(before).waitFor();
  });

  test("a page that loads itself anew shows it, without another touch", async () => {
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/webhooks/${shop.webhookId}`);
    const button = page.getByRole("button", { name: "Refresh" });
    await button.waitFor();
    await page.waitForLoadState("networkidle");
    // Without components/refresh.tsx about every fourth answer is not drawn.
    for (let i = 1; i <= 20; i++) {
      await lab.sql`UPDATE webhooks SET url = ${`https://shop-${i}.test/hook`} WHERE id = ${shop.webhookId}`;
      await button.click();
      await page.getByText(`https://shop-${i}.test/hook`).first().waitFor({ timeout: 5000 });
    }
  });

  test("the mode this server cannot serve is not offered, whatever an old cookie says", async () => {
    const { context } = await signedIn(shop, {}, "paylix_mode=test");
    const page = await context.newPage();
    await page.goto(`${APP_URL}/products`);
    await page.getByText("Beans of the first").first().waitFor();
    await page.getByText("This server has no test network.").first().waitFor();
    expect(await page.getByRole("switch", { name: "Live mode" }).count()).toBe(0);
    expect(await page.getByText("in test mode").count()).toBe(0);
    const refused = await page.evaluate(async () => {
      const res = await fetch("/api/mode", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "test" }),
      });
      return res.status;
    });
    expect(refused).toBe(409);
  });

  test("the menu reaches its last item and sign-out on a short screen and on a phone", async () => {
    const { context } = await signedIn(shop, { viewport: { width: 1280, height: 480 } });
    const page = await context.newPage();
    await page.goto(`${APP_URL}/overview`);
    await menu(page).getByRole("link", { name: "Settings" }).click();
    await page.waitForURL(/\/settings/);
    const signOut = await page.getByRole("button", { name: /Lab Merchant/ }).boundingBox();
    expect(signOut?.y).toBeLessThan(480);

    await page.setViewportSize({ width: 390, height: 600 });
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "Products" }).click();
    await page.getByText("Beans of the first").first().waitFor();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto(`${APP_URL}/customers`);
    const create = await page.getByRole("button", { name: "New customer" }).boundingBox();
    expect(create && create.x + create.width).toBeLessThanOrEqual(390);
  });

  test("a customer opens by keyboard, takes typed metadata, and a failed delete says so", async () => {
    const page = await (await signedIn(shop)).context.newPage();
    await page.goto(`${APP_URL}/customers`);
    await page.getByRole("link", { name: "Ada" }).press("Enter");
    await page.getByLabel("Metadata key 1").click();
    await page.keyboard.type("plan");
    expect(await page.getByLabel("Metadata key 1").inputValue()).toBe("plan");
    await page.getByRole("button", { name: "Add row" }).click();
    await page.getByLabel("Metadata key 2").waitFor();

    await page.route("**/api/customers/**", (route) => (route.request().method() === "GET" ? route.continue() : route.abort()));
    await page.getByRole("button", { name: /^delete/i }).click();
    const confirm = page.getByRole("dialog");
    await confirm.getByRole("button", { name: "Delete customer" }).click();
    await confirm.getByRole("alert").waitFor();
    expect(await confirm.getByRole("alert").textContent()).toMatch(/connection/);
  });

  test("G4 no page complains in the console, wherever the browser is", async () => {
    const { context, errors } = await signedIn(shop, { timezoneId: "Pacific/Auckland", locale: "de-DE" });
    const page = await context.newPage();
    await page.goto(`${APP_URL}/overview`);
    const paths = await menu(page).getByRole("link").evaluateAll((links) => links.map((a) => a.getAttribute("href")!));
    expect(paths.length).toBeGreaterThan(10);
    for (const path of paths) {
      await page.goto(APP_URL + path);
      await page.getByRole("heading", { level: 1 }).waitFor();
      // Leaving while the menu still fetches ahead makes Next complain about the broken request.
      await page.waitForLoadState("networkidle");
    }
    expect(errors).toEqual([]);
  });

  test("the status line needs a login and answers in time", async () => {
    expect((await fetch(`${lab.url}/api/system/status`)).status).toBe(401);
    const both = { cookie: await shop.cookie(), authorization: "Bearer sk_live_unknown" };
    expect((await fetch(`${lab.url}/api/system/status`, { headers: both })).status).toBe(401);
    await lab.sql`INSERT INTO system_status (key, value, updated_at) VALUES ('indexer_heartbeat', 'ok', now()), ('keeper_balance_low_fired:base', 'true', now())`;
    const started = Date.now();
    const res = await fetch(`${lab.url}/api/system/status`, { headers: { cookie: await shop.cookie() } });
    expect(await res.json()).toEqual({
      indexerOnline: true,
      relayer: { configured: true, low: expect.any(Boolean) },
      keeper: { configured: true, low: true },
    });
    expect(Date.now() - started).toBeLessThan(3_500);
  });
});
