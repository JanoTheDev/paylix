import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase, testServerUrl } from "./test-db";

// Only the mailer package depends on it.
const { renderToStaticMarkup } = createRequire(
  new URL("../../../mailer/package.json", import.meta.url),
)("react-dom/server");

// The web app reads the links, so its own code checks them. In a variable,
// because the typecheck of this package ends at its own folder.
const webTokens = "@/lib/portal-tokens";
const { verifyPortalToken, verifyUnsubscribeToken } = await import(webTokens);

const mailer = vi.hoisted(() => ({
  sent: [] as Array<{
    subject: string;
    react: unknown;
    headers: Record<string, string>;
  }>,
  answer: { ok: true } as Record<string, unknown>,
}));
const chain = vi.hoisted(() => ({ caughtUp: true, discount: [0n, 0n] as bigint[] | Error }));
vi.mock("../listener", () => ({ isChainCaughtUp: () => chain.caughtUp }));
vi.mock("../chain-subscription", () => ({
  findRoute: () => ({
    manager: "0x2",
    client: {
      readContract: async () => {
        if (chain.discount instanceof Error) throw chain.discount;
        return chain.discount;
      },
    },
  }),
  readSubscription: async () => ({ amount: 10_500_000n }),
}));
vi.mock("@paylix/mailer", () => ({
  sendMail: async (mail: (typeof mailer.sent)[number]) => {
    if (mailer.answer.ok) mailer.sent.push(mail);
    return mailer.answer;
  },
}));

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);

