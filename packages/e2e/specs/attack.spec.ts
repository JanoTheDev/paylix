/** A stranger, or another shop on the same server, tries to get in. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type LabBrowser, openBrowser } from "../src/browser";
import { type Buyer, createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { labKey } from "../src/env";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { APP_URL } from "../src/snapshot";

const API = fileURLToPath(new URL("../../../apps/web/app/api", import.meta.url));

/** Runs when a page takes it for HTML. */
const SCRIPT = `"'><img src=x onerror="window.hacked=1"><script>window.hacked=1</script>`;

/** Open to everybody: the buyer's side, the login itself, and what says nothing about a team. */
const OPEN = /^\/api\/(auth|checkout\/\[id\]|portal|public|health|openapi\.json|system\/indexer-status|tax\/preview)(\/|$)/;

/** Every route of the web app and the methods it answers. */
const routes = fs.readdirSync(API, { recursive: true, encoding: "utf8" })
  .filter((file) => path.basename(file) === "route.ts")
  .flatMap((file) => {
    const source = fs.readFileSync(path.join(API, file), "utf8");
    const url = `/api/${path.dirname(file).replaceAll(path.sep, "/")}`;
    return [...source.matchAll(/export (?:async function|const) (GET|POST|PATCH|PUT|DELETE)\b/g)].map(([, method]) => ({ method, url }));
  });

let lab: Lab;
let browser: LabBrowser;
let shop: Merchant;
let thief: Merchant;
let buyer: Buyer;
/** The victim's things, by the path that takes their id. */
let ids: Record<string, string>;
let productId: string;
let invoiceToken: string;

beforeAll(async () => {
  lab = await startLab({ name: "attack" });
  [browser, shop, thief, buyer] = await Promise.all([openBrowser(lab), createMerchant(lab), createMerchant(lab), createBuyer(lab)]);
  const { sql } = lab;
  await sql`UPDATE organization SET name = ${SCRIPT} WHERE id = ${shop.org}`;
  await sql`UPDATE merchant_profiles SET legal_name = ${SCRIPT}, address_line_1 = ${SCRIPT}, invoice_footer = ${SCRIPT} WHERE organization_id = ${shop.org}`;

  productId = await shop.product({ name: SCRIPT, checkoutFields: { firstName: true, lastName: true, email: true, phone: true } });
  await sql`UPDATE products SET description = ${SCRIPT} WHERE id = ${productId}`;
  const checkout = await shop.checkout(productId, { token: "USDC", customerId: SCRIPT, metadata: { [SCRIPT]: SCRIPT } });
  await buyer.open(checkout);
  const named = await buyer.details(checkout, { firstName: SCRIPT, lastName: SCRIPT, email: "victim@buyer.test", phone: "<script>1</script>" });
  expect(named.status, JSON.stringify(named.body)).toBe(200);
  await buyer.pay(checkout);
  await buyer.completed(checkout);
  const plan = await shop.checkout(await shop.product({ name: SCRIPT, every: "monthly" }), { token: "USDC", customerId: SCRIPT });
  await buyer.pay(plan);
  await buyer.completed(plan);

  const [payment] = await shop.payments();
  const [subscription] = await shop.subscriptions();
  const [invoice] = await sql`SELECT id, hosted_token FROM invoices WHERE payment_id = ${payment.id}`;
  invoiceToken = invoice.hosted_token;
  const [{ id: refundRequest }] = await sql`INSERT INTO refund_requests (organization_id, payment_id, customer_id, amount, reason, livemode)
    VALUES (${shop.org}, ${payment.id}, ${payment.customer_id}, 100, ${SCRIPT}, true) RETURNING id`;
  const [{ id: delivery }] = await sql`INSERT INTO webhook_deliveries (webhook_id, event, payload, livemode, status, response_body)
    VALUES (${shop.webhookId}, 'payment.confirmed', ${sql.json({ data: { note: SCRIPT } })}, true, 'delivered', ${SCRIPT}) RETURNING id`;
  const [{ id: key }] = await sql`SELECT id FROM api_keys WHERE organization_id = ${shop.org}`;
  const make = async (url: string, body: object) => {
    const made = await shop.api("POST", url, body);
    expect(made.status, `${url} ${JSON.stringify(made.body)}`).toBe(201);
    return made.body.id as string;
  };
  ids = {
    customers: payment.customer_id,
    payments: payment.id,
    subscriptions: subscription.id,
    products: productId,
    invoices: invoice.id,
    keys: key,
    "refund-requests": refundRequest,
    "webhooks/deliveries": delivery,
    webhooks: shop.webhookId,
    coupons: await make("/api/coupons", { code: "SAVE10", type: "percent", percentOff: 10, duration: "once" }),
    blocklist: await make("/api/blocklist", { type: "email", value: "x@blocked.test", reason: SCRIPT }),
    "payment-links": await make("/api/payment-links", { productId, name: SCRIPT }),
    "payment-requests": await make("/api/payment-requests", {
      recipientName: SCRIPT, recipientEmail: "bill@buyer.test", note: SCRIPT, networkKey: lab.live.networkKey, tokenSymbol: "USDC",
      lines: [{ description: SCRIPT, quantity: 2, unitAmount: "5000000" }], sendEmail: true,
    }),
  };
  // Sending them changes rows, which the tests compare.
  await waitFor("the mails to be sent", async () => (await sql`SELECT 1 FROM email_outbox WHERE next_attempt_at IS NOT NULL
    UNION ALL SELECT 1 FROM invoices WHERE email_status = 'pending'`).length === 0);
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([shop?.receiver.close(), thief?.receiver.close()]);
  await lab?.stop();
});

