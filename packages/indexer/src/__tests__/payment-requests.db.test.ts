/** The mails about a bill, from the database to the mailer. */
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { hashPaymentRequestToken, paymentRequestToken } from "@paylix/db/payment-request-link";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase, testServerUrl } from "./test-db";

// Only the mailer package depends on it.
const { renderToStaticMarkup } = createRequire(
  new URL("../../../mailer/package.json", import.meta.url),
)("react-dom/server");

const mailer = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string; react: unknown }>,
  answer: { ok: true } as Record<string, unknown>,
}));
vi.mock("../listener", () => ({ isChainCaughtUp: () => true }));
vi.mock("@paylix/mailer", () => ({
  sendMail: async (mail: (typeof mailer.sent)[number]) => {
    if (mailer.answer.ok) mailer.sent.push(mail);
    return mailer.answer;
  },
}));

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
const SECRET = "a-test-secret-that-is-long-enough-000000";

describe.skipIf(!testServerUrl)("mails about a bill", () => {
  let t: TestDatabase;
  let collect: () => Promise<void>;
  let sendDueEmails: () => Promise<void>;
  let recover: () => Promise<unknown>;

  beforeAll(async () => {
    t = await createTestDatabase();
    process.env.PUBLIC_APP_URL = "https://pay.example.com/";
    process.env.BETTER_AUTH_SECRET = SECRET;
    collect = (await import("../mail")).collectEmails;
    ({ sendDueEmails } = await import("../emails/outbox"));
    recover = (await import("../abandonment")).runCheckoutRecoveryTick;
  }, 60_000);
  afterAll(() => t?.drop(), 60_000);
  beforeEach(async () => {
    mailer.sent = [];
    mailer.answer = { ok: true };
    process.env.BETTER_AUTH_SECRET = SECRET;
    await t.sql`TRUNCATE organization, email_outbox CASCADE`;
  });

  const html = (i = 0) => renderToStaticMarkup(mailer.sent[i].react);
  const run = async () => {
    await collect();
    await sendDueEmails();
  };

  async function bill(values: Record<string, unknown> = {}, preferences: Record<string, boolean> = {}) {
    const org = `org_${randomUUID()}`;
    await t.sql`INSERT INTO organization (id, name, slug, created_at) VALUES (${org}, 'Shop', ${org}, now())`;
    await t.sql`INSERT INTO merchant_profiles (organization_id, legal_name, support_email, notification_preferences)
      VALUES (${org}, 'Shop <b>Ltd</b>', 'help@shop.example', ${t.sql.json(preferences)})`;
    const owner = randomUUID();
    await t.sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${owner}, 'Owner', ${`${owner}@shop.example`}, true, now(), now())`;
    await t.sql`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (${owner}, ${org}, ${owner}, 'owner', now())`;
    const id = randomUUID();
    const row = {
      id,
      organization_id: org,
      token_hash: hashPaymentRequestToken(paymentRequestToken(id, SECRET)),
      recipient_name: "Ada",
      recipient_email: "ada@example.com",
      lines: t.sql.json([{ description: "Design work", quantity: 2, unitAmount: "150000000" }]),
      subtotal_amount: "300000000",
      amount: "300000000",
      network_key: "base-sepolia",
      token_symbol: "USDC",
      livemode: true,
      created_at: inDays(-10),
      ...values,
    };
    await t.sql`INSERT INTO payment_requests ${t.sql(row)}`;
    return { id, org };
  }
  const queue = ({ id, org }: { id: string; org: string }) =>
    t.sql`INSERT INTO email_outbox (kind, dedupe_key, organization_id, data)
      VALUES ('payment-request', ${`payment-request:${id}:${randomUUID()}`}, ${org}, ${t.sql.json({ requestId: id })})`;
  const read = async (id: string) => (await t.sql`SELECT * FROM payment_requests WHERE id = ${id}`)[0];

  it("sends the bill with a link that opens it, and notes when", async () => {
    const made = await bill({ note: "Thanks\nBob", due_at: inDays(20) });
    await queue(made);
    await run();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: "ada@example.com" });
    expect(mailer.sent[0].subject).toBe("Your bill from Shop <b>Ltd</b>: 300.00 USDC");
    expect(html()).toContain("2 × Design work: 300.00 USDC");
    expect(html()).not.toContain("<b>Ltd");
    const token = /https:\/\/pay\.example\.com\/r\/([\w-]{43})"/.exec(html())?.[1] ?? "";
    expect(hashPaymentRequestToken(token)).toBe((await read(made.id)).token_hash);
    expect((await read(made.id)).sent_at).not.toBeNull();
  });

  it("mails nothing for a team nobody stands for with a confirmed address", async () => {
    await queue(await bill());
    await bill({ due_at: inDays(2) });
    await t.sql`UPDATE "user" SET email_verified = false`;
    await run();
    expect(mailer.sent).toHaveLength(0);
  });

  it("says of a bill in test mode that nobody owes anything", async () => {
    await queue(await bill({ livemode: false }));
    await run();
    expect(mailer.sent[0].subject).toMatch(/^\[Test\] Your bill from /);
    expect(html()).toContain("You do not owe anything");
  });

  it("counts the days of the reminders by the calendar", async () => {
    const day = (n: number, time = "23:59:59") => `${inDays(n).toISOString().slice(0, 10)}T${time}Z`;
    for (const [due, expected] of [
      [day(4), 0],
      [day(3), 1],
      [day(0), 1],
      [day(-1), 1],
      [day(-1, "00:00:01"), 1],
    ] as const) {
      mailer.sent = [];
      await t.sql`TRUNCATE organization, email_outbox CASCADE`;
      await bill({ due_at: due });
      await run();
      expect(mailer.sent, due).toHaveLength(expected);
    }
  }, 30_000);

  it("does not say it was mailed when it was not", async () => {
    const made = await bill();
    mailer.answer = { ok: false, notConfigured: true };
    await queue(made);
    await run();
    expect((await read(made.id)).sent_at).toBeNull();
  });

  it.each([
    ["paid", { status: "paid" }, {}],
    ["withdrawn", { status: "void" }, {}],
    ["without an address", { recipient_email: null }, {}],
    ["switched off by the merchant", {}, { paymentRequest: false }],
    ["made with another secret", { token_hash: "0".repeat(64) }, {}],
  ])("sends nothing for a bill that is %s", async (_, values, preferences) => {
    await queue(await bill(values, preferences));
    await run();
    expect(mailer.sent).toHaveLength(0);
  });

  it("reminds once before the due date and once after it", async () => {
    const { id } = await bill({ due_at: inDays(2) });
    await run();
    await run();
    expect(mailer.sent.map((m) => m.subject)).toEqual([expect.stringMatching(/^Reminder: your bill .* is due on /)]);
    await t.sql`UPDATE payment_requests SET due_at = ${inDays(-2)} WHERE id = ${id}`;
    await run();
    await run();
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[1].subject).toMatch(/^Reminder: your bill .* was due on /);
  });

  it.each([
    ["reminders are off", { reminders_enabled: false }],
    ["it is paid", { status: "paid" }],
    ["it was made today", { created_at: new Date() }],
    ["it was mailed today", { sent_at: new Date() }],
    ["it is due later", { due_at: inDays(5) }],
    ["it was due long ago", { due_at: inDays(-20) }],
    ["it has no due date", { due_at: null }],
    ["it has no address", { recipient_email: null }],
  ])("does not remind when %s", async (_, values) => {
    await bill({ due_at: inDays(2), ...values });
    await run();
    expect(mailer.sent).toHaveLength(0);
    expect(await t.sql`SELECT 1 FROM email_outbox`).toHaveLength(0);
  });

  it("sends no second kind of reminder for a checkout that was left", async () => {
    const { id, org } = await bill();
    await t.sql`INSERT INTO products (id, organization_id, name, type, livemode, is_internal) VALUES (${id}, ${org}, 'Design work', 'one_time', false, true)`;
    const [session] = await t.sql`INSERT INTO checkout_sessions
      (organization_id, product_id, merchant_wallet, amount, network_key, token_symbol, status, buyer_email, viewed_at, expires_at, livemode, payment_request_id)
      VALUES (${org}, ${id}, '0x1', 1, 'base-sepolia', 'USDC', 'abandoned', 'ada@example.com', ${inDays(-0.1)}, ${inDays(-0.05)}, false, ${id}) RETURNING id`;
    await recover();
    await sendDueEmails();
    expect(mailer.sent).toHaveLength(0);
    const [after] = await t.sql`SELECT status FROM checkout_sessions WHERE id = ${session.id}`;
    expect(after.status).toBe("expired");
  });
});