describe.skipIf(!testServerUrl)("mails", () => {
  let t: TestDatabase;
  let mail: typeof import("../mail");
  let outbox: typeof import("../emails/outbox");
  let customerMails: typeof import("../emails/customer-emails");
  let abandonment: typeof import("../abandonment");
  let invoiceMails: typeof import("../invoices/send-email");

  beforeAll(async () => {
    t = await createTestDatabase();
    process.env.PUBLIC_APP_URL = "https://pay.example.com/";
    process.env.INVOICE_FROM_EMAIL = "operator@example.com";
    process.env.BETTER_AUTH_SECRET = "a-test-secret-that-is-long-enough-000000";
    process.env.MAIL_DAILY_LIMIT_PER_TEAM = "15";
    process.env.OPERATOR_EMAIL = "operator@example.com";
    mail = await import("../mail");
    outbox = await import("../emails/outbox");
    customerMails = await import("../emails/customer-emails");
    abandonment = await import("../abandonment");
    invoiceMails = await import("../invoices/send-email");
  }, 60_000);
  afterAll(() => t?.drop(), 60_000);
  beforeEach(async () => {
    mailer.sent = [];
    mailer.answer = { ok: true };
    chain.caughtUp = true;
    chain.discount = [0n, 0n];
    await t.sql`TRUNCATE organization, "user", email_outbox CASCADE`;
  });

  const html = (i = 0) => renderToStaticMarkup(mailer.sent[i].react);
  const run = async () => {
    await mail.collectEmails();
    await outbox.sendDueEmails();
  };
  const rows = () => t.sql`SELECT * FROM email_outbox ORDER BY created_at`;
  const makeDue = () =>
    t.sql`UPDATE email_outbox SET next_attempt_at = now(), locked_until = NULL WHERE next_attempt_at IS NOT NULL`;

  async function team(preferences: Record<string, boolean> = {}) {
    const org = `org_${randomUUID()}`;
    await t.sql`INSERT INTO organization (id, name, slug, created_at) VALUES (${org}, 'Shop', ${org}, now())`;
    await t.sql`INSERT INTO merchant_profiles (organization_id, legal_name, support_email, notification_preferences)
      VALUES (${org}, 'Shop <b>Ltd</b>', 'help@shop.example', ${t.sql.json(preferences)})`;
    for (const role of ["owner", "member"]) {
      const [user] = await t.sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
        VALUES (${randomUUID()}, ${role}, ${`${role}@shop.example`}, true, now(), now())
        ON CONFLICT (email) DO UPDATE SET name = excluded.name RETURNING id`;
      await t.sql`INSERT INTO member (id, organization_id, user_id, role, created_at)
        VALUES (${randomUUID()}, ${org}, ${user.id}, ${role}, now())`;
    }
    const [product] = await t.sql`INSERT INTO products (organization_id, name, type, livemode)
      VALUES (${org}, 'Pro', 'one_time', true) RETURNING id`;
    const [customer] = await t.sql`INSERT INTO customers (organization_id, customer_id, email, livemode)
      VALUES (${org}, ${`cust_${randomUUID()}`}, 'buyer@example.com', true) RETURNING id`;
    return { org, product: product.id as string, customer: customer.id as string };
  }
  type Team = Awaited<ReturnType<typeof team>>;

  async function subscription(m: Team, values: Record<string, unknown> = {}) {
    const row = {
      organization_id: m.org,
      product_id: m.product,
      customer_id: m.customer,
      subscriber_address: "0x1",
      contract_address: "0x2",
      network_key: "base-sepolia",
      token_symbol: "USDC",
      amount: "10500000",
      status: "active",
      interval_seconds: 30 * 86_400,
      next_charge_date: inDays(20),
      livemode: true,
      ...values,
    };
    const [sub] = await t.sql`INSERT INTO subscriptions ${t.sql(row)} RETURNING id`;
    return sub.id as string;
  }
  async function payment(m: Team, amount = 1050) {
    const [row] = await t.sql`INSERT INTO payments (organization_id, product_id, customer_id, amount, status, chain, token, livemode, tx_hash)
      VALUES (${m.org}, ${m.product}, ${m.customer}, ${amount}, 'confirmed', 'base-sepolia', 'USDC', true, ${randomUUID()}) RETURNING id`;
    return row.id as string;
  }
  async function invoice(m: Team) {
    const [row] = await t.sql`INSERT INTO invoices (organization_id, payment_id, customer_id, hosted_token, number,
        merchant_legal_name, merchant_support_email, customer_email, subtotal_cents, total_cents, livemode)
      VALUES (${m.org}, ${await payment(m)}, ${m.customer}, ${randomUUID()}, 'INV-1', 'Shop', 'help@shop.example',
        'buyer@example.com', 1050, 1050, true) RETURNING id`;
    return row.id as string;
  }

  it("tells the buyer once about an unpaid renewal, with a link that works", async () => {
    const m = await team();
    const id = await subscription(m, { status: "past_due" });
    // The keeper and the chain event both report it.
    await customerMails.enqueueSubscriptionEmail({ kind: "past-due-reminder", subscriptionId: id });
    await customerMails.enqueueSubscriptionEmail({ kind: "past-due-reminder", subscriptionId: id });
    await outbox.sendDueEmails();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({
      to: "buyer@example.com",
      from: "operator@example.com",
      replyTo: "help@shop.example",
    });
    const page = html();
    expect(page).toContain("10.50 USDC");
    expect(page).toContain("Shop &lt;b&gt;Ltd&lt;/b&gt;");
    const link = new URL(page.match(/https:\/\/pay\.example\.com\/portal\/[^"]+/)?.[0] ?? "");
    expect(link.pathname).toBe(`/portal/${m.customer}`);
    expect(verifyPortalToken(link.searchParams.get("token") ?? "", m.customer)).toBe(true);
  });

  it("reminds of a renewal once per period and honours the unsubscribe link", async () => {
    const m = await team();
    const id = await subscription(m, { next_charge_date: inDays(2) });
    await subscription(m, { next_charge_date: inDays(2), interval_seconds: 7 * 86_400 });
    await subscription(m, { next_charge_date: inDays(2), cancel_at_period_end: true });
    await subscription(m, { next_charge_date: inDays(2), is_gift: true, amount: null });
    await run();
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect(html()).toContain("(UTC)");
    const leave = mailer.sent[0].headers["List-Unsubscribe"].slice(1, -1);
    expect(html()).toContain(leave);
    expect(
      verifyUnsubscribeToken(new URL(leave).searchParams.get("token") ?? "", ["trial_reminders"]),
    ).toEqual({ customerId: m.customer, category: "trial_reminders" });

    // The next period, after the buyer pressed it.
    await t.sql`INSERT INTO customer_notification_preferences (customer_id, category, opted_in)
      VALUES (${m.customer}, 'trial_reminders', false)`;
    await t.sql`UPDATE subscriptions SET next_charge_date = now() + interval '3 days' - interval '1 minute',
      renewal_reminder_sent_at = now() - interval '27 days' WHERE id = ${id}`;
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect((await rows()).at(-1)?.last_error).toBe("customer unsubscribed");
  });

  it("calls a changed plan that starts later a renewal, not a trial", async () => {
    const m = await team();
    const old = await subscription(m);
    const id = await subscription(m, {
      status: "trialing",
      trial_ends_at: inDays(2),
      replaces_subscription_id: old,
    });
    await customerMails.enqueueSubscriptionEmail({ kind: "trial-ending-soon", subscriptionId: id });
    await outbox.sendDueEmails();
    expect(mailer.sent[0].subject).toMatch(/^Pro renews on /);
    expect(html()).toContain("10.50 USDC");
    expect(html()).not.toMatch(/trial (ends|of)/i);
  });

  it("names what the coupon leaves to pay, or no amount when nobody knows", async () => {
    const m = await team();
    const [coupon] = await t.sql`INSERT INTO coupons (organization_id, code, type, percent_off, duration, livemode)
      VALUES (${m.org}, 'HALF', 'percent', 50, 'repeating', true) RETURNING id`;
    const add = (on_chain_id: string) =>
      subscription(m, { next_charge_date: inDays(2), applied_coupon_id: coupon.id, on_chain_id });
    chain.discount = [5_250_000n, 2n];
    await add("1");
    await run();
    chain.discount = [5_250_000n, 0n];
    await add("2");
    await run();
    chain.discount = new Error("rpc down");
    await add("3");
    await run();
    expect(html(0)).toContain("charge 5.25 USDC for your Pro");
    expect(html(1)).toContain("charge 10.50 USDC for your Pro");
    expect(html(2)).toContain("charge your Pro subscription");
  });

  it("one team's thousands do not hold up another team, and end at the daily limit", async () => {
    const big = await team();
    const small = await team();
    await t.sql`INSERT INTO email_outbox (kind, dedupe_key, organization_id, data)
      SELECT 'subscription-created', 'x' || i, ${big.org},
        jsonb_build_object('subscriptionId', ${await subscription(big)}::text) FROM generate_series(1, 40) i`;
    await customerMails.enqueueSubscriptionEmail({
      kind: "subscription-cancelled",
      subscriptionId: await subscription(small),
    });
    await outbox.sendDueEmails();
    const at = mailer.sent.findIndex((x) => x.subject.includes("cancelled"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(10);
    // Ten go out together, so the limit of 15 can be passed by less than that.
    expect(mailer.sent.length - 1).toBeGreaterThanOrEqual(15);
    expect(mailer.sent.length - 1).toBeLessThan(25);
    const waiting = await t.sql`SELECT attempts FROM email_outbox WHERE next_attempt_at > now() + interval '50 minutes'`;
    expect(waiting.length).toBe(41 - mailer.sent.length);
    expect(waiting.every((row) => row.attempts === 0)).toBe(true);
  });

  it("does not write to an admin who has left", async () => {
    const m = await team();
    await subscription(m, { status: "past_due", past_due_since: new Date() });
    await mail.collectEmails();
    await t.sql`UPDATE member SET role = 'member'`;
    await outbox.sendDueEmails();
    expect(mailer.sent).toEqual([]);
    expect((await rows())[0].last_error).toBe("no longer an owner or admin");
  });

  it("keeps an operator alert until the mail server takes it", async () => {
    const { alertOperator } = await import("../operator-alert");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mailer.answer = { ok: false, error: "down" };
    await alertOperator("system.test", { wei: 5n, note: "<b>" });
    log.mockRestore();
    await outbox.sendDueEmails();
    mailer.answer = { ok: true };
    await makeDue();
    await outbox.sendDueEmails();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].subject).toBe("Paylix alert: system.test");
    expect(html()).toContain("&lt;b&gt;");
  });

  it("puts what happens within an hour into one mail for owners and admins", async () => {
    const m = await team({ merchantPayment: true });
    await payment(m);
    await payment(m, 2000);
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({
      to: "owner@shop.example",
      subject: "You received 2 payments",
    });
    expect(html()).toContain("20.00 USDC for Pro from buyer@example.com");

    await payment(m, 3000);
    await run();
    await makeDue();
    await outbox.sendDueEmails();
    expect(mailer.sent).toHaveLength(1);
    await t.sql`UPDATE email_outbox SET sent_at = sent_at - interval '61 minutes'`;
    await makeDue();
    await outbox.sendDueEmails();
    expect(mailer.sent.map((x) => x.subject)).toEqual([
      "You received 2 payments",
      "You received a payment",
    ]);
  });

  it("tells the team about failed renewals, refund requests and a dead endpoint, not payments", async () => {
    const m = await team();
    await subscription(m, { status: "past_due", past_due_since: new Date() });
    await t.sql`INSERT INTO refund_requests (organization_id, payment_id, customer_id, amount, reason, livemode)
      VALUES (${m.org}, ${await payment(m)}, ${m.customer}, 500, '<img src=x>', true)`;
    const [hook] = await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${m.org}, 'https://shop.example/hook', 's', '{payment.confirmed}', true) RETURNING id`;
    const attempt = (n: number) => t.sql`INSERT INTO webhook_deliveries (webhook_id, event, payload, status, attempts, livemode)
      VALUES (${hook.id}, 'payment.confirmed', '{}', 'failed', ${n}, true)`;
    await attempt(3);
    await run();
    expect(mailer.sent.map((x) => x.subject).sort()).toEqual([
      "A customer asks for a refund",
      "A renewal failed",
    ]);
    const all = mailer.sent.map((_, i) => html(i)).join();
    expect(all).toContain("5.00 USDC for Pro");
    expect(all).not.toContain("<img src=x>");

    await attempt(4);
    await run();
    await run();
    expect(mailer.sent).toHaveLength(3);
    expect(mailer.sent[2].subject).toBe("A webhook endpoint is failing");
    expect(html(2)).toContain("https://shop.example/hook");
  });

  it("respects the switches in the settings", async () => {
    const m = await team({ merchantRenewalFailed: false, pastDue: false });
    const id = await subscription(m, { status: "past_due", past_due_since: new Date() });
    await customerMails.enqueueSubscriptionEmail({ kind: "past-due-reminder", subscriptionId: id });
    await run();
    expect(mailer.sent).toEqual([]);
    expect((await rows()).every((row) => row.next_attempt_at === null)).toBe(true);
  });

  it("mails an invoice nobody asked to mail, and says so in one event", async () => {
    const m = await team();
    await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${m.org}, 'https://shop.example/hook', 's', '{invoice.email_sent,invoice.email_failed}', true)`;
    const id = await invoice(m);
    await run();
    await invoiceMails.sendInvoiceEmail({ invoiceId: id, organizationId: m.org, livemode: true });
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({
      from: "operator@example.com",
      replyTo: "help@shop.example",
    });
    expect(html()).toMatch(/https:\/\/pay\.example\.com\/i\//);
    const [row] = await t.sql`SELECT email_status FROM invoices`;
    expect(row.email_status).toBe("sent");
    const events = await t.sql`SELECT event FROM webhook_deliveries`;
    expect(events.map((e) => e.event)).toEqual(["invoice.email_sent"]);
  });

  it("tries again when the mail server is down, then gives up", async () => {
    const m = await team();
    await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${m.org}, 'https://shop.example/hook', 's', '{invoice.email_failed}', true)`;
    await invoice(m);
    mailer.answer = { ok: false, error: "connection refused" };
    await run();
    let [row] = await rows();
    expect(row).toMatchObject({ attempts: 1, last_error: "connection refused" });
    expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect((await t.sql`SELECT email_status FROM invoices`)[0].email_status).toBe("pending");
    for (let i = 0; i < 6; i++) {
      await makeDue();
      await outbox.sendDueEmails();
    }
    [row] = await rows();
    expect(row).toMatchObject({ attempts: 7, next_attempt_at: null });
    const [failed] = await t.sql`SELECT email_status, email_error FROM invoices`;
    expect(failed.email_status).toBe("failed");
    // Our mail server's words are not for the merchant.
    const events = await t.sql`SELECT payload FROM webhook_deliveries`;
    expect(events).toHaveLength(1);
    expect(JSON.stringify([failed, events])).not.toContain("connection refused");
  });

  it("closes mails quietly when no mail server is set up", async () => {
    const m = await team();
    await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${m.org}, 'https://shop.example/hook', 's', '{invoice.email_failed}', true)`;
    await invoice(m);
    mailer.answer = { ok: false, notConfigured: true };
    await run();
    expect((await rows())[0]).toMatchObject({ next_attempt_at: null, sent_at: null });
    expect((await t.sql`SELECT email_status FROM invoices`)[0].email_status).toBe("skipped");
    expect(await t.sql`SELECT 1 FROM webhook_deliveries`).toHaveLength(0);
  });

  it("does not write to a deleted customer", async () => {
    const m = await team();
    const id = await subscription(m);
    await invoice(m);
    await customerMails.enqueueSubscriptionEmail({ kind: "subscription-created", subscriptionId: id });
    await t.sql`UPDATE customers SET deleted_at = now()`;
    await run();
    expect(mailer.sent).toEqual([]);
  });

  it("two senders send a mail once", async () => {
    const m = await team({ merchantPayment: true });
    const id = await subscription(m);
    await customerMails.enqueueSubscriptionEmail({ kind: "subscription-created", subscriptionId: id });
    for (let i = 0; i < 12; i++) await payment(m);
    await mail.collectEmails();
    await Promise.all([outbox.sendDueEmails(), outbox.sendDueEmails(), outbox.sendDueEmails()]);
    await makeDue();
    await outbox.sendDueEmails();
    expect(mailer.sent.map((x) => x.subject).sort()).toEqual([
      "You received 12 payments",
      "Your subscription to Pro is active",
    ]);
  });

  describe("checkouts nobody finished", () => {
    async function session(m: Team, values: Record<string, unknown> = {}) {
      const row = {
        organization_id: m.org,
        product_id: m.product,
        merchant_wallet: "0x1",
        amount: "1",
        buyer_email: "Buyer@example.com",
        status: "abandoned",
        network_key: "base-sepolia",
        viewed_at: new Date(Date.now() - 2 * 3_600_000),
        created_at: new Date(Date.now() - 2 * 3_600_000),
        expires_at: new Date(Date.now() + 60_000),
        livemode: true,
        ...values,
      };
      const [s] = await t.sql`INSERT INTO checkout_sessions ${t.sql(row)} RETURNING id`;
      return s.id as string;
    }

    it("reminds once, unless the buyer came back or unsubscribed", async () => {
      const m = await team();
      const id = await session(m);
      await abandonment.runCheckoutRecoveryTick();
      await abandonment.runCheckoutRecoveryTick();
      await outbox.sendDueEmails();
      expect(mailer.sent).toHaveLength(1);
      expect(html()).toContain(`https://pay.example.com/checkout/restart/${id}`);

      const back = await team();
      await session(back);
      await session(back, { status: "completed", created_at: new Date() });
      const gone = await team();
      await session(gone);
      await t.sql`INSERT INTO customer_notification_preferences (customer_id, category, opted_in)
        VALUES (${gone.customer}, 'abandonment', false)`;
      await abandonment.runCheckoutRecoveryTick();
      await outbox.sendDueEmails();
      expect(mailer.sent).toHaveLength(1);
      expect((await rows()).map((row) => row.last_error).sort()).toEqual(
        [null, "buyer came back", "customer unsubscribed"].sort(),
      );
    });

    it("lets a stranger use up neither the mails of a shop nor its name", async () => {
      const m = await team();
      for (let i = 0; i < 20; i++) await session(m, { buyer_email: `victim${i}@example.com` });
      await abandonment.runCheckoutRecoveryTick();
      await outbox.sendDueEmails();
      // A tenth of the limit of 15. Ten go out together, so it can be passed by less than that.
      expect(mailer.sent.length).toBeLessThan(12);
      const before = mailer.sent.length;
      // The rest is dropped, and what the shop itself sends does not wait.
      for (let i = 0; i < 12; i++) {
        await customerMails.enqueueSubscriptionEmail({ kind: "subscription-created", subscriptionId: await subscription(m) });
      }
      await outbox.sendDueEmails();
      expect(mailer.sent.length - before).toBe(12);

      const unknown = await team();
      await t.sql`UPDATE "user" SET email_verified = false`;
      await session(unknown);
      await abandonment.runCheckoutRecoveryTick();
      await outbox.sendDueEmails();
      expect(mailer.sent.length - before).toBe(12);
    });

    it("frees a checkout whose transaction is two hours old", async () => {
      const m = await team();
      const relaying = (hours: number) =>
        session(m, {
          status: "relaying",
          relay_tx_hash: `0x${randomUUID()}`,
          relayed_at: new Date(Date.now() - hours * 3_600_000),
        });
      const old = await relaying(3);
      const young = await relaying(1);
      const kept = await relaying(3);
      await t.sql`INSERT INTO unmatched_events (event_type, tx_hash, payload, livemode)
        SELECT 'PaymentReceived', relay_tx_hash, '{}', true FROM checkout_sessions WHERE id = ${kept}`;
      // The payment may be on a part of the chain that was not read yet.
      chain.caughtUp = false;
      await abandonment.runCheckoutRecoveryTick();
      expect(await t.sql`SELECT 1 FROM checkout_sessions WHERE status <> 'relaying'`).toHaveLength(0);
      chain.caughtUp = true;
      await abandonment.runCheckoutRecoveryTick();
      const found = await t.sql`SELECT id, status FROM checkout_sessions`;
      expect(Object.fromEntries(found.map((s) => [s.id, s.status]))).toEqual({
        [old]: "viewed",
        [young]: "relaying",
        [kept]: "relaying",
      });
    });

    it("closes what ran out of time and tells the shop once", async () => {
      const m = await team();
      await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
        VALUES (${m.org}, 'https://shop.example/hook', 's', '{checkout.expired}', true)`;
      const over = { expires_at: new Date(Date.now() - 20 * 60_000), buyer_email: null };
      const names: Record<string, string> = {};
      const add = async (name: string, values: Record<string, unknown>) => {
        names[await session(m, { ...over, ...values })] = name;
      };
      await add("viewed", { status: "viewed", customer_id: "user_1" });
      await add("no currency", { status: "awaiting_currency", network_key: null });
      await add("left, reminded", { buyer_email: "a@b.example", recovery_email_sent_at: new Date() });
      await add("ancient", { status: "active", expires_at: inDays(-30) });
      await add("left, not reminded", { buyer_email: "a@b.example", viewed_at: new Date() });
      await add("just over", { status: "viewed", expires_at: new Date() });
      await add("transaction died", {
        status: "relaying",
        relay_tx_hash: "0x2",
        relayed_at: new Date(Date.now() - 3 * 3_600_000),
      });
      await add("being paid", { status: "viewed", relay_tx_hash: "0x1" });
      await add("bitcoin", { status: "viewed", btc_receive_address: "bc1q" });
      await add("paid", { status: "completed" });
      const expired = async () =>
        (await t.sql`SELECT id FROM checkout_sessions WHERE status = 'expired'`)
          .map((s) => names[s.id])
          .sort();

      chain.caughtUp = false;
      await abandonment.runCheckoutRecoveryTick();
      expect(await expired()).toEqual(["no currency"]);
      chain.caughtUp = true;
      await abandonment.runCheckoutRecoveryTick();
      await abandonment.runCheckoutRecoveryTick();
      expect(await expired()).toEqual([
        "ancient",
        "left, reminded",
        "no currency",
        "transaction died",
        "viewed",
      ]);
      const events = await t.sql`SELECT payload->'data' AS data FROM webhook_deliveries`;
      expect(events).toHaveLength(4);
      expect(events.some((e) => e.data.customerId === "user_1" && e.data.metadata)).toBe(true);
    });
  });

  it("names intervals of every length", () => {
    const label = customerMails.intervalLabel;
    expect([60, 300, 3_600, 86_400, 604_800, 2_592_000, 31_536_000, 1_209_600, null].map(label)).toEqual([
      "every minute",
      "every 5 minutes",
      "every hour",
      "daily",
      "weekly",
      "monthly",
      "yearly",
      "every 14 days",
      "each billing period",
    ]);
  });
});