/** Fields that some route asks for before it looks at the id. */
const body = () => ({
  name: "stolen", firstName: "stolen", email: "thief@evil.test", metadata: { stolen: "yes" }, reason: "stolen", recipientName: "stolen",
  amount: 100, txHash: `0x${"ab".repeat(32)}`, days: 3, nextChargeDate: new Date(Date.now() + 40 * 86_400_000).toISOString(),
  newWallet: thief.wallet, productId, url: "http://127.0.0.1:9/hook", isActive: false, grace: "none", event: "payment.confirmed", maxRedemptions: 1,
});

const send = async (method: string, url: string, headers: Record<string, string>, content: unknown = method === "GET" ? undefined : body()) => {
  const res = await fetch(lab.url + url, {
    method, redirect: "manual", headers: { "content-type": "application/json", ...headers },
    body: content === undefined ? undefined : typeof content === "string" ? content : JSON.stringify(content),
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
};

/** Everything a team owns, as one value. */
async function belongings(m: Merchant) {
  const tables = ["customers", "payments", "subscriptions", "products", "invoices", "refund_requests", "refunds", "webhooks", "coupons",
    "blocklist_entries", "payment_links", "payment_requests", "merchant_profiles", "merchant_payout_wallets", "member", "invitation", "checkout_sessions"];
  const rows = await Promise.all(tables.map((t) => lab.sql`SELECT ${t} AS name, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS sum, count(*) FROM ${lab.sql(t)} x WHERE organization_id = ${m.org}`));
  return rows.map(([r]) => `${r.name} ${r.count} ${r.sum}`);
}

describe("another team", () => {
  test("no route takes an id of theirs, with a key or signed in", async () => {
    const before = await belongings(shop);
    const wrong: string[] = [];
    const cookie = await thief.cookie();
    for (const { method, url } of routes) {
      if (!url.includes("[") || OPEN.test(url)) continue;
      const kind = url.slice(5, url.indexOf("/["));
      expect(ids[kind], `no example for ${url}`).toBeTruthy();
      const target = url.replace(/\[\w+\]/, ids[kind]);
      for (const headers of [{ authorization: `Bearer ${thief.apiKey}` }, { cookie, origin: APP_URL }] as Record<string, string>[]) {
        const { status, text } = await send(method, target, headers);
        const refused = status === 404 || (status === 401 && "authorization" in headers);
        // An empty list of nobody's deliveries says nothing either.
        if (!refused && text !== "[]") wrong.push(`${method} ${url} by ${Object.keys(headers)[0]}: ${status} ${text.slice(0, 150)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(await belongings(shop)).toEqual(before);
  }, 120_000);

  test("nothing of theirs can be used in something of one's own", async () => {
    const own = await thief.product({ every: "monthly" });
    const [{ id: customer }] = await lab.sql`INSERT INTO customers (organization_id, customer_id, livemode) VALUES (${thief.org}, 'mine', true) RETURNING id`;
    const network = { networkKey: lab.live.networkKey, tokenSymbol: "USDC" };
    const tries: [string, object][] = [
      ["/api/checkout", { productId, ...network }],
      ["/api/checkout-links", { productId, ...network }],
      ["/api/payment-links", { productId, name: "x" }],
      ["/api/subscriptions/gift", { productId, customerId: customer }],
      ["/api/subscriptions/gift", { productId: own, customerId: ids.customers }],
      ["/api/payment-requests", { customerId: ids.customers, ...network, lines: [{ description: "x", quantity: 1, unitAmount: "1000000" }] }],
    ];
    const cookie = await thief.cookie();
    for (const [url, content] of tries) {
      // Only the pages may ask for checkout links.
      const who: Record<string, string> =
        url === "/api/checkout-links" ? { cookie, origin: APP_URL } : { authorization: `Bearer ${thief.apiKey}` };
      const { status, text } = await send("POST", url, who, content);
      expect(status, `${url} ${text}`).toBe(404);
    }
  });

  test("without a login every route of a team is shut", async () => {
    const wrong: string[] = [];
    for (const { method, url } of routes) {
      if (OPEN.test(url)) continue;
      const target = url.replace(/\[\w+\]/, ids[url.slice(5, url.indexOf("/["))] ?? "x");
      for (const headers of [{}, { authorization: "Bearer sk_live_0123456789abcdef0123", cookie: await thief.cookie() }] as Record<string, string>[]) {
        const { status } = await send(method, target, headers);
        if (status !== 401) wrong.push(`${method} ${url} ${Object.keys(headers)}: ${status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  test("another site cannot act for somebody who is signed in", async () => {
    const cookie = await shop.cookie();
    const before = await belongings(shop);
    const wrong: string[] = [];
    for (const { method, url } of routes) {
      if (method === "GET" || OPEN.test(url)) continue;
      const target = url.replace(/\[\w+\]/, ids[url.slice(5, url.indexOf("/["))] ?? "x");
      for (const headers of [
        { origin: "https://evil.test" }, { origin: "null" }, {}, { origin: "https://evil.test", "sec-fetch-site": "same-origin" },
        { referer: `https://evil.test/${APP_URL}` }, { origin: "https://evil.test", "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" },
      ] as Record<string, string>[]) {
        const { status } = await send(method, target, { cookie, "content-type": "text/plain", ...headers });
        // A checkout is only made with a key, never with a cookie.
        if (status !== (url === "/api/checkout" ? 401 : 403)) wrong.push(`${method} ${url} ${JSON.stringify(headers)}: ${status}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(await belongings(shop)).toEqual(before);
  }, 120_000);
});

describe("a stranger", () => {
  test("cannot fill the memory with one request", async () => {
    const huge = JSON.stringify({ email: "a@b.test", password: "x".repeat(3_000_000) });
    const cookie = await shop.cookie();
    for (const url of ["/api/auth/sign-in/email", "/api/auth/sign-up/email", "/api/tax/preview", "/api/portal/link", "/api/mode"]) {
      const { status } = await send("POST", url, { origin: APP_URL, ...(url === "/api/mode" && { cookie }) }, huge);
      expect(status, url).toBe(413);
    }
  });

  test("forged addresses in the headers end up in no link and no redirect", async () => {
    const headers = { host: "evil.test", "x-forwarded-host": "evil.test", "x-forwarded-proto": "http", "x-forwarded-for": "1.2.3.4" };
    await send("POST", "/api/auth/request-password-reset", { ...headers, origin: APP_URL }, { email: shop.email, redirectTo: "https://evil.test/x" });
    await send("POST", "/api/auth/request-password-reset", { ...headers, origin: APP_URL }, { email: shop.email });
    const { headers: answer } = await send("GET", "/overview", headers);
    expect(answer.get("location") ?? "").not.toContain("evil.test");
    await new Promise((r) => setTimeout(r, 1500));
    const mails = await lab.mails(shop.email);
    expect(mails.length).toBeGreaterThan(0);
    for (const m of mails) expect((await lab.mailBody(m)).HTML).not.toContain("evil.test");
  });

  test("the code and the pages hold no secret", async () => {
    const [session] = await lab.sql`SELECT id, client_secret FROM checkout_sessions WHERE organization_id = ${shop.org} LIMIT 1`;
    const secrets = [labKey("relayer"), labKey("keeper"), labKey("deployer"), "lab-only-secret", "postgres:lab@", lab.live.rpc.url, lab.test.rpc.url, shop.secret, session.client_secret].map((s) => s.replace(/^0x/, ""));
    const pages = ["/login", "/register", "/portal", `/checkout/${session.id}`, `/i/${invoiceToken}`, `/pay/${ids["payment-links"]}`];
    const scripts = new Set<string>();
    const look = (where: string, text: string) => {
      for (const s of secrets) expect(text.includes(s), `${where} holds a secret (${s.slice(0, 12)})`).toBe(false);
    };
    for (const page of pages) {
      const { text } = await send("GET", page, {});
      look(page, text);
      for (const [src] of text.matchAll(/\/_next\/static\/[^"'\\]+\.js/g)) scripts.add(src);
    }
    for (const src of scripts) look(src, (await send("GET", src, {})).text);
    for (const url of ["/api/health", "/api/system/indexer-status", `/api/checkout/${session.id}`, "/api/openapi.json", "/.env", "/uploads/logos/..%2f..%2f..%2f.env"]) {
      look(url, (await send("GET", url, {})).text);
    }
  });
});

describe("text typed by strangers", () => {
  test("is text on every page and in every mail", async () => {
    const { context, errors } = await browser.profile(buyer);
    await context.addCookies((await shop.cookie()).split("; ").map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: APP_URL })));
    const page = await context.newPage();
    const [session] = await lab.sql`SELECT id, client_secret FROM checkout_sessions WHERE organization_id = ${shop.org} LIMIT 1`;
    const portal = new URL((await shop.api("GET", `/api/customers/${ids.customers}/portal-url`)).body.url);
    const link = lab.sql`SELECT id FROM payment_requests WHERE organization_id = ${shop.org}`;
    expect((await link).length).toBe(1);
    const addresses = [
      "/overview", "/analytics", "/payments", "/payments/unmatched", "/customers", `/customers/${ids.customers}`, "/invoices", `/invoices/${ids.invoices}`,
      "/refund-requests", `/payments/${ids.payments}/refund`, "/products", `/products/${productId}/edit`, "/coupons", "/payment-links",
      "/payment-requests", "/blocklist", "/webhooks", `/webhooks/${shop.webhookId}`, "/audit-log", "/settings",
      `/checkout/${session.id}?key=${session.client_secret}`, `/i/${invoiceToken}`, portal.pathname + portal.search, `/pay/${ids["payment-links"]}`,
    ];
    for (const address of addresses) {
      await page.goto(APP_URL + address);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => (window as { hacked?: number }).hacked), address).toBeUndefined();
      expect(await page.locator("img[src=x]").count(), address).toBe(0);
    }
    expect(errors.filter((e) => /hacked/.test(e))).toEqual([]);
    await context.close();

    for (const to of ["victim@buyer.test", "bill@buyer.test", shop.email]) {
      const mails = await lab.mails(to);
      for (const m of mails) expect((await lab.mailBody(m)).HTML, m.Subject).not.toMatch(/<img src=["']?x|<script/i);
      if (to !== shop.email) expect(mails.length, to).toBeGreaterThan(0);
    }
  }, 120_000);

  test("a link that is no web address is refused", async () => {
    const cookie = await shop.cookie();
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "vbscript:x"]) {
      for (const field of ["successUrl", "cancelUrl"]) {
        const made = await shop.api("POST", "/api/checkout", { productId, networkKey: lab.live.networkKey, tokenSymbol: "USDC", [field]: bad });
        expect(made.status, `${field} ${bad}`).toBe(400);
        const changed = await shop.api("POST", `/api/subscriptions/${ids.subscriptions}/update-wallet`, { newWallet: thief.wallet, [field]: bad });
        expect(changed.status, `change ${field} ${bad} ${JSON.stringify(changed.body)}`).toBe(400);
      }
      const logo = await send("PATCH", "/api/settings", { cookie, origin: APP_URL }, { businessProfile: { logoUrl: bad } });
      expect(logo.status, `logo ${bad}`).toBe(400);
    }
  });
});
